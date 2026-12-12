import { afterEach, describe, expect, it } from 'vitest';
import { createEmployee } from '../../src/org/repo';
import { createSession } from '../../src/orchestrator/sessions';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const use = (emp: string, ses: string, kind: string, i: number | null, o: number | null, c: number | null) =>
  t.ctx.db.raw.prepare('INSERT INTO usage (id, employee_id, session_id, kind, input_tokens, output_tokens, cost_usd, ts) VALUES (?,?,?,?,?,?,?,?)')
    .run(`u_${Math.random()}`, emp, ses, kind, i, o, c, new Date().toISOString());

describe('inspector endpoints', () => {
  it('usage keeps measured, estimated and unavailable apart and never sums them', async () => {
    t = await makeTestApp();
    const e = createEmployee(t.ctx.db, { name: 'Ann', role: 'r', provider: 'mock' });
    const s = createSession(t.ctx, e.id, 'mock');
    use(e.id, s.id, 'measured', 100, 20, 0.5);
    use(e.id, s.id, 'measured', 50, 10, null);
    use(e.id, s.id, 'estimated', 7, 3, null);
    use(e.id, s.id, 'unavailable', null, null, null);
    const r = await t.inject('GET', `/api/employees/${e.id}/usage`);
    expect(r.statusCode).toBe(200);
    const { totals, sessions } = r.json();
    expect(totals.measured).toEqual({ turns: 2, inputTokens: 150, outputTokens: 30, costUsd: 0.5 });
    expect(totals.estimated).toEqual({ turns: 1, inputTokens: 7, outputTokens: 3, costUsd: null });
    expect(totals.unavailable).toEqual({ turns: 1, inputTokens: null, outputTokens: null, costUsd: null });
    expect(sessions).toHaveLength(3);
    expect(sessions.every((x: { sessionId: string }) => x.sessionId === s.id)).toBe(true);
    expect((await t.inject('GET', '/api/employees/emp_nope/usage')).statusCode).toBe(404);
  });

  it('metrics count tasks and turns and report no rate before any turn finished', async () => {
    t = await makeTestApp();
    const e = createEmployee(t.ctx.db, { name: 'Ann', role: 'r', provider: 'mock' });
    expect((await t.inject('GET', `/api/employees/${e.id}/metrics`)).json()).toMatchObject({ tasksCompleted: 0, failureRate: null, avgTurnMs: null });
    const ins = (status: string, start: string, end: string) =>
      t.ctx.db.raw.prepare("INSERT INTO activations (id, employee_id, reason, status, created_at, started_at, ended_at) VALUES (?, ?, 'manual', ?, ?, ?, ?)")
        .run(`act_${Math.random()}`, e.id, status, start, start, end);
    ins('done', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:02.000Z');
    ins('done', '2026-01-01T00:01:00.000Z', '2026-01-01T00:01:04.000Z');
    ins('failed', '2026-01-01T00:02:00.000Z', '2026-01-01T00:02:01.000Z');
    const m = (await t.inject('GET', `/api/employees/${e.id}/metrics`)).json();
    expect(m.activations).toMatchObject({ done: 2, failed: 1 });
    expect(m.avgTurnMs).toBe(3000);
    expect(m.failureRate).toBeCloseTo(1 / 3);
  });

  it('events can be filtered to one employee', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Ann', role: 'r', provider: 'mock' });
    const b = createEmployee(t.ctx.db, { name: 'Bo', role: 'r', provider: 'mock' });
    t.ctx.bus.emit({ type: 'system.notice', employeeId: a.id, payload: { message: 'a1' } });
    t.ctx.bus.emit({ type: 'system.notice', employeeId: b.id, payload: { message: 'b1' } });
    t.ctx.bus.emit({ type: 'system.notice', employeeId: a.id, payload: { message: 'a2' } });
    const r = (await t.inject('GET', `/api/events?employeeId=${a.id}`)).json().events;
    expect(r.map((e: { payload: { message: string } }) => e.payload.message)).toEqual(['a1', 'a2']);
    const lim = (await t.inject('GET', `/api/events?employeeId=${a.id}&limit=1`)).json().events;
    expect(lim.map((e: { payload: { message: string } }) => e.payload.message)).toEqual(['a2']);
  });
});
