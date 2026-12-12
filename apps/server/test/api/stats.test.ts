import { afterEach, describe, expect, it } from 'vitest';
import { createEmployee } from '../../src/org/repo';
import { createSession } from '../../src/orchestrator/sessions';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const use = (emp: string, ses: string, kind: string, i: number | null, o: number | null, c: number | null, ts = hoursAgo(1)) =>
  t.ctx.db.raw.prepare('INSERT INTO usage (id, employee_id, session_id, kind, input_tokens, output_tokens, cost_usd, ts) VALUES (?,?,?,?,?,?,?,?)')
    .run(`u_${Math.random()}`, emp, ses, kind, i, o, c, ts);
const activation = (emp: string, status: string, start: string, end: string, error: string | null = null) =>
  t.ctx.db.raw.prepare("INSERT INTO activations (id, employee_id, reason, status, created_at, started_at, ended_at, error) VALUES (?, ?, 'manual', ?, ?, ?, ?, ?)")
    .run(`act_${Math.random()}`, emp, status, start, start, end, error);

describe('GET /api/stats', () => {
  it('counts employees by state; archived ones are not counted', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Ann', role: 'r', provider: 'mock' });
    const b = createEmployee(t.ctx.db, { name: 'Bo', role: 'r', provider: 'mock' });
    const c = createEmployee(t.ctx.db, { name: 'Cy', role: 'r', provider: 'mock' });
    createEmployee(t.ctx.db, { name: 'Di', role: 'r', provider: 'mock' }); // never ran: offline
    const gone = createEmployee(t.ctx.db, { name: 'Ed', role: 'r', provider: 'mock' });
    t.ctx.db.raw.prepare("UPDATE employees SET status = 'archived' WHERE id = ?").run(gone.id);
    const sa = createSession(t.ctx, a.id, 'mock');
    const sb = createSession(t.ctx, b.id, 'mock');
    const sc = createSession(t.ctx, c.id, 'mock');
    t.ctx.db.raw.prepare("UPDATE sessions SET status = 'running', activity = 'coding' WHERE id = ?").run(sa.id);
    t.ctx.db.raw.prepare("UPDATE sessions SET status = 'idle', activity = 'idle' WHERE id = ?").run(sb.id);
    t.ctx.db.raw.prepare("UPDATE sessions SET status = 'waiting_approval', activity = 'awaiting_approval' WHERE id = ?").run(sc.id);
    const s = (await t.inject('GET', '/api/stats')).json();
    expect(s.employees).toEqual({ total: 4, active: 1, idle: 1, blocked: 1, offline: 1, queued: 0 });
  });

  it('F4: an employee with work queued behind the concurrency cap counts as queued, not idle or offline', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Ann', role: 'r', provider: 'mock' });
    const rex = createEmployee(t.ctx.db, { name: 'Rex', role: 'r', provider: 'mock' }); // no session yet
    const bo = createEmployee(t.ctx.db, { name: 'Bo', role: 'r', provider: 'mock' }); // idle session
    const sa = createSession(t.ctx, a.id, 'mock');
    const sb = createSession(t.ctx, bo.id, 'mock');
    t.ctx.db.raw.prepare("UPDATE sessions SET status = 'running', activity = 'coding' WHERE id = ?").run(sa.id);
    t.ctx.db.raw.prepare("UPDATE sessions SET status = 'idle', activity = 'idle' WHERE id = ?").run(sb.id);
    const queue = (emp: string) => t.ctx.db.raw.prepare("INSERT INTO activations (id, employee_id, reason, status, created_at) VALUES (?, ?, 'manual', 'queued', ?)").run(`act_${Math.random()}`, emp, hoursAgo(0));
    queue(rex.id); queue(bo.id); queue(a.id); // Ann is running: she stays active
    const s = (await t.inject('GET', '/api/stats')).json();
    expect(s.employees).toEqual({ total: 3, active: 1, idle: 0, blocked: 0, offline: 0, queued: 2 });
  });

  it('P0-A: a stopped employee with held meeting or workflow work counts as offline (stopped), not queued', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Ann', role: 'r', provider: 'mock' });
    const sa = createSession(t.ctx, a.id, 'mock');
    t.ctx.db.raw.prepare("UPDATE sessions SET status = 'stopped', activity = 'idle' WHERE id = ?").run(sa.id);
    t.ctx.db.raw.prepare("INSERT INTO activations (id, employee_id, reason, ref_type, status, created_at) VALUES ('act_held', ?, 'meeting', 'meeting', 'queued', ?)")
      .run(a.id, hoursAgo(0));
    const s = (await t.inject('GET', '/api/stats')).json();
    expect(s.employees).toMatchObject({ total: 1, offline: 1, queued: 0 });
  });

  it('keeps measured, estimated and unavailable usage apart and counts unavailable turns', async () => {
    t = await makeTestApp();
    const e = createEmployee(t.ctx.db, { name: 'Ann', role: 'r', provider: 'mock' });
    const s = createSession(t.ctx, e.id, 'mock');
    use(e.id, s.id, 'measured', 100, 20, 0.5);
    use(e.id, s.id, 'measured', 50, 10, null);
    use(e.id, s.id, 'estimated', 7, 3, null);
    use(e.id, s.id, 'unavailable', null, null, null);
    use(e.id, s.id, 'unavailable', null, null, null);
    const { usage } = (await t.inject('GET', '/api/stats')).json();
    expect(usage.measured).toEqual({ tokens: 180, costUsd: 0.5, turns: 2 });
    expect(usage.estimated).toEqual({ tokens: 10, turns: 1 });
    expect(usage.unavailableCount).toBe(2);
  });

  it('with no usage, measured cost is null, not zero', async () => {
    t = await makeTestApp();
    const { usage } = (await t.inject('GET', '/api/stats')).json();
    expect(usage.measured).toEqual({ tokens: 0, costUsd: null, turns: 0 });
    expect(usage.unavailableCount).toBe(0);
  });

  it('since filters usage, completed tasks and failures; 24h is the default', async () => {
    t = await makeTestApp();
    const e = createEmployee(t.ctx.db, { name: 'Ann', role: 'r', provider: 'mock' });
    const s = createSession(t.ctx, e.id, 'mock');
    use(e.id, s.id, 'measured', 10, 0, 1, hoursAgo(2));
    use(e.id, s.id, 'measured', 1000, 0, 9, hoursAgo(24 * 3));
    use(e.id, s.id, 'measured', 100000, 0, 99, hoursAgo(24 * 20));
    activation(e.id, 'failed', hoursAgo(3), hoursAgo(3), 'boom');
    activation(e.id, 'failed', hoursAgo(24 * 3), hoursAgo(24 * 3), 'old');
    const task = (ago: number, status: string) => t.ctx.db.raw.prepare(
      "INSERT INTO tasks (id, title, status, created_by, created_at, updated_at) VALUES (?, 'x', ?, 'ceo', ?, ?)",
    ).run(`tsk_${Math.random()}`, status, hoursAgo(ago), hoursAgo(ago));
    task(1, 'completed'); task(24 * 3, 'completed'); task(24 * 3, 'failed');
    const get = async (q = '') => (await t.inject('GET', `/api/stats${q}`)).json();
    const d = await get();
    expect(d.since).toBe('24h');
    expect(d.usage.measured.tokens).toBe(10);
    expect(d.tasks).toEqual({ completed: 1, failed: 0 });
    expect(d.failures24h).toBe(1);
    expect(d.recentFailures).toHaveLength(1);
    const w = await get('?since=7d');
    expect(w.usage.measured).toEqual({ tokens: 1010, costUsd: 10, turns: 2 });
    expect(w.tasks).toEqual({ completed: 2, failed: 1 });
    expect(w.recentFailures).toHaveLength(2);
    expect(w.failures24h).toBe(1); // always the last 24 hours
    expect((await get('?since=30d')).usage.measured.tokens).toBe(101010);
    expect((await t.inject('GET', '/api/stats?since=1y')).statusCode).toBe(400);
  });

  it('counts running projects, active meetings and pending approvals', async () => {
    t = await makeTestApp();
    const e = createEmployee(t.ctx.db, { name: 'Ann', role: 'r', provider: 'mock' });
    const prj = (await t.inject('POST', '/api/projects', { name: 'Site' })).json();
    await t.inject('POST', '/api/projects', { name: 'Idle one' });
    t.ctx.db.raw.prepare("INSERT INTO tasks (id, project_id, title, status, created_by, created_at, updated_at) VALUES ('tsk_a', ?, 'x', 'in_progress', 'ceo', ?, ?)").run(prj.id, hoursAgo(1), hoursAgo(1));
    t.ctx.db.raw.prepare("INSERT INTO approvals (id, employee_id, kind, summary, status, created_at) VALUES ('apr_a', ?, 'tool', 's', 'pending', ?)").run(e.id, hoursAgo(1));
    const s = (await t.inject('GET', '/api/stats')).json();
    expect(s.projects.running).toBe(1);
    expect(s.approvals.pending).toBe(1);
    expect(s.meetings.active).toBe(0);
    expect(Array.isArray(s.recent)).toBe(true);
  });
});

describe('GET /api/analytics', () => {
  it('buckets completed tasks, splits usage by employee and kind, and bins turn durations', async () => {
    t = await makeTestApp();
    const a = createEmployee(t.ctx.db, { name: 'Ann', role: 'r', provider: 'mock' });
    const b = createEmployee(t.ctx.db, { name: 'Bo', role: 'r', provider: 'mock' });
    const sa = createSession(t.ctx, a.id, 'mock');
    const sb = createSession(t.ctx, b.id, 'mock');
    use(a.id, sa.id, 'measured', 100, 20, 0.5);
    use(a.id, sa.id, 'estimated', 7, 3, null);
    use(b.id, sb.id, 'unavailable', null, null, null);
    const t0 = hoursAgo(5);
    activation(a.id, 'done', t0, new Date(Date.parse(t0) + 2000).toISOString());
    activation(a.id, 'done', t0, new Date(Date.parse(t0) + 40_000).toISOString());
    t.ctx.db.raw.prepare("INSERT INTO tasks (id, title, status, created_by, created_at, updated_at) VALUES ('tsk_1', 'x', 'completed', 'ceo', ?, ?)").run(hoursAgo(2), hoursAgo(2));
    const r = (await t.inject('GET', '/api/analytics?since=7d')).json();
    expect(r.tasksOverTime).toHaveLength(7);
    expect(r.tasksOverTime.reduce((n: number, x: { completed: number }) => n + x.completed, 0)).toBe(1);
    const ann = r.usageByEmployee.find((x: { employeeId: string }) => x.employeeId === a.id);
    expect(ann).toMatchObject({ name: 'Ann', measured: { tokens: 120, turns: 1 }, estimated: { tokens: 10, turns: 1 }, unavailableTurns: 0 });
    expect(r.usageByEmployee.find((x: { employeeId: string }) => x.employeeId === b.id)).toMatchObject({ unavailableTurns: 1, measured: { tokens: 0 } });
    expect(r.turnDurations.n).toBe(2);
    expect(r.turnDurations.buckets.reduce((n: number, x: { count: number }) => n + x.count, 0)).toBe(2);
    expect(r.meetings).toMatchObject({ total: 0 });
    expect(r.workflows).toMatchObject({ total: 0 });
    expect((await t.inject('GET', '/api/analytics')).json().tasksOverTime).toHaveLength(24);
  });
});
