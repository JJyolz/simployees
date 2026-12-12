import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../src/context';
import { createEmployee } from '../../src/org/repo';
import { reconcileOnBoot } from '../../src/orchestrator/reconcile';
import { makeTestApp } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

/**
 * P0 item 2: one employee work state, computed in one place and shown the same way everywhere (employee list,
 * employee detail, stats). Each state carries a plain reason and the next action for the CEO where there is one.
 */
let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
afterEach(async () => { await t?.close(); t = undefined; });

type View = { workState: { state: string; reason: string | null; next: string | null } };
const view = async (id: string) => (await t!.inject('GET', `/api/employees/${id}`)).json() as View;
const listed = async (id: string) => ((await t!.inject('GET', '/api/employees')).json() as (View & { id: string })[]).find((e) => e.id === id)!;
const hire = (ctx: AppContext, name: string, extra: object = {}) => createEmployee(ctx.db, { name, role: 'r', provider: 'mock', ...extra } as never);

describe('P0 item 2: one work state for every view', () => {
  it('idle, running, queued, waiting for approval, provider down, stopped, failed, recovering and paused, the same in list and detail', async () => {
    t = await makeTestApp({ settings: { maxConcurrentAgents: 1 }, orchestrator: { backoffMs: [60_000] } });
    const { ctx } = t;
    const a = hire(ctx, 'Ada'); const b = hire(ctx, 'Bob');
    const state = async (id: string) => {
      const [d, l] = [await view(id), await listed(id)];
      expect(l.workState).toEqual(d.workState); // list and detail agree
      return d.workState;
    };
    expect(await state(a.id)).toMatchObject({ state: 'idle' });

    t.mock.script(a.id, [{ delayMs: 400 }, { text: 'ok' }]);
    ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' });
    ctx.orchestrator.enqueue({ employeeId: b.id, reason: 'manual', input: 'y' });
    expect(await state(a.id)).toMatchObject({ state: 'running' });
    expect(await state(b.id)).toMatchObject({ state: 'queued', reason: expect.stringMatching(/waiting for a free slot/i) });
    await ctx.orchestrator.onIdle();

    t.mock.script(a.id, [{ tool: 'write_file', args: { path: 'x.md', content: 'x' } }, { text: 'ok' }]); // standard profile: asks
    ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'write' });
    await waitFor(() => ctx.approvals.list('pending').length === 1);
    expect(await state(a.id)).toMatchObject({ state: 'blocked', reason: expect.stringMatching(/approval/i), next: expect.stringMatching(/approve or deny/i) });
    ctx.approvals.resolve(ctx.approvals.list('pending')[0]!.id, 'deny');
    await ctx.orchestrator.onIdle();

    t.mock.script(b.id, [{ error: { kind: 'transient', message: 'Ollama not reachable' } }]);
    ctx.orchestrator.enqueue({ employeeId: b.id, reason: 'manual', input: 'z' });
    await waitFor(() => (ctx.db.raw.prepare("SELECT 1 FROM activations WHERE employee_id = ? AND status = 'queued' AND not_before IS NOT NULL").get(b.id)) !== undefined);
    expect(await state(b.id)).toMatchObject({ state: 'blocked', reason: expect.stringMatching(/provider.*unreachable|retry/i) });

    await ctx.orchestrator.stopEmployee(b.id, 'CEO stop');
    expect(await state(b.id)).toMatchObject({ state: 'stopped', next: expect.stringMatching(/resume/i) });

    t.mock.script(a.id, [{ error: { kind: 'fatal', message: 'model crashed' } }]);
    ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'boom' });
    await ctx.orchestrator.onIdle();
    expect(await state(a.id)).toMatchObject({ state: 'failed', reason: expect.stringMatching(/model crashed/) });

    // a crash: boot marks the session disconnected and queues a recovery turn
    const c = hire(ctx, 'Cy', { autonomy: 'manual' });
    ctx.orchestrator.startSession(c.id);
    ctx.db.raw.prepare("UPDATE sessions SET status = 'disconnected', activity = 'offline' WHERE employee_id = ?").run(c.id);
    ctx.db.raw.prepare("INSERT INTO activations (id, employee_id, reason, input, status, created_at) VALUES ('act_rec', ?, 'recovery', 'x', 'queued', ?)").run(c.id, new Date().toISOString());
    expect(await state(c.id)).toMatchObject({ state: 'recovering' });

    await t.inject('POST', `/api/employees/${a.id}/pause`, {});
    expect(await state(a.id)).toMatchObject({ state: 'paused' });
  });

  it('stats count employees by the same states', async () => {
    t = await makeTestApp();
    const a = hire(t.ctx, 'Ada');
    t.ctx.orchestrator.startSession(a.id);
    await t.ctx.orchestrator.stopEmployee(a.id, 'stop');
    const s = (await t.inject('GET', '/api/stats')).json();
    expect(s.workStates).toMatchObject({ stopped: 1 });
    expect(reconcileOnBoot).toBeDefined();
  });
});
