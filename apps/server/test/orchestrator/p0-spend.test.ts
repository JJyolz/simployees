import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { recoverOnBoot } from '../../src/orchestrator/reconcile';
import { createEmployee } from '../../src/org/repo';
import type { RuntimeAdapter, TurnRequest, TurnResult, Usage } from '../../src/runtime/types';
import { updateSettings } from '../../src/settings';
import { makeTestApp, TEST_PORT } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

/**
 * P0 / C: paid usage is held to the configured budgets across attempts, concurrent turns and restarts. A double
 * stands in for the paid provider: no real call is made.
 */

type Step = { costUsd?: number; error?: TurnResult['error']; hang?: boolean };
class PaidDouble implements RuntimeAdapter {
  id = 'claude-sdk' as const;
  label = 'Paid double';
  capabilities: RuntimeAdapter['capabilities'] = { resume: false, interrupt: true, usage: 'measured', billing: 'per_turn_cap' };
  seen: TurnRequest[] = [];
  private steps = new Map<string, Step[]>();
  private gates: (() => void)[] = [];
  script(employeeId: string, ...steps: Step[]) { this.steps.set(employeeId, [...(this.steps.get(employeeId) ?? []), ...steps]); }
  /** Lets every turn that waits (`hang: false` with a gate) finish. */
  open() { for (const g of this.gates.splice(0)) g(); }
  async probe() { return { available: true, detail: 'double' }; }
  async runTurn(req: TurnRequest, _s: unknown, signal: AbortSignal): Promise<TurnResult> {
    this.seen.push(structuredClone(req));
    const step = this.steps.get(req.employeeId!)?.shift() ?? { costUsd: 0.1 };
    if (step.hang) await new Promise<void>((r) => { this.gates.push(r); signal.addEventListener('abort', () => r()); });
    const usage: Usage = step.costUsd === undefined ? { kind: 'unavailable' } : { kind: 'measured', costUsd: step.costUsd };
    const history = [...req.history, { role: 'user' as const, content: req.input }];
    return step.error ? { status: 'error', finalText: '', history, usage, error: step.error } : { status: 'ok', finalText: 'ok', history, usage };
  }
}

let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
const dirs: string[] = [];
const open: AppContext[] = [];
afterEach(async () => {
  await t?.close();
  t = undefined;
  for (const c of open.splice(0)) await closeContext(c).catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const q = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).all(...(p as never[])) as any[];
const caps = (paid: PaidDouble, employeeId: string) => paid.seen.filter((r) => r.employeeId === employeeId).map((r) => r.budgetUsd);
const paidHire = (ctx: AppContext, name: string, extra: Record<string, unknown> = {}) =>
  createEmployee(ctx.db, { name, role: 'r', provider: 'claude-sdk', ...extra } as never);
const run = (ctx: AppContext, employeeId: string, input = 'go') => ctx.orchestrator.enqueue({ employeeId, reason: 'manual', input });

async function app() {
  const paid = new PaidDouble();
  t = await makeTestApp({ adapters: [paid], orchestrator: { backoffMs: [5] } });
  return { ctx: t.ctx, paid };
}

describe('P0-C: budgets are enforced, not only shown', () => {
  it('an employee budget caps each turn at what is left this month, then refuses with a clear reason', async () => {
    const { ctx, paid } = await app();
    const e = paidHire(ctx, 'Ada', { budgetUsd: 1 });
    paid.script(e.id, { costUsd: 0.7 }, { costUsd: 0.3 });
    run(ctx, e.id); await ctx.orchestrator.onIdle();
    run(ctx, e.id); await ctx.orchestrator.onIdle();
    run(ctx, e.id); await ctx.orchestrator.onIdle();
    expect(caps(paid, e.id)).toEqual([1, 0.3]); // the third never reached the provider
    const last = q(ctx, 'SELECT status, error FROM activations WHERE employee_id = ? ORDER BY rowid', e.id).at(-1);
    expect(last.status).toBe('failed');
    expect(last.error).toMatch(/budget/i);
    const hit = q(ctx, "SELECT payload FROM events WHERE type = 'limits.hit'").map((r) => JSON.parse(r.payload));
    expect(hit.some((p) => p.limit === 'budget' && p.scope === 'employee')).toBe(true);
  });

  it('a retry gets what is left of the task budget, not a fresh allowance', async () => {
    const { ctx, paid } = await app();
    const e = paidHire(ctx, 'Ada', { autonomy: 'autonomous' });
    paid.script(e.id, { costUsd: 0.6, error: { kind: 'transient', message: 'overloaded' } }, { costUsd: 0.1 });
    ctx.tasks.create({ title: 'Paid task', budgetUsd: 1, assigneeId: e.id }, 'ceo');
    await ctx.orchestrator.onIdle();
    expect(caps(paid, e.id)).toEqual([1, 0.4]);
  });

  it('department and company budgets count every member; concurrent turns cannot oversubscribe', async () => {
    const { ctx, paid } = await app();
    updateSettings(ctx.db, { maxConcurrentAgents: 3 });
    ctx.org.updateCompany({ name: 'Acme', instructions: '', budgetUsd: 1 });
    const a = paidHire(ctx, 'Ada');
    const b = paidHire(ctx, 'Bob');
    paid.script(a.id, { costUsd: 0.2, hang: true });
    run(ctx, a.id);
    await waitFor(() => paid.seen.length === 1);
    run(ctx, b.id);
    // Ada holds the whole remaining company budget while she runs: Bob waits instead of starting
    await new Promise((r) => setTimeout(r, 50));
    expect(paid.seen.length).toBe(1);
    expect(q(ctx, 'SELECT status FROM activations WHERE employee_id = ?', b.id)).toEqual([{ status: 'queued' }]);
    paid.open();
    await ctx.orchestrator.onIdle();
    expect(caps(paid, a.id)).toEqual([1]);
    expect(caps(paid, b.id)).toEqual([0.8]); // after Ada's real cost was recorded
  });

  it('a department budget covers its members', async () => {
    const { ctx, paid } = await app();
    const dep = ctx.org.createDepartment({ name: 'Lab' });
    ctx.db.raw.prepare('UPDATE departments SET budget_usd = 0.5 WHERE id = ?').run(dep.id);
    const a = paidHire(ctx, 'Ada', { departmentId: dep.id });
    const b = paidHire(ctx, 'Bob', { departmentId: dep.id });
    paid.script(a.id, { costUsd: 0.5 });
    run(ctx, a.id); await ctx.orchestrator.onIdle();
    run(ctx, b.id); await ctx.orchestrator.onIdle();
    expect(caps(paid, b.id)).toEqual([]);
    expect(q(ctx, 'SELECT error FROM activations WHERE employee_id = ?', b.id)[0].error).toMatch(/Lab.*budget/i);
  });

  it('a turn whose cost the provider did not report counts its whole allowance as spent', async () => {
    const { ctx, paid } = await app();
    const e = paidHire(ctx, 'Ada', { budgetUsd: 1 });
    paid.script(e.id, { costUsd: undefined }, {});
    run(ctx, e.id); await ctx.orchestrator.onIdle();
    run(ctx, e.id); await ctx.orchestrator.onIdle();
    expect(caps(paid, e.id)).toEqual([1]);
    expect(q(ctx, 'SELECT kind, cost_usd FROM usage WHERE employee_id = ?', e.id)[0]).toEqual({ kind: 'estimated', cost_usd: 1 });
  });

  it('a paid provider that cannot cap a turn is not started while a budget applies', async () => {
    const { ctx, paid } = await app();
    paid.capabilities = { ...paid.capabilities, billing: 'uncapped' };
    const e = paidHire(ctx, 'Ada', { budgetUsd: 5 });
    run(ctx, e.id); await ctx.orchestrator.onIdle();
    expect(paid.seen).toHaveLength(0);
    expect(q(ctx, 'SELECT error FROM activations WHERE employee_id = ?', e.id)[0].error).toMatch(/cannot cap/i);
  });

  it('no budget set: paid work runs with no cap (unset means no limit); local models are not held', async () => {
    const { ctx, paid } = await app();
    const e = paidHire(ctx, 'Ada');
    const l = createEmployee(ctx.db, { name: 'Loc', role: 'r', provider: 'mock', budgetUsd: 0.01 } as never);
    run(ctx, e.id); await ctx.orchestrator.onIdle();
    run(ctx, l.id); run(ctx, l.id); await ctx.orchestrator.onIdle();
    expect(caps(paid, e.id)).toEqual([undefined]);
    expect(q(ctx, "SELECT status FROM activations WHERE employee_id = ?", l.id).map((r) => r.status)).toEqual(['done', 'done']);
  });
});

describe('P0-C: a crash during a paid turn', () => {
  it('the allowance it held is counted as spent at boot, so a restart cannot reset the budget', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'simployees-p0-spend-'));
    dirs.push(dir);
    const paid = new PaidDouble();
    const boot = () => openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: dir, allowRemote: false }, { adapters: [paid], orchestrator: { abortGraceMs: 50 } });
    let ctx = await boot();
    open.push(ctx);
    const e = paidHire(ctx, 'Ada', { budgetUsd: 1 });
    // the turn never finishes: the process dies with the allowance held
    paid.runTurn = (req) => { paid.seen.push(structuredClone(req)); return new Promise(() => {}); };
    run(ctx, e.id);
    await waitFor(() => paid.seen.length === 1);
    await closeContext(ctx);
    open.splice(0);
    ctx = await boot();
    open.push(ctx);
    recoverOnBoot(ctx);
    expect(q(ctx, 'SELECT kind, cost_usd FROM usage WHERE employee_id = ?', e.id)).toEqual([{ kind: 'estimated', cost_usd: 1 }]);
    run(ctx, e.id);
    await ctx.orchestrator.onIdle();
    expect(paid.seen).toHaveLength(1);
  });
});

describe('P0 item 5: department and employee scopes under concurrency; refusals say who, why and what next', () => {
  it('two people of one department cannot oversubscribe its budget at the same time', async () => {
    const { ctx, paid } = await app();
    updateSettings(ctx.db, { maxConcurrentAgents: 3 });
    const dep = ctx.org.createDepartment({ name: 'Lab' });
    ctx.db.raw.prepare('UPDATE departments SET budget_usd = 1 WHERE id = ?').run(dep.id);
    const a = paidHire(ctx, 'Ada', { departmentId: dep.id }); const b = paidHire(ctx, 'Bob', { departmentId: dep.id });
    paid.script(a.id, { costUsd: 0.3, hang: true });
    run(ctx, a.id);
    await waitFor(() => paid.seen.length === 1);
    run(ctx, b.id);
    await new Promise((r) => setTimeout(r, 50));
    expect(paid.seen).toHaveLength(1); // Bob waits while Ada holds the department's remaining budget
    paid.open();
    await ctx.orchestrator.onIdle();
    expect(caps(paid, b.id)).toEqual([0.7]);
  });

  it('one employee\'s turns run one at a time, each held to what is left', async () => {
    const { ctx, paid } = await app();
    const e = paidHire(ctx, 'Ada', { budgetUsd: 1 });
    paid.script(e.id, { costUsd: 0.4 }, { costUsd: 0.4 }, { costUsd: 0.1 });
    run(ctx, e.id); run(ctx, e.id); run(ctx, e.id);
    await ctx.orchestrator.onIdle();
    expect(caps(paid, e.id)).toEqual([1, 0.6, 0.2]);
  });

  it('a refusal names the employee, the budget and the next action', async () => {
    const { ctx, paid } = await app();
    ctx.org.updateCompany({ name: 'Acme', instructions: '', budgetUsd: 0.5 });
    const e = paidHire(ctx, 'Ada');
    paid.script(e.id, { costUsd: 0.5 });
    run(ctx, e.id); await ctx.orchestrator.onIdle();
    run(ctx, e.id); await ctx.orchestrator.onIdle();
    const err = q(ctx, "SELECT error FROM activations WHERE status = 'failed'")[0].error as string;
    expect(err).toMatch(/^Ada's turn was not started/);
    expect(err).toMatch(/company monthly budget/);
    expect(err).toMatch(/Raise the budget/);
    const hit = q(ctx, "SELECT payload FROM events WHERE type = 'limits.hit'").map((r) => JSON.parse(r.payload)).find((p) => p.limit === 'budget');
    expect(hit).toMatchObject({ scope: 'company', employeeName: 'Ada' });
  });
});
