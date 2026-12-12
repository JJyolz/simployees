import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MEETING_TYPES } from '@simployees/shared';
import { buildApp } from '../../src/api/app';
import { prepareCompany } from '../../src/boot';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { recoverOnBoot, reconcileOnBoot } from '../../src/orchestrator/reconcile';
import { createEmployee } from '../../src/org/repo';
import { MockAdapter } from '../../src/runtime/mock/mock';
import type { ChatMessage, RuntimeAdapter, TurnRequest, TurnResult, TurnSink } from '../../src/runtime/types';
import { updateSettings } from '../../src/settings';
import { makeTestApp, TEST_PORT } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

/**
 * Task 25 wave A: retries, restarts, stops and hung adapters never lose work, duplicate side effects, or keep a slot.
 */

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
const one = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).get(...(p as never[])) as any;
const hire = (ctx: AppContext, name: string, extra: Record<string, unknown> = {}) =>
  createEmployee(ctx.db, { name, role: `${name} role`, provider: 'mock', ...extra } as never);
const history = (ctx: AppContext, employeeId: string): ChatMessage[] =>
  JSON.parse(one(ctx, 'SELECT h.messages FROM session_history h JOIN sessions s ON s.id = h.session_id WHERE s.employee_id = ? ORDER BY s.rowid DESC LIMIT 1', employeeId).messages);

/** A company on its own data dir that can be closed (as on Ctrl+C) and reopened on the same folder. */
async function company(dataDir?: string) {
  const dir = dataDir ?? mkdtempSync(join(tmpdir(), 'simployees-recovery-'));
  if (!dataDir) dirs.push(dir);
  const mock = new MockAdapter();
  const ctx = await openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: dir, allowRemote: false }, { adapters: [mock], orchestrator: { backoffMs: [10] } });
  open.push(ctx);
  if (!dataDir) updateSettings(ctx.db, { defaultProvider: 'mock' });
  return { ctx, mock, dir };
}
async function restart(c: { ctx: AppContext; dir: string }) {
  await closeContext(c.ctx);
  open.splice(open.indexOf(c.ctx), 1);
  return company(c.dir);
}

/** Records every request the mock sees for one employee. */
function spy(mock: MockAdapter, employeeId: string): TurnRequest[] {
  const seen: TurnRequest[] = [];
  const run = mock.runTurn.bind(mock);
  mock.runTurn = (req, sink, signal) => {
    if (req.employeeId === employeeId) seen.push(structuredClone(req));
    return run(req, sink, signal);
  };
  return seen;
}

describe('ARCH-1 / R2: a retry after a transient error does not replay tools', () => {
  it('send_message is delivered exactly once; the retry continues from the partial history', async () => {
    t = await makeTestApp({ orchestrator: { backoffMs: [10] } });
    const a = hire(t.ctx, 'Ada', { autonomy: 'autonomous' });
    const b = hire(t.ctx, 'Bob', { autonomy: 'manual' });
    const seen = spy(t.mock, a.id);
    t.mock.script(a.id, [{ tool: 'send_message', args: { to: b.id, body: 'Deploy plan v1' } }, { error: { kind: 'transient', message: 'Ollama not reachable (timed out)' } }]);
    t.mock.script(a.id, [{ text: 'Told Bob.' }]);
    await t.inject('POST', '/api/messages', { recipientId: a.id, type: 'chat', body: 'Tell Bob the deploy plan' });
    await t.ctx.orchestrator.onIdle();

    expect(q(t.ctx, 'SELECT body FROM messages WHERE recipient_id = ?', b.id)).toEqual([{ body: 'Deploy plan v1' }]);
    expect(q(t.ctx, 'SELECT status, attempts FROM activations WHERE employee_id = ?', a.id)).toEqual([{ status: 'done', attempts: 2 }]);
    expect(seen).toHaveLength(2);
    // the retry sees the call that already ran, with its result, and is told not to repeat it
    const retry = seen[1]!;
    const call = retry.history.find((m) => m.toolCalls?.some((c) => c.name === 'send_message'));
    expect(call).toBeDefined();
    expect(retry.history.some((m) => m.role === 'tool' && m.toolCallId === call!.toolCalls![0]!.id)).toBe(true);
    expect(retry.input).toMatch(/already ran/i);
    // the inbox digest is in the kept history once, not repeated in the retry's input
    expect(retry.input).not.toContain('Tell Bob the deploy plan');
    expect(history(t.ctx, a.id).filter((m) => m.content.includes('Tell Bob the deploy plan'))).toHaveLength(1);
    expect(q(t.ctx, "SELECT delivery_status FROM messages WHERE recipient_id = ?", a.id)).toEqual([{ delivery_status: 'delivered' }]);
  });

  it('a transient error before any tool ran still retries from the same input', async () => {
    t = await makeTestApp({ orchestrator: { backoffMs: [10] } });
    const a = hire(t.ctx, 'Ada');
    const seen = spy(t.mock, a.id);
    t.mock.script(a.id, [{ error: { kind: 'transient', message: 'ollama 503' } }]);
    t.mock.script(a.id, [{ text: 'fine' }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'do the thing' });
    await t.ctx.orchestrator.onIdle();
    expect(seen.map((r) => r.input)).toEqual(['do the thing', 'do the thing']);
    expect(seen[1]!.history).toEqual([]);
    expect(history(t.ctx, a.id).map((m) => m.content)).toEqual(['do the thing', 'fine']);
  });
});

describe('I-1: an adapter that throws after a tool ran keeps the earlier history', () => {
  it('the prior conversation survives; the turn input is kept with the calls that ran', async () => {
    t = await makeTestApp({ orchestrator: { backoffMs: [10] } });
    const a = hire(t.ctx, 'Ada');
    const b = hire(t.ctx, 'Bob', { autonomy: 'manual' });
    t.mock.script(a.id, [{ text: 'hi' }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'first' });
    await t.ctx.orchestrator.onIdle();
    expect(history(t.ctx, a.id).map((m) => m.content)).toEqual(['first', 'hi']);
    const run = t.mock.runTurn.bind(t.mock);
    let thrown = false;
    t.mock.runTurn = async (req, sink, signal) => {
      if (req.employeeId !== a.id || thrown) return run(req, sink, signal);
      thrown = true;
      await sink.executeTool({ id: 'c1', name: 'send_message', args: { to: b.id, body: 'once' } });
      throw new Error('adapter exploded');
    };
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'second' });
    await t.ctx.orchestrator.onIdle();
    const kept = history(t.ctx, a.id).map((m) => m.content);
    expect(kept.slice(0, 3)).toEqual(['first', 'hi', 'second']);
    expect(q(t.ctx, 'SELECT body FROM messages WHERE recipient_id = ?', b.id)).toEqual([{ body: 'once' }]);
  });
});

describe('R6: the activity while retrying says what happened', () => {
  it('transient → provider_unreachable; rate_limited → rate_limited', async () => {
    t = await makeTestApp({ orchestrator: { backoffMs: [60_000] } });
    const a = hire(t.ctx, 'Ada');
    const b = hire(t.ctx, 'Bea');
    t.mock.script(a.id, [{ error: { kind: 'transient', message: 'Ollama not reachable' } }]);
    t.mock.script(b.id, [{ error: { kind: 'rate_limited', message: '429' } }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'x' });
    t.ctx.orchestrator.enqueue({ employeeId: b.id, reason: 'manual', input: 'y' });
    await waitFor(() => q(t!.ctx, "SELECT 1 FROM activations WHERE status = 'queued' AND not_before IS NOT NULL").length === 2);
    expect(one(t.ctx, 'SELECT activity FROM sessions WHERE employee_id = ?', a.id).activity).toBe('provider_unreachable');
    expect(one(t.ctx, 'SELECT activity FROM sessions WHERE employee_id = ?', b.id).activity).toBe('rate_limited');
    await t.ctx.orchestrator.stopAll('test over');
  });
});

describe('R8: a restarted turn does not keep the inbox text it gives back', () => {
  // Stop cancels the turn's messages (I2); Restart is the path that still puts them back
  it('the requeued messages are shown once in the next turn, not also in the kept history', async () => {
    t = await makeTestApp();
    const a = hire(t.ctx, 'Ada', { autonomy: 'autonomous' });
    t.mock.script(a.id, [{ text: 'Working.' }, { delayMs: 10_000 }]);
    await t.inject('POST', '/api/messages', { recipientId: a.id, type: 'chat', body: 'first message' });
    await waitFor(() => q(t!.ctx, "SELECT 1 FROM sessions WHERE status = 'running'").length === 1);
    await t.inject('POST', `/api/employees/${a.id}/restart`);
    expect(q(t.ctx, 'SELECT delivery_status FROM messages WHERE recipient_id = ?', a.id)).toEqual([{ delivery_status: 'queued' }]);
    const kept = JSON.parse(one(t.ctx, 'SELECT h.messages FROM session_history h JOIN sessions s ON s.id = h.session_id WHERE s.employee_id = ? ORDER BY s.rowid LIMIT 1', a.id).messages) as ChatMessage[];
    expect(kept.some((m) => m.content.includes('first message'))).toBe(false);

    const seen = spy(t.mock, a.id);
    await t.inject('POST', `/api/employees/${a.id}/activate`, {}); // Resume session
    await t.ctx.orchestrator.onIdle();
    expect(seen).toHaveLength(1);
    const shown = [...seen[0]!.history.map((m) => m.content), seen[0]!.input].join('\n');
    expect(shown.split('first message').length - 1).toBe(1);
  });
});

describe('ARCH-2: queued messages and assigned work get one activation after a restart or a resume', () => {
  it('after a clean stop and boot recovery, each employee with pending work runs once; manual and paused ones wait', async () => {
    const c1 = await company();
    updateSettings(c1.ctx.db, { maxConcurrentAgents: 1 });
    const x = hire(c1.ctx, 'Xen', { autonomy: 'autonomous' });
    const ada = hire(c1.ctx, 'Ada', { autonomy: 'autonomous' });
    const man = hire(c1.ctx, 'Manu', { autonomy: 'manual' });
    const pau = hire(c1.ctx, 'Paula', { autonomy: 'autonomous' });
    c1.mock.script(x.id, [{ delayMs: 60_000 }]);
    c1.ctx.orchestrator.enqueue({ employeeId: x.id, reason: 'manual', input: 'long job' });
    c1.ctx.messaging.send({ senderId: 'ceo', recipientId: ada.id, type: 'chat', body: 'Please review the release notes' });
    c1.ctx.tasks.create({ title: 'Write release notes', assigneeId: ada.id } as never, 'ceo');
    c1.ctx.messaging.send({ senderId: 'ceo', recipientId: man.id, type: 'chat', body: 'for manual' });
    c1.ctx.messaging.send({ senderId: 'ceo', recipientId: pau.id, type: 'chat', body: 'for paused' });
    c1.ctx.orchestrator.pauseEmployee(pau.id);

    const c2 = await restart(c1);
    const rec = recoverOnBoot(c2.ctx);
    expect(rec.interrupted).toBeGreaterThan(0);
    expect(rec.resumed).toBe(1); // Ada only: Xen had a manual instruction, Manu is manual, Paula is paused
    const adaActs = q(c2.ctx, "SELECT reason, ref_type FROM activations WHERE employee_id = ? AND status IN ('queued', 'running')", ada.id);
    expect(adaActs).toHaveLength(1);
    expect(adaActs[0]).toMatchObject({ ref_type: 'task' });
    await c2.ctx.orchestrator.onIdle();
    // one turn carried both the task and the inbox message
    expect(q(c2.ctx, "SELECT delivery_status FROM messages WHERE recipient_id = ?", ada.id)).toEqual([{ delivery_status: 'delivered' }]);
    expect(q(c2.ctx, "SELECT 1 FROM activations WHERE employee_id = ? AND status = 'done'", ada.id)).toHaveLength(1);
    expect(q(c2.ctx, "SELECT delivery_status FROM messages WHERE recipient_id = ?", man.id)).toEqual([{ delivery_status: 'queued' }]);
    expect(q(c2.ctx, "SELECT delivery_status FROM messages WHERE recipient_id = ?", pau.id)).toEqual([{ delivery_status: 'queued' }]);
    expect(q(c2.ctx, 'SELECT 1 FROM activations WHERE employee_id = ? AND created_at > ?', x.id, rec.at)).toHaveLength(0);

    // un-pausing gives Paula her one activation
    c2.ctx.orchestrator.resumeEmployee(pau.id);
    await c2.ctx.orchestrator.onIdle();
    expect(q(c2.ctx, "SELECT delivery_status FROM messages WHERE recipient_id = ?", pau.id)).toEqual([{ delivery_status: 'delivered' }]);
  });

  it('stop leaves pending work queued; "Resume session" gives it one activation', async () => {
    t = await makeTestApp();
    const a = hire(t.ctx, 'Ada', { autonomy: 'autonomous' });
    t.mock.script(a.id, [{ delayMs: 10_000 }]);
    t.ctx.tasks.create({ title: 'Ship it', assigneeId: a.id } as never, 'ceo');
    await waitFor(() => q(t!.ctx, "SELECT 1 FROM sessions WHERE status = 'running'").length === 1);
    await t.inject('POST', '/api/messages', { recipientId: a.id, type: 'chat', body: 'sent while busy' }); // queued behind the task turn
    await t.inject('POST', `/api/employees/${a.id}/stop`);
    await new Promise((r) => setTimeout(r, 50));
    expect(q(t.ctx, 'SELECT delivery_status FROM messages WHERE recipient_id = ?', a.id)).toEqual([{ delivery_status: 'queued' }]);
    expect(q(t.ctx, "SELECT 1 FROM activations WHERE status IN ('queued', 'running')")).toHaveLength(0);
    expect(q(t.ctx, 'SELECT status FROM tasks')).toEqual([{ status: 'assigned' }]);

    const before = q(t.ctx, 'SELECT id FROM activations').map((r) => r.id);
    const res = await t.inject('POST', `/api/employees/${a.id}/activate`, {});
    expect(res.statusCode).toBe(202);
    await t.ctx.orchestrator.onIdle();
    const fresh = q(t.ctx, 'SELECT id, ref_type, status FROM activations').filter((r) => !before.includes(r.id));
    expect(fresh.map((r) => [r.ref_type, r.status])).toEqual([['task', 'done']]);
    expect(q(t.ctx, 'SELECT delivery_status FROM messages WHERE recipient_id = ?', a.id)).toEqual([{ delivery_status: 'delivered' }]);
    // clicking it again with nothing pending starts nothing
    await t.inject('POST', `/api/employees/${a.id}/activate`, {});
    expect(q(t.ctx, "SELECT 1 FROM activations WHERE status IN ('queued', 'running')")).toHaveLength(0);
  });
});

describe('ARCH-3: a message behind a queued meeting turn is not stranded when the meeting pauses', () => {
  it('the message is delivered later', async () => {
    t = await makeTestApp({ settings: { maxConcurrentAgents: 1 } });
    const x = hire(t.ctx, 'Xen', { autonomy: 'autonomous' });
    const a = hire(t.ctx, 'Ada', { autonomy: 'autonomous' });
    const b = hire(t.ctx, 'Bea', { autonomy: 'autonomous' });
    t.mock.script(x.id, [{ delayMs: 300 }]);
    t.ctx.orchestrator.enqueue({ employeeId: x.id, reason: 'manual', input: 'busy' });
    const m = t.ctx.meetings.create({ title: 'Plan', type: MEETING_TYPES[0], objective: 'x', participantIds: [a.id, b.id], rounds: 1 } as never);
    t.ctx.meetings.engine.start(m.id); // Ada's meeting turn is queued behind Xen
    t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'Unrelated urgent question' });
    t.ctx.meetings.engine.pause(m.id);
    await t.ctx.orchestrator.onIdle();
    expect(q(t.ctx, "SELECT delivery_status FROM messages WHERE recipient_id = ? AND sender_id = 'ceo'", a.id)).toEqual([{ delivery_status: 'delivered' }]);
  });
});

describe('ARCH-4: a meeting paused mid-turn, then a restart, can resume and end', () => {
  it('reconcile clears the stale current activation; Resume schedules the next turn and End finishes', async () => {
    const c1 = await company();
    const a = hire(c1.ctx, 'Ada');
    const b = hire(c1.ctx, 'Bea');
    c1.mock.script(a.id, [{ delayMs: 60_000 }]);
    const m = c1.ctx.meetings.create({ title: 'Plan', type: MEETING_TYPES[0], objective: 'x', participantIds: [a.id, b.id], rounds: 1 } as never);
    c1.ctx.meetings.engine.start(m.id);
    await waitFor(() => q(c1.ctx, "SELECT 1 FROM activations WHERE status = 'running'").length === 1);
    c1.ctx.meetings.engine.pause(m.id); // Ada's turn is allowed to finish
    const c2 = await restart(c1);
    recoverOnBoot(c2.ctx);
    expect(one(c2.ctx, 'SELECT status, current_activation_id FROM meetings')).toEqual({ status: 'paused', current_activation_id: null });

    c2.ctx.meetings.engine.resume(m.id);
    await waitFor(() => q(c2.ctx, "SELECT 1 FROM activations WHERE ref_type = 'meeting' AND status IN ('queued', 'running', 'done')").length >= 1);
    c2.ctx.meetings.engine.end(m.id);
    await c2.ctx.orchestrator.onIdle();
    await waitFor(() => one(c2.ctx, 'SELECT status FROM meetings').status === 'ended');
  });
});

describe('ARCH-6: the heartbeat runs while the worktree is prepared', () => {
  it('a slow prepare is not reported as a lost heartbeat', async () => {
    t = await makeTestApp({ orchestrator: { heartbeatMs: 10, watchdogIntervalMs: 20, staleAfterMs: 150 } });
    t.ctx.orchestrator.startWatchdog();
    const a = hire(t.ctx, 'Ada');
    (t.ctx.git as any).prepareForActivation = () => new Promise((r) => setTimeout(r, 600)); // a slow `git worktree add`
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'work' })!;
    await t.ctx.orchestrator.onIdle();
    expect(one(t.ctx, 'SELECT status FROM activations WHERE id = ?', act.id).status).toBe('done');
  });
});

describe('ARCH-7: undecided merge requests survive a restart', () => {
  it('only approvals a turn was waiting on expire at boot', async () => {
    t = await makeTestApp();
    const a = hire(t.ctx, 'Ada');
    const ins = t.ctx.db.raw.prepare("INSERT INTO approvals (id, employee_id, kind, summary, detail, status, created_at) VALUES (?, ?, ?, 's', '{}', 'pending', ?)");
    ins.run('apr_tool', a.id, 'tool', new Date().toISOString());
    ins.run('apr_merge', a.id, 'merge', new Date().toISOString());
    expect(reconcileOnBoot(t.ctx).expired).toBe(1);
    expect(q(t.ctx, 'SELECT id, status FROM approvals ORDER BY id')).toEqual([
      { id: 'apr_merge', status: 'pending' }, { id: 'apr_tool', status: 'expired' },
    ]);
  });
});

describe('ARCH-12: demo mode runs boot recovery too', () => {
  it('a demo activation left running by a crash is interrupted at boot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'simployees-recovery-demo-'));
    dirs.push(dir);
    const ctx = await openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: dir, allowRemote: false }, { mode: 'demo' });
    open.push(ctx);
    const emp = q(ctx, 'SELECT id FROM employees LIMIT 1')[0].id as string;
    ctx.db.raw.prepare("INSERT INTO activations (id, employee_id, reason, input, status, created_at) VALUES ('act_crash', ?, 'manual', 'x', 'running', ?)").run(emp, new Date().toISOString());
    const seededAsks = q(ctx, "SELECT id FROM approvals WHERE status = 'pending'").length;
    expect(seededAsks).toBeGreaterThan(0);
    const lines: string[] = [];
    await prepareCompany(ctx, { dataDir: dir, log: (l) => lines.push(l) }); // what main runs after a company opens
    ctx.orchestrator.close();
    expect(one(ctx, "SELECT status FROM activations WHERE id = 'act_crash'").status).toBe('interrupted');
    expect(lines.join('\n')).toMatch(/1 activations interrupted/);
    // the seeded (simulated) approvals are demo props no turn waits on: they stay pending
    expect(q(ctx, "SELECT id FROM approvals WHERE status = 'pending'")).toHaveLength(seededAsks);
  });
});

/** An adapter that never settles unless the test lets it, and ignores the abort signal. */
class HangingAdapter implements RuntimeAdapter {
  id = 'claude-sdk' as const;
  label = 'Hanging (test)';
  capabilities = { resume: true, interrupt: true, usage: 'estimated' as const };
  release: ((late: (sink: TurnSink) => Promise<TurnResult>) => void) | undefined;
  async probe() { return { available: true, detail: '' }; }
  runTurn(req: TurnRequest, sink: TurnSink): Promise<TurnResult> {
    return new Promise((resolve) => { this.release = (late) => void late(sink).then(resolve); });
  }
}

describe('R3: an adapter that ignores abort does not keep its slot', () => {
  async function hung(settings: Record<string, unknown> = {}) {
    const hanging = new HangingAdapter();
    t = await makeTestApp({ adapters: [hanging], settings: { maxConcurrentAgents: 1, ...settings }, orchestrator: { abortGraceMs: 100 } });
    const h = hire(t.ctx, 'Hanger', { provider: 'claude-sdk', autonomy: 'autonomous' });
    const w = hire(t.ctx, 'Waiter');
    const r = hire(t.ctx, 'Recv', { autonomy: 'manual' });
    return { hanging, h, w, r };
  }

  it('turn timeout: after the grace period the activation fails, the slot is freed and the late result is ignored', async () => {
    const { hanging, h, w, r } = await hung({ turnTimeoutMs: 100 });
    await t!.inject('POST', '/api/messages', { recipientId: h.id, type: 'chat', body: 'hello' });
    await waitFor(() => !!hanging.release);
    t!.ctx.orchestrator.enqueue({ employeeId: w.id, reason: 'manual', input: 'next' });
    await t!.ctx.orchestrator.onIdle();
    const act = one(t!.ctx, 'SELECT status, error FROM activations WHERE employee_id = ?', h.id);
    expect(act.status).toBe('failed');
    expect(act.error).toMatch(/did not stop/i);
    expect(one(t!.ctx, 'SELECT status FROM activations WHERE employee_id = ?', w.id).status).toBe('done');
    expect(one(t!.ctx, 'SELECT delivery_status FROM messages WHERE recipient_id = ?', h.id).delivery_status).toBe('queued');
    const before = history(t!.ctx, h.id);

    // the orphaned promise wakes up, tries a tool and returns a result: none of it lands
    let outcome: { ok: boolean } | undefined;
    hanging.release!(async (sink) => {
      outcome = await sink.executeTool({ id: 'late_1', name: 'send_message', args: { to: r.id, body: 'late' } });
      return { status: 'ok', finalText: 'late', history: [{ role: 'user', content: 'late' }], usage: { kind: 'estimated' } };
    });
    await waitFor(() => outcome !== undefined);
    await new Promise((res) => setTimeout(res, 50));
    expect(outcome!.ok).toBe(false);
    expect(q(t!.ctx, 'SELECT 1 FROM messages WHERE recipient_id = ?', r.id)).toHaveLength(0);
    expect(history(t!.ctx, h.id)).toEqual(before);
    expect(one(t!.ctx, 'SELECT status FROM activations WHERE employee_id = ?', h.id).status).toBe('failed');
  });

  it('stop and stop-all free the slot within the grace period', async () => {
    const { hanging, h, w } = await hung();
    t!.ctx.orchestrator.enqueue({ employeeId: h.id, reason: 'manual', input: 'go' });
    await waitFor(() => !!hanging.release);
    const r1 = await t!.inject('POST', `/api/employees/${h.id}/stop`);
    expect(r1.statusCode).toBe(200);
    t!.ctx.orchestrator.enqueue({ employeeId: w.id, reason: 'manual', input: 'next' });
    await t!.ctx.orchestrator.onIdle();
    expect(one(t!.ctx, 'SELECT status FROM activations WHERE employee_id = ?', w.id).status).toBe('done');

    hanging.release = undefined;
    t!.ctx.orchestrator.startSession(h.id); // as the manual-activation route does: a stopped employee waits for the CEO
    t!.ctx.orchestrator.enqueue({ employeeId: h.id, reason: 'manual', input: 'again' });
    await waitFor(() => !!hanging.release);
    const r2 = await t!.inject('POST', '/api/stop-all');
    expect(r2.json()).toEqual({ stopped: 1 });
    const later = t!.ctx.orchestrator.enqueue({ employeeId: w.id, reason: 'manual', input: 'after stop-all' })!;
    await t!.ctx.orchestrator.onIdle();
    expect(one(t!.ctx, 'SELECT status FROM activations WHERE id = ?', later.id).status).toBe('done');
    expect(q(t!.ctx, "SELECT status FROM activations WHERE employee_id = ? ORDER BY rowid", h.id).map((x) => x.status)).toEqual(['cancelled', 'cancelled']);
  });

  it('the watchdog frees the slot of a hung turn', async () => {
    const { hanging, h, w } = await hung();
    t!.ctx.orchestrator.enqueue({ employeeId: h.id, reason: 'manual', input: 'go' });
    await waitFor(() => !!hanging.release);
    t!.ctx.db.raw.prepare("UPDATE sessions SET heartbeat_at = '2000-01-01T00:00:00.000Z' WHERE employee_id = ?").run(h.id);
    const { sweepStaleSessions } = await import('../../src/orchestrator/watchdog');
    expect(sweepStaleSessions(t!.ctx, 1000)).toBe(1);
    t!.ctx.orchestrator.enqueue({ employeeId: w.id, reason: 'manual', input: 'next' });
    await t!.ctx.orchestrator.onIdle();
    expect(one(t!.ctx, 'SELECT status FROM activations WHERE employee_id = ?', h.id).status).toBe('interrupted');
    expect(one(t!.ctx, 'SELECT status FROM activations WHERE employee_id = ?', w.id).status).toBe('done');
  });
});

describe('I1 / B1: work the CEO stopped is not started again by a restart', () => {
  const active = (ctx: AppContext, id: string) => q(ctx, "SELECT 1 FROM activations WHERE employee_id = ? AND status IN ('queued', 'running')", id);
  const sessionStatus = (ctx: AppContext, id: string) => one(ctx, 'SELECT status FROM sessions WHERE employee_id = ? AND ended_at IS NULL', id).status;

  it('Stop, then restart: nothing runs and the employee stays stopped', async () => {
    const c1 = await company();
    const a = hire(c1.ctx, 'Maya', { autonomy: 'autonomous' });
    c1.mock.script(a.id, [{ delayMs: 60_000 }]);
    c1.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'LONG JOB' });
    await waitFor(() => active(c1.ctx, a.id).length === 1 && sessionStatus(c1.ctx, a.id) === 'running');
    await c1.ctx.orchestrator.stopEmployee(a.id, 'stopped by the CEO');

    const c2 = await restart(c1);
    const rec = recoverOnBoot(c2.ctx);
    expect(rec.resumed).toBe(0);
    expect(active(c2.ctx, a.id)).toHaveLength(0);
    expect(sessionStatus(c2.ctx, a.id)).toBe('stopped');
    expect(q(c2.ctx, 'SELECT delivery_status FROM messages WHERE recipient_id = ?', a.id)).toEqual([{ delivery_status: 'cancelled' }]);
  });

  it('Stop all, then restart: nothing runs and everyone stays stopped', async () => {
    const c1 = await company();
    const a = hire(c1.ctx, 'Maya', { autonomy: 'autonomous' });
    const b = hire(c1.ctx, 'Omar', { autonomy: 'autonomous' });
    c1.mock.script(a.id, [{ delayMs: 60_000 }]);
    c1.mock.script(b.id, [{ delayMs: 60_000 }]);
    c1.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'LONG JOB A' });
    c1.ctx.messaging.send({ senderId: 'ceo', recipientId: b.id, type: 'chat', body: 'LONG JOB B' });
    await waitFor(() => q(c1.ctx, "SELECT 1 FROM sessions WHERE status = 'running'").length === 2);
    await c1.ctx.orchestrator.stopAll('stop-all by the CEO');

    const c2 = await restart(c1);
    const rec = recoverOnBoot(c2.ctx);
    expect(rec.resumed).toBe(0);
    for (const e of [a, b]) {
      expect(active(c2.ctx, e.id)).toHaveLength(0);
      expect(sessionStatus(c2.ctx, e.id)).toBe('stopped');
    }
  });

  it('an assigned task of a stopped employee is not nudged at boot; Resume session runs it once', async () => {
    const c1 = await company();
    const a = hire(c1.ctx, 'Maya', { autonomy: 'autonomous' });
    c1.mock.script(a.id, [{ delayMs: 60_000 }]);
    c1.ctx.tasks.create({ title: 'Print 1 to 4000', assigneeId: a.id } as never, 'ceo');
    await waitFor(() => sessionStatus(c1.ctx, a.id) === 'running');
    await c1.ctx.orchestrator.stopEmployee(a.id, 'stopped by the CEO');

    const c2 = await restart(c1);
    const rec = recoverOnBoot(c2.ctx);
    expect(rec.resumed).toBe(0);
    expect(q(c2.ctx, 'SELECT 1 FROM activations WHERE created_at > ?', rec.at)).toHaveLength(0);
    expect(q(c2.ctx, 'SELECT status FROM tasks')).toEqual([{ status: 'assigned' }]);
    expect(sessionStatus(c2.ctx, a.id)).toBe('stopped');

    // Resume session (what the route does)
    c2.ctx.orchestrator.startSession(a.id);
    c2.ctx.orchestrator.resumePendingWork(a.id);
    await c2.ctx.orchestrator.onIdle();
    expect(q(c2.ctx, "SELECT ref_type, status FROM activations WHERE created_at > ?", rec.at)).toEqual([{ ref_type: 'task', status: 'done' }]);
  });
});

describe('I2 / B1b: a stopped employee stays stopped until the CEO acts', () => {
  async function stopped() {
    t = await makeTestApp();
    const a = hire(t.ctx, 'Maya', { autonomy: 'autonomous' });
    const b = hire(t.ctx, 'Omar', { autonomy: 'autonomous' });
    t.mock.script(a.id, [{ text: 'Counting.' }, { delayMs: 60_000 }]);
    await t.inject('POST', '/api/messages', { recipientId: a.id, type: 'chat', body: 'LONG JOB: print 1 to 4000' });
    await waitFor(() => q(t!.ctx, "SELECT 1 FROM sessions WHERE employee_id = ? AND status = 'running'", a.id).length === 1);
    await t.inject('POST', `/api/employees/${a.id}/stop`);
    return { a, b, seen: spy(t.mock, a.id) };
  }
  const acts = (id: string) => q(t!.ctx, "SELECT ref_type FROM activations WHERE employee_id = ? AND status IN ('queued', 'running')", id);

  it('the stopped turn\'s messages are cancelled, not put back', async () => {
    const { a } = await stopped();
    expect(q(t!.ctx, 'SELECT delivery_status FROM messages WHERE recipient_id = ?', a.id)).toEqual([{ delivery_status: 'cancelled' }]);
    expect(history(t!.ctx, a.id).some((m) => m.content.includes('LONG JOB'))).toBe(false);
  });

  it('a colleague message after Stop is stored and queued but starts no turn; Resume delivers it without the stopped job', async () => {
    const { a, b, seen } = await stopped();
    t!.ctx.messaging.send({ senderId: b.id, recipientId: a.id, type: 'chat', body: 'colleague ping' });
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toHaveLength(0);
    expect(q(t!.ctx, "SELECT 1 FROM activations WHERE employee_id = ? AND status = 'running'", a.id)).toHaveLength(0);
    expect(one(t!.ctx, "SELECT delivery_status FROM messages WHERE body = 'colleague ping'").delivery_status).toBe('queued');
    expect(one(t!.ctx, 'SELECT status FROM sessions WHERE employee_id = ? AND ended_at IS NULL', a.id).status).toBe('stopped');
    await t!.ctx.orchestrator.onIdle(); // held work does not keep the company "busy"

    await t!.inject('POST', `/api/employees/${a.id}/activate`, {}); // Resume session
    await t!.ctx.orchestrator.onIdle();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.input).toContain('colleague ping');
    expect(seen[0]!.input).not.toContain('LONG JOB');
    expect(acts(a.id)).toHaveLength(0);
  });

  it('a meeting or workflow turn queued for a stopped employee waits until Resume', async () => {
    const { a, seen } = await stopped();
    const act = t!.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'workflow_step', input: 'workflow step' })!;
    await t!.ctx.orchestrator.onIdle();
    expect(seen).toHaveLength(0);
    expect(one(t!.ctx, 'SELECT status FROM activations WHERE id = ?', act.id).status).toBe('queued');
    await t!.inject('POST', `/api/employees/${a.id}/activate`, {});
    await t!.ctx.orchestrator.onIdle();
    expect(one(t!.ctx, 'SELECT status FROM activations WHERE id = ?', act.id).status).toBe('done');
    expect(seen.map((r) => r.input).join('\n')).not.toContain('LONG JOB');
  });

  it('a CEO message wakes a stopped employee; the stopped job does not ride along', async () => {
    const { a, seen } = await stopped();
    await t!.inject('POST', '/api/messages', { recipientId: a.id, type: 'chat', body: 'do something short instead' });
    await t!.ctx.orchestrator.onIdle();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.input).toContain('do something short instead');
    expect(seen[0]!.input).not.toContain('LONG JOB');
    expect(one(t!.ctx, 'SELECT status FROM sessions WHERE employee_id = ? AND ended_at IS NULL', a.id).status).toBe('idle');
  });

  it('a CEO task assignment wakes a stopped employee (create with an assignee, and the assign route)', async () => {
    const { a, seen } = await stopped();
    expect((await t!.inject('POST', '/api/tasks', { title: 'Short task', assigneeId: a.id })).statusCode).toBe(201);
    await t!.ctx.orchestrator.onIdle();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.input).toContain('Short task');
    expect(seen[0]!.input).not.toContain('LONG JOB');

    await t!.inject('POST', `/api/employees/${a.id}/stop`);
    const task = (await t!.inject('POST', '/api/tasks', { title: 'Second task' })).json() as { id: string };
    expect((await t!.inject('POST', `/api/tasks/${task.id}/assign`, { employeeId: a.id })).statusCode).toBe(200);
    await t!.ctx.orchestrator.onIdle();
    expect(seen).toHaveLength(2);
    expect(seen[1]!.input).toContain('Second task');
  });

  it('N1: an internal task created as the CEO (a workflow step) does not wake a stopped employee', async () => {
    const { a, seen } = await stopped();
    t!.ctx.tasks.create({ title: 'Engine task', assigneeId: a.id } as never, 'ceo');
    await t!.ctx.orchestrator.onIdle();
    expect(seen).toHaveLength(0);
    expect(one(t!.ctx, 'SELECT status FROM sessions WHERE employee_id = ? AND ended_at IS NULL', a.id).status).toBe('stopped');
  });
});

describe('boot recovery wiring', () => {
  it('Resume session through the API after a restart delivers queued work', async () => {
    const c1 = await company();
    const a = hire(c1.ctx, 'Ada', { autonomy: 'manual' });
    c1.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'queued for a manual employee' });
    const c2 = await restart(c1);
    recoverOnBoot(c2.ctx);
    c2.ctx.db.raw.prepare("UPDATE employees SET autonomy = 'assisted' WHERE id = ?").run(a.id);
    const app = await buildApp(c2.ctx);
    await app.ready();
    const res = await app.inject({ method: 'POST', url: `/api/employees/${a.id}/activate`, payload: {}, headers: { host: `127.0.0.1:${TEST_PORT}`, 'x-simployees-token': c2.ctx.token } });
    expect(res.statusCode).toBe(202);
    await c2.ctx.orchestrator.onIdle();
    await app.close();
    expect(q(c2.ctx, 'SELECT delivery_status FROM messages WHERE recipient_id = ?', a.id)).toEqual([{ delivery_status: 'delivered' }]);
  });
});
