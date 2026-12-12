import { afterEach, describe, expect, it } from 'vitest';
import type { Settings } from '@simployees/shared';
import { createEmployee } from '../../src/org/repo';
import type { OrchestratorOptions } from '../../src/orchestrator/scheduler';
import { trimDanglingToolCalls } from '../../src/orchestrator/sessions';
import { sweepStaleSessions } from '../../src/orchestrator/watchdog';
import type { RuntimeAdapter, TurnResult } from '../../src/runtime/types';
import { makeTestApp } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

async function setup(settings: Partial<Settings> = {}, orchestrator: OrchestratorOptions = {}) {
  t = await makeTestApp({ settings, orchestrator: { backoffMs: [10, 20], ...orchestrator } });
  return t;
}
const hire = (name: string, provider: 'mock' | 'ollama' | 'demo' = 'mock') =>
  createEmployee(t.ctx.db, { name, role: `${name} role`, provider });
const events = (type?: string) => t.ctx.bus.since(0, 100000).filter((e) => !type || e.type === type);
const sessionRow = (employeeId: string) =>
  t.ctx.db.raw.prepare('SELECT * FROM sessions WHERE employee_id = ? ORDER BY rowid DESC LIMIT 1').get(employeeId) as any;
const activationRow = (id: string) => t.ctx.db.raw.prepare('SELECT * FROM activations WHERE id = ?').get(id) as any;

describe('orchestrator', () => {
  it('independent sessions: two employees run concurrently with distinct sessions and histories', async () => {
    await setup({ maxConcurrentAgents: 2 });
    const a = hire('Ada');
    const b = hire('Bob');
    t.mock.script(a.id, [{ delayMs: 300 }, { text: 'from ada' }]);
    t.mock.script(b.id, [{ delayMs: 300 }, { text: 'from bob' }]);
    const o = t.ctx.orchestrator;
    o.enqueue({ employeeId: a.id, reason: 'manual', input: 'hi ada' });
    o.enqueue({ employeeId: b.id, reason: 'manual', input: 'hi bob' });
    // both turns start synchronously inside enqueue, before either can end
    expect(events('turn.started')).toHaveLength(2);
    expect(events('turn.ended')).toHaveLength(0);
    await o.onIdle();
    const sa = sessionRow(a.id);
    const sb = sessionRow(b.id);
    expect(sa.id).not.toBe(sb.id);
    expect(sa.status).toBe('idle');
    const ha = JSON.parse((t.ctx.db.raw.prepare('SELECT messages FROM session_history WHERE session_id = ?').get(sa.id) as any).messages);
    const hb = JSON.parse((t.ctx.db.raw.prepare('SELECT messages FROM session_history WHERE session_id = ?').get(sb.id) as any).messages);
    expect(ha.map((m: any) => m.content)).toEqual(['hi ada', 'from ada']);
    expect(hb.map((m: any) => m.content)).toEqual(['hi bob', 'from bob']);
    expect(sa.provider_session_id).toBe(`mock_${sa.id}`);
    // second turn reuses the same session and its history
    o.enqueue({ employeeId: a.id, reason: 'manual', input: 'again' });
    await o.onIdle();
    expect(sessionRow(a.id).id).toBe(sa.id);
    const ha2 = JSON.parse((t.ctx.db.raw.prepare('SELECT messages FROM session_history WHERE session_id = ?').get(sa.id) as any).messages);
    expect(ha2.map((m: any) => m.content)).toEqual(['hi ada', 'from ada', 'again', 'ok']);
    // usage row per turn, labelled with the adapter kind
    const usage = t.ctx.db.raw.prepare('SELECT kind FROM usage').all() as any[];
    expect(usage).toHaveLength(3);
    expect(usage.every((u) => u.kind === 'estimated')).toBe(true);
  });

  it('cap 1: the second employee waits until the first is done', async () => {
    await setup({ maxConcurrentAgents: 1 });
    const a = hire('Ada');
    const b = hire('Bob');
    t.mock.script(a.id, [{ delayMs: 40 }, { text: 'a' }]);
    t.mock.script(b.id, [{ text: 'b' }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' });
    t.ctx.orchestrator.enqueue({ employeeId: b.id, reason: 'manual', input: 'y' });
    await t.ctx.orchestrator.onIdle();
    const order = events().filter((e) => e.type === 'turn.started' || e.type === 'turn.ended')
      .map((e) => `${e.type}:${e.employeeId === a.id ? 'a' : 'b'}`);
    expect(order).toEqual(['turn.started:a', 'turn.ended:a', 'turn.started:b', 'turn.ended:b']);
  });

  it('one running activation per employee; queue is FIFO by priority then created_at', async () => {
    await setup({ maxConcurrentAgents: 1 });
    const a = hire('Ada');
    const b = hire('Bob');
    const c = hire('Cy');
    t.mock.script(a.id, [{ delayMs: 30 }]);
    const o = t.ctx.orchestrator;
    o.enqueue({ employeeId: a.id, reason: 'manual', input: '1' });
    o.enqueue({ employeeId: b.id, reason: 'manual', input: '2' });
    o.enqueue({ employeeId: c.id, reason: 'meeting', input: '3', priority: 'urgent' });
    await o.onIdle();
    const started = events('turn.started').map((e) => e.employeeId);
    expect(started).toEqual([a.id, c.id, b.id]);
  });

  it('stopEmployee during a 5 s mock delay → stopped within 1 s, activity idle, queued cancelled', async () => {
    await setup();
    const a = hire('Ada');
    t.mock.script(a.id, [{ delayMs: 5000 }, { text: 'never' }]);
    const o = t.ctx.orchestrator;
    const act = o.enqueue({ employeeId: a.id, reason: 'manual', input: 'long' })!;
    const queued = o.enqueue({ employeeId: a.id, reason: 'manual', input: 'next' })!;
    await waitFor(() => events('turn.started').length === 1);
    const t0 = Date.now();
    await o.stopEmployee(a.id, 'ceo pressed stop');
    expect(Date.now() - t0).toBeLessThan(1000);
    const s = sessionRow(a.id);
    expect(s.status).toBe('stopped');
    expect(s.activity).toBe('idle');
    expect(activationRow(act.id).status).toBe('cancelled');
    expect(activationRow(queued.id).status).toBe('cancelled');
    await o.onIdle();
    expect(sessionRow(a.id).status).toBe('stopped');
    expect(events('session.status').at(-1)!.payload.status).toBe('stopped');
    expect(events('activity.changed').at(-1)!.payload.activity).toBe('idle');
    const audit = t.ctx.db.raw.prepare("SELECT actor FROM audit_log WHERE action = 'employee.stop'").get() as any;
    expect(audit.actor).toBe('ceo');
    // after a stop, the next activation reuses the same session (history kept); like the manual-activation route,
    // the CEO's instruction first makes the stopped session ready again (a stopped employee waits for the CEO)
    o.startSession(a.id);
    o.enqueue({ employeeId: a.id, reason: 'manual', input: 'back' });
    await o.onIdle();
    expect(sessionRow(a.id).id).toBe(s.id);
    expect(sessionRow(a.id).status).toBe('idle');
  });

  it('stopAll stops 2 running and cancels queued', async () => {
    await setup({ maxConcurrentAgents: 2 });
    const [a, b, c] = [hire('Ada'), hire('Bob'), hire('Cy')];
    for (const e of [a, b, c]) t.mock.script(e.id, [{ delayMs: 5000 }]);
    const o = t.ctx.orchestrator;
    for (const e of [a, b, c]) o.enqueue({ employeeId: e.id, reason: 'manual', input: 'go' });
    await waitFor(() => events('turn.started').length === 2);
    const res = await o.stopAll('panic');
    expect(res).toEqual({ stopped: 3 });
    await o.onIdle();
    const statuses = (t.ctx.db.raw.prepare('SELECT status FROM activations').all() as any[]).map((r) => r.status);
    expect(statuses).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect(events('turn.started')).toHaveLength(2); // the queued one never started
    expect(sessionRow(a.id).status).toBe('stopped');
    expect(sessionRow(b.id).status).toBe('stopped');
    expect(t.ctx.db.raw.prepare("SELECT COUNT(*) n FROM sessions WHERE status = 'running'").get()).toEqual({ n: 0 });
  });

  it('activation retries transient errors then fails', async () => {
    await setup({ activationMaxAttempts: 3 });
    const a = hire('Ada');
    const err = { error: { kind: 'transient' as const, message: 'Ollama not reachable at http://127.0.0.1:11434' } };
    t.mock.script(a.id, [err]);
    t.mock.script(a.id, [err]);
    t.mock.script(a.id, [err]);
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    await t.ctx.orchestrator.onIdle();
    const row = activationRow(act.id);
    expect(row.status).toBe('failed');
    expect(row.attempts).toBe(3);
    expect(row.error).toContain('Ollama not reachable');
    const s = sessionRow(a.id);
    expect(s.status).toBe('failed');
    expect(s.last_error).toContain('Ollama not reachable');
    const failed = events('session.status').filter((e) => e.payload.status === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.payload.message).toContain('Ollama not reachable');
    expect(events('activity.changed').map((e) => e.payload.activity)).toContain('provider_unreachable'); // R6: a transient error is not a rate limit
    expect(events('turn.started')).toHaveLength(3);
  });

  it('a transient error followed by success completes the activation', async () => {
    await setup();
    const a = hire('Ada');
    t.mock.script(a.id, [{ error: { kind: 'rate_limited', message: 'slow down' } }]);
    t.mock.script(a.id, [{ text: 'done' }]);
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    await t.ctx.orchestrator.onIdle();
    expect(activationRow(act.id)).toMatchObject({ status: 'done', attempts: 2 });
    expect(sessionRow(a.id).status).toBe('idle');
  });

  it('a backoff that expires between pump\'s look and its wake-timer lookup still wakes the scheduler', async () => {
    // the injected clock advances 10 ms per read, so the 2nd read (the wake-timer lookup) is past not_before
    let ticks = -1;
    const base = Date.now();
    await setup({}, { now: () => new Date(base + Math.max(0, ticks++) * 10).toISOString() });
    const a = hire('Ada');
    t.mock.script(a.id, [{ text: 'done' }]);
    t.ctx.orchestrator.pauseEmployee(a.id);
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    t.ctx.db.raw.prepare('UPDATE activations SET not_before = ? WHERE id = ?').run(new Date(base + 5).toISOString(), act.id);
    ticks = 0; // first read (pump's look) = base, before not_before; later reads are after it
    t.ctx.orchestrator.resumeEmployee(a.id);
    await Promise.race([
      t.ctx.orchestrator.onIdle(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('scheduler never woke the backed-off activation')), 2000)),
    ]);
    expect(activationRow(act.id).status).toBe('done');
  });

  it('unknown or unregistered provider fails the activation with a config error, no crash', async () => {
    await setup();
    const a = hire('Ada', 'ollama'); // the test app registers only the mock adapter
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    await t.ctx.orchestrator.onIdle();
    const row = activationRow(act.id);
    expect(row.status).toBe('failed');
    expect(row.attempts).toBe(1);
    expect(row.error).toMatch(/ollama/i);
    expect(sessionRow(a.id).status).toBe('failed');
  });

  it('dedupeKey duplicate → null', async () => {
    await setup();
    const a = hire('Ada');
    const o = t.ctx.orchestrator;
    expect(o.enqueue({ employeeId: a.id, reason: 'message', refType: 'message', refId: 'msg_1', input: 'x', dedupeKey: 'msg:1' })).not.toBeNull();
    expect(o.enqueue({ employeeId: a.id, reason: 'message', input: 'x', dedupeKey: 'msg:1' })).toBeNull();
    await o.onIdle();
    expect(t.ctx.db.raw.prepare('SELECT COUNT(*) n FROM activations').get()).toEqual({ n: 1 });
  });

  it('maxActivationsPerEmployeePerHour → null and limits.hit', async () => {
    await setup({ maxActivationsPerEmployeePerHour: 2 });
    const a = hire('Ada');
    const o = t.ctx.orchestrator;
    expect(o.enqueue({ employeeId: a.id, reason: 'manual', input: '1' })).not.toBeNull();
    expect(o.enqueue({ employeeId: a.id, reason: 'manual', input: '2' })).not.toBeNull();
    expect(o.enqueue({ employeeId: a.id, reason: 'manual', input: '3' })).toBeNull();
    const hit = events('limits.hit');
    expect(hit).toHaveLength(1);
    expect(hit[0]!.employeeId).toBe(a.id);
    await o.onIdle();
  });

  it('turnTimeoutMs aborts the turn and fails the activation', async () => {
    await setup({ turnTimeoutMs: 50 });
    const a = hire('Ada');
    t.mock.script(a.id, [{ delayMs: 5000 }]);
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    await t.ctx.orchestrator.onIdle();
    expect(activationRow(act.id).status).toBe('failed');
    expect(activationRow(act.id).error).toMatch(/timed out/);
    expect(sessionRow(a.id).status).toBe('failed');
  });

  it('turn events and activity come from adapter callbacks', async () => {
    await setup();
    const a = hire('Ada');
    t.mock.script(a.id, [{ tool: 'write_file', args: { path: 'a.txt' } }, { tool: 'read_file', args: {} }, { text: 'all done' }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' });
    await t.ctx.orchestrator.onIdle();
    const acts = events('activity.changed').map((e) => e.payload.activity);
    expect(acts).toEqual(['thinking', 'coding', 'reading', 'idle']);
    expect(events('turn.tool_call').map((e) => e.payload.name)).toEqual(['write_file', 'read_file']);
    // the null tool host has no tools: every call returns a tool error to the model
    expect(events('turn.tool_result').every((e) => e.payload.ok === false)).toBe(true);
    expect(events('turn.text').map((e) => e.payload.text).join('')).toBe('all done');
    expect(events('turn.ended')[0]!.payload.status).toBe('ok');
  });

  it('pause skips the employee but keeps the queue; resume runs it', async () => {
    await setup();
    const a = hire('Ada');
    const o = t.ctx.orchestrator;
    o.pauseEmployee(a.id);
    const act = o.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    await o.onIdle();
    expect(activationRow(act.id).status).toBe('queued');
    o.resumeEmployee(a.id);
    await o.onIdle();
    expect(activationRow(act.id).status).toBe('done');
  });

  it('startSession creates an idle session without a model call; restartSession clears history', async () => {
    await setup();
    const a = hire('Ada');
    const o = t.ctx.orchestrator;
    const s1 = o.startSession(a.id);
    expect(s1.status).toBe('idle');
    expect(o.startSession(a.id).id).toBe(s1.id);
    expect(events('turn.started')).toHaveLength(0);
    o.enqueue({ employeeId: a.id, reason: 'manual', input: 'remember me' });
    await o.onIdle();
    const s2 = await o.restartSession(a.id);
    expect(s2.id).not.toBe(s1.id);
    expect(t.ctx.db.raw.prepare('SELECT ended_at FROM sessions WHERE id = ?').get(s1.id)).not.toEqual({ ended_at: null });
    o.enqueue({ employeeId: a.id, reason: 'manual', input: 'fresh' });
    await o.onIdle();
    const h = JSON.parse((t.ctx.db.raw.prepare('SELECT messages FROM session_history WHERE session_id = ?').get(s2.id) as any).messages);
    expect(h.map((m: any) => m.content)).toEqual(['fresh', 'ok']);
  });

  it('hiring never creates an activation', async () => {
    await setup();
    const r = await t.inject('POST', '/api/employees', { name: 'Zed', role: 'Engineer', provider: 'mock' });
    expect(r.statusCode).toBe(201);
    await t.ctx.orchestrator.onIdle();
    expect(t.ctx.db.raw.prepare('SELECT COUNT(*) n FROM activations').get()).toEqual({ n: 0 });
    expect(t.ctx.db.raw.prepare('SELECT COUNT(*) n FROM sessions').get()).toEqual({ n: 0 });
  });

  it('an internal error outside the adapter fails the activation and session and emits a notice', async () => {
    const circular: any = { role: 'assistant', content: 'x' };
    circular.self = circular; // saveHistory's JSON.stringify throws on this
    const broken: RuntimeAdapter = {
      id: 'demo', label: 'Broken', capabilities: { resume: false, interrupt: true, usage: 'unavailable' },
      probe: async () => ({ available: true, detail: '' }),
      runTurn: async (): Promise<TurnResult> => ({ status: 'ok', finalText: 'x', history: [circular], usage: { kind: 'unavailable' } }),
    };
    t = await makeTestApp({ adapters: [broken] });
    const a = hire('Ada', 'demo');
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    await t.ctx.orchestrator.onIdle();
    expect(activationRow(act.id).status).toBe('failed');
    expect(activationRow(act.id).error).toMatch(/Internal error/);
    expect(sessionRow(a.id)).toMatchObject({ status: 'failed', activity: 'failed' });
    const notice = events('system.notice');
    expect(notice).toHaveLength(1);
    expect(notice[0]!.payload).toMatchObject({ level: 'error', activationId: act.id });
  });

  it('an adapter that throws records usage as unavailable', async () => {
    const throwing: RuntimeAdapter = {
      id: 'demo', label: 'Throws', capabilities: { resume: false, interrupt: true, usage: 'measured' },
      probe: async () => ({ available: true, detail: '' }),
      runTurn: async () => { throw new Error('boom'); },
    };
    t = await makeTestApp({ adapters: [throwing] });
    const a = hire('Ada', 'demo');
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    await t.ctx.orchestrator.onIdle();
    expect(activationRow(act.id)).toMatchObject({ status: 'failed', error: 'boom' });
    expect(t.ctx.db.raw.prepare('SELECT kind FROM usage').all()).toEqual([{ kind: 'unavailable' }]);
  });

  it('watchdog on a live run: lost heartbeat → session disconnected, activation interrupted', async () => {
    await setup({}, { heartbeatMs: 3_600_000 }); // no heartbeat writes after the first
    const a = hire('Ada');
    t.mock.script(a.id, [{ delayMs: 5000 }]);
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    t.ctx.db.raw.prepare('UPDATE sessions SET heartbeat_at = ?').run(new Date(Date.now() - 61_000).toISOString());
    expect(sweepStaleSessions(t.ctx, 60_000)).toBe(1);
    await t.ctx.orchestrator.onIdle();
    expect(activationRow(act.id).status).toBe('interrupted');
    expect(sessionRow(a.id)).toMatchObject({ status: 'disconnected', activity: 'offline' });
    expect(events('turn.ended')[0]!.payload.endReason).toBe('disconnected');
  });

  it('close() during a turn interrupts the activation and leaves nothing running', async () => {
    await setup();
    const a = hire('Ada');
    t.mock.script(a.id, [{ delayMs: 5000 }]);
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    const t0 = Date.now();
    await t.ctx.orchestrator.close();
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(activationRow(act.id).status).toBe('interrupted');
    expect(sessionRow(a.id)).toMatchObject({ status: 'disconnected', activity: 'offline' });
  });

  it('stop never rewrites a finished activation', async () => {
    await setup();
    const a = hire('Ada');
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' })!;
    await t.ctx.orchestrator.onIdle();
    await t.ctx.orchestrator.stopEmployee(a.id, 'late stop');
    expect(activationRow(act.id).status).toBe('done');
  });
});

describe('trimDanglingToolCalls', () => {
  const call = (id: string) => ({ id, name: 'read_file', args: {} });
  it('drops an assistant tool call without results, keeps answered ones', () => {
    const base = [{ role: 'user' as const, content: 'hi' }];
    const answered = [...base, { role: 'assistant' as const, content: '', toolCalls: [call('1')] },
      { role: 'tool' as const, content: 'ok', toolCallId: '1' }];
    expect(trimDanglingToolCalls(answered)).toEqual(answered);
    const dangling = [...answered, { role: 'assistant' as const, content: '', toolCalls: [call('2'), call('3')] },
      { role: 'tool' as const, content: 'ok', toolCallId: '2' }];
    expect(trimDanglingToolCalls(dangling)).toEqual(answered);
    expect(trimDanglingToolCalls(base)).toEqual(base);
  });
});

describe('ARCH-5: per-turn budget', () => {
  it('passes the employee or task budget to the adapter as budgetUsd (the smaller of the two); none when neither is set', async () => {
    await setup();
    const seen: (number | undefined)[] = [];
    const run = t.mock.runTurn.bind(t.mock);
    t.mock.runTurn = (req, sink, signal) => { seen.push(req.budgetUsd); return run(req, sink, signal); };
    const none = hire('Nia');
    const capped = createEmployee(t.ctx.db, { name: 'Cap', role: 'r', provider: 'mock', budgetUsd: 0.5 });
    const o = t.ctx.orchestrator;
    o.enqueue({ employeeId: none.id, reason: 'manual', input: 'a' });
    await o.onIdle();
    o.enqueue({ employeeId: capped.id, reason: 'manual', input: 'b' });
    await o.onIdle();
    // a task turn: the task's own budget when it is smaller, the employee's when the task has none
    const small = t.ctx.tasks.create({ title: 'Small', budgetUsd: 0.2, assigneeId: capped.id }, 'ceo');
    await o.onIdle();
    const big = t.ctx.tasks.create({ title: 'Big', budgetUsd: 3, assigneeId: none.id }, 'ceo');
    await o.onIdle();
    expect(small.id && big.id).toBeTruthy();
    expect(seen).toEqual([undefined, 0.5, 0.2, 3]);
  });
});
