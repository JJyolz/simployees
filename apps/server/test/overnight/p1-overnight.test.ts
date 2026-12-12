import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/context';
import { createEmployee } from '../../src/org/repo';
import { OPT_IN } from '../../src/overnight/service';
import { makeTestApp } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

/**
 * P1 item 22 (simulated clock, MOCK agents): bounded overnight runs. Off unless started with the opt-in phrase and every
 * gate passes; ends at its window or limits with Stop all; survives a restart; leaves a reconciled report; never
 * answers approvals. A simulated run does not close item 22 on its own (the LIVE rehearsal is separate).
 */
let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
afterEach(async () => { await t?.close(); t = undefined; });

const q = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).all(...(p as never[])) as any[];
const body = (o: object = {}) => ({ mode: 'rehearsal', confirm: OPT_IN, maxMinutes: 10, maxTurns: 50, maxCostUsd: 0, maxConcurrent: 1, ...o });
let offset = 0; // the simulated clock runs with real time, and jumps forward when a test says so
async function company(commands: 'box' | 'host' = 'box') {
  t = await makeTestApp({ commands });
  offset = 0;
  t.ctx.overnight.clock = () => Date.now() + offset;
  const a = createEmployee(t.ctx.db, { name: 'Ada', role: 'r', provider: 'mock' } as never);
  return { ctx: t.ctx, a };
}

describe('P1 item 22: overnight gates', () => {
  it('refused without the sandbox, without the exact opt-in, and unattended without a passed rehearsal', async () => {
    const c = await company('host');
    const r1 = await t!.inject('POST', '/api/overnight', body());
    expect(r1.statusCode).toBe(409);
    expect(r1.json().error.message).toMatch(/not set to run in the OS sandbox/);
    await t!.close(); t = undefined;
    await company('box');
    expect((await t!.inject('POST', '/api/overnight', body({ confirm: 'yes' }))).statusCode).toBe(400);
    const r3 = await t!.inject('POST', '/api/overnight', body({ mode: 'unattended' }));
    expect(r3.statusCode).toBe(409);
    expect(r3.json().error.message).toMatch(/No supervised rehearsal has passed/);
    expect(q(t!.ctx, "SELECT 1 FROM overnight_runs")).toEqual([]);
    void c;
  });
});

describe('P1 item 22: limits, window, Stop, restart and the report', () => {
  it('the turn limit ends the run with Stop all; the report reconciles; a pending approval is left for the CEO', async () => {
    const { ctx, a } = await company();
    t!.mock.script(a.id, [{ text: '1' }]); t!.mock.script(a.id, [{ text: '2' }]); t!.mock.script(a.id, [{ text: '3' }]);
    const run = (await t!.inject('POST', '/api/overnight', body({ maxTurns: 2 }))).json();
    expect(run.status).toBe('running');
    const s = ctx.orchestrator.startSession(a.id);
    const apr = ctx.approvals.request({ employeeId: a.id, sessionId: s.id, tool: 'write_file', risk: 'write', summary: 'write x', args: {} });
    for (const i of [1, 2, 3]) ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: `job ${i}` });
    await waitFor(() => (ctx.overnight.get(run.id).status as string) !== 'running', 15_000);
    const done = ctx.overnight.get(run.id);
    expect(done).toMatchObject({ status: 'stopped', end_reason: expect.stringMatching(/turn limit was reached \(2 of 2\)/) });
    expect(done.report.reconciliation).toMatchObject({ matches: true, counted: { turns: 2 } });
    expect(done.report.approvals.map((x: { id: string }) => x.id)).toEqual([apr.id]);
    expect(ctx.approvals.get(apr.id)!.status).toBe('pending'); // never answered for the CEO
    expect(q(ctx, "SELECT 1 FROM activations WHERE status IN ('queued', 'running')")).toEqual([]);
    expect(q(ctx, "SELECT kind, status FROM live_checks")).toEqual([{ kind: 'supervised_rehearsal', status: 'passed' }]);
  });

  it('the window ends it on a simulated clock; a passed rehearsal then lets an unattended run start', async () => {
    const { ctx, a } = await company();
    t!.mock.script(a.id, [{ delayMs: 50 }, { text: 'ok' }]);
    const run = (await t!.inject('POST', '/api/overnight', body({ maxMinutes: 10 }))).json();
    ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' });
    offset += 11 * 60_000;
    await ctx.overnight.tick();
    expect(ctx.overnight.get(run.id)).toMatchObject({ status: 'completed', end_reason: expect.stringMatching(/window ended/) });
    const u = await t!.inject('POST', '/api/overnight', body({ mode: 'unattended', maxMinutes: 60 }));
    expect(u.statusCode, u.body).toBe(201);
    await t!.inject('POST', `/api/overnight/${u.json().id}/stop`, {});
  });

  it('the cost limit ends it; Stop all by the CEO ends it too', async () => {
    const { ctx, a } = await company();
    const r1 = (await t!.inject('POST', '/api/overnight', body({ maxCostUsd: 0.5 }))).json();
    ctx.db.raw.prepare("INSERT INTO usage (id, employee_id, kind, cost_usd, ts) VALUES ('u1', ?, 'measured', 0.6, ?)").run(a.id, new Date(Date.now() + 1000).toISOString());
    await ctx.overnight.tick();
    expect(ctx.overnight.get(r1.id)).toMatchObject({ status: 'stopped', end_reason: expect.stringMatching(/cost limit/) });
    const r2 = (await t!.inject('POST', '/api/overnight', body())).json();
    await t!.inject('POST', '/api/stop-all', {});
    expect(ctx.overnight.get(r2.id)).toMatchObject({ status: 'stopped', end_reason: 'Stop all by the CEO.' });
  });

  it('a restart keeps the run; it ends at its window afterwards', async () => {
    const { ctx } = await company();
    const run = (await t!.inject('POST', '/api/overnight', body({ maxMinutes: 10 }))).json();
    ctx.overnight.recoverOnBoot(); // what boot does
    expect(ctx.overnight.get(run.id).status).toBe('running');
    offset += 11 * 60_000;
    await ctx.overnight.tick();
    expect(ctx.overnight.get(run.id).status).toBe('completed');
  });
});

describe('P1 item 22: what counts as a passed rehearsal', () => {
  it('found in the browser: a rehearsal the CEO stops at once, with no work done, does not unlock unattended runs', async () => {
    const { ctx } = await company();
    const run = (await t!.inject('POST', '/api/overnight', body())).json();
    await t!.inject('POST', `/api/overnight/${run.id}/stop`, {});
    expect(q(ctx, "SELECT status FROM live_checks")).toEqual([{ status: 'failed' }]);
    const u = await t!.inject('POST', '/api/overnight', body({ mode: 'unattended' }));
    expect(u.statusCode).toBe(409);
    expect(u.json().error.message).toMatch(/No supervised rehearsal has passed/);
  });

  it('a window that passes with no turn run is not a pass either', async () => {
    const { ctx } = await company();
    const run = (await t!.inject('POST', '/api/overnight', body({ maxMinutes: 5 }))).json();
    offset += 6 * 60_000;
    await ctx.overnight.tick();
    expect(ctx.overnight.get(run.id).status).toBe('completed');
    const check = q(ctx, "SELECT status, evidence FROM live_checks")[0];
    expect(check.status).toBe('failed');
    expect(JSON.parse(check.evidence).why).toMatch(/no turn ran/);
  });
});

it('found in the live rehearsal: a task left assigned and untouched means the rehearsal did not pass', async () => {
  const { ctx, a } = await company();
  t!.mock.script(a.id, [{ text: 'I will look at it later.' }]);
  const run = (await t!.inject('POST', '/api/overnight', body({ maxMinutes: 5 }))).json();
  const task = ctx.tasks.create({ title: 'Count invoices', assigneeId: a.id }, 'ceo');
  await ctx.orchestrator.onIdle();
  offset += 6 * 60_000;
  await ctx.overnight.tick();
  const done = ctx.overnight.get(run.id);
  expect(done.report.unfinished).toEqual([expect.objectContaining({ taskId: task.id, employeeName: 'Ada' })]);
  const check = q(ctx, 'SELECT status, evidence FROM live_checks')[0];
  expect(check.status).toBe('failed');
  expect(JSON.parse(check.evidence).why).toMatch(/left assigned or in progress/);
});
