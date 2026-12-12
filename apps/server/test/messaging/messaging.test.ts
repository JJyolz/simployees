import { afterEach, describe, expect, it } from 'vitest';
import type { Autonomy } from '@simployees/shared';
import { LimitError } from '../../src/api/errors';
import { createEmployee } from '../../src/org/repo';
import { makeTestApp } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const hire = (name: string, autonomy: Autonomy = 'autonomous') =>
  createEmployee(t.ctx.db, { name, role: `${name} role`, provider: 'mock', autonomy });
const events = (type: string) => t.ctx.bus.since(0, 100000).filter((e) => e.type === type);
const activations = (employeeId?: string) =>
  t.ctx.db.raw.prepare('SELECT * FROM activations WHERE (? IS NULL OR employee_id = ?) ORDER BY rowid')
    .all(employeeId ?? null, employeeId ?? null) as any[];
const msgRow = (id: string) => t.ctx.db.raw.prepare('SELECT * FROM messages WHERE id = ?').get(id) as any;
const lastUserInput = (employeeId: string) => {
  const r = t.ctx.db.raw.prepare(
    `SELECT h.messages FROM session_history h JOIN sessions s ON s.id = h.session_id WHERE s.employee_id = ?`,
  ).get(employeeId) as any;
  const users = JSON.parse(r.messages).filter((m: any) => m.role === 'user');
  return users.map((m: any) => m.content as string);
};

describe('messaging', () => {
  it('send to an idle autonomous employee enqueues one activation and delivers at turn start', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    const m = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'request', body: 'Please draft the plan' });
    expect(m.hop).toBe(0);
    expect(activations(a.id)).toHaveLength(1);
    expect(activations(a.id)[0]).toMatchObject({ reason: 'message', ref_type: 'message', ref_id: m.id, dedupe_key: `msg:${m.id}` });
    await t.ctx.orchestrator.onIdle();
    expect(msgRow(m.id).delivery_status).toBe('delivered');
    expect(msgRow(m.id).delivered_at).toBeTruthy();
    const input = lastUserInput(a.id)[0];
    expect(input).toContain('Please draft the plan');
    expect(input).toContain(m.id);
    expect(input).toContain(m.threadId);
    expect(input).toContain('CEO');
    expect(events('message.created')).toHaveLength(1);
    expect(events('message.delivered')).toHaveLength(1);
  });

  it('same idempotencyKey twice returns the same message and one activation', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    const m1 = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'hi', idempotencyKey: 'k1' });
    const m2 = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'hi', idempotencyKey: 'k1' });
    expect(m2.id).toBe(m1.id);
    expect(activations(a.id)).toHaveLength(1);
    expect(t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 1 });
    await t.ctx.orchestrator.onIdle();
  });

  it('manual recipient: message stays queued, no activation; next activation of any kind delivers it', async () => {
    t = await makeTestApp();
    const a = hire('Ada', 'manual');
    const m = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'when you have time' });
    expect(activations(a.id)).toHaveLength(0);
    expect(msgRow(m.id).delivery_status).toBe('queued');
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'do your work' });
    await t.ctx.orchestrator.onIdle();
    expect(msgRow(m.id).delivery_status).toBe('delivered');
    expect(lastUserInput(a.id)[0]).toContain('when you have time');
  });

  it('paused recipient queues without activation; archived recipient is rejected', async () => {
    t = await makeTestApp();
    const p = hire('Pat');
    t.ctx.orchestrator.pauseEmployee(p.id);
    const m = t.ctx.messaging.send({ senderId: 'ceo', recipientId: p.id, type: 'chat', body: 'x' });
    expect(msgRow(m.id).delivery_status).toBe('queued');
    expect(activations(p.id)).toHaveLength(0);
    const z = hire('Zed');
    t.ctx.db.raw.prepare("UPDATE employees SET status = 'archived' WHERE id = ?").run(z.id);
    expect(() => t.ctx.messaging.send({ senderId: 'ceo', recipientId: z.id, type: 'chat', body: 'x' }))
      .toThrow(expect.objectContaining({ code: 'validation' }));
    expect(t.ctx.db.raw.prepare('SELECT delivery_status FROM messages WHERE recipient_id = ?').get(z.id))
      .toEqual({ delivery_status: 'rejected' });
  });

  it('enqueue returning null (hourly limit) leaves the message queued for a later activation', async () => {
    t = await makeTestApp({ settings: { maxActivationsPerEmployeePerHour: 1 } });
    const a = hire('Ada');
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'first' });
    await t.ctx.orchestrator.onIdle();
    const m = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'later please' });
    expect(activations(a.id)).toHaveLength(1);
    expect(msgRow(m.id).delivery_status).toBe('queued');
  });

  it('a retried attempt still carries the messages delivered on the first attempt', async () => {
    t = await makeTestApp({ orchestrator: { backoffMs: [5] } });
    const a = hire('Ada');
    t.mock.script(a.id, [{ error: { kind: 'transient', message: 'blip' } }]);
    t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'request', body: 'Survive the retry' });
    await t.ctx.orchestrator.onIdle();
    expect(activations(a.id)).toHaveLength(1);
    expect(activations(a.id)[0]).toMatchObject({ status: 'done', attempts: 2 });
    expect(lastUserInput(a.id)[0]).toContain('Survive the retry');
  });

  it('messages taken by an activation that finally fails go back to queued and the next activation delivers them', async () => {
    t = await makeTestApp({ orchestrator: { backoffMs: [5] } });
    const a = hire('Ada');
    const err = { error: { kind: 'transient' as const, message: 'blip' } };
    t.mock.script(a.id, [err]);
    t.mock.script(a.id, [err]);
    t.mock.script(a.id, [err]);
    const m = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'request', body: 'Do not lose me' });
    await t.ctx.orchestrator.onIdle();
    expect(activations(a.id)[0]).toMatchObject({ status: 'failed', attempts: 3 });
    expect(msgRow(m.id)).toMatchObject({ delivery_status: 'queued', delivered_at: null, delivered_activation_id: null });
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'try again' });
    await t.ctx.orchestrator.onIdle();
    expect(msgRow(m.id).delivery_status).toBe('delivered');
    expect(lastUserInput(a.id).at(-1)).toContain('Do not lose me');
  });

  it('messages held by an activation waiting out a retry backoff are cancelled by Stop and go back to queued on boot reconcile', async () => {
    t = await makeTestApp({ orchestrator: { backoffMs: [60_000] } });
    const a = hire('Ada');
    const b = hire('Bob');
    const err = { error: { kind: 'transient' as const, message: 'blip' } };
    t.mock.script(a.id, [err]);
    t.mock.script(b.id, [err]);
    const ma = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'request', body: 'for ada' });
    const mb = t.ctx.messaging.send({ senderId: 'ceo', recipientId: b.id, type: 'request', body: 'for bob' });
    await waitFor(() => activations(a.id)[0]?.status === 'queued' && activations(a.id)[0]?.attempts === 1
      && activations(b.id)[0]?.status === 'queued' && activations(b.id)[0]?.attempts === 1);
    expect(activations(a.id)[0]).toMatchObject({ status: 'queued', attempts: 1 });
    expect(msgRow(ma.id).delivery_status).toBe('delivered');
    expect(msgRow(mb.id).delivery_status).toBe('delivered');
    await t.ctx.orchestrator.stopEmployee(a.id, 'stop');
    expect(activations(a.id)[0].status).toBe('cancelled');
    expect(msgRow(ma.id).delivery_status).toBe('cancelled'); // I2: the stopped job does not come back
    const { reconcileOnBoot } = await import('../../src/orchestrator/reconcile');
    reconcileOnBoot(t.ctx);
    expect(activations(b.id)[0].status).toBe('interrupted');
    expect(msgRow(mb.id)).toMatchObject({ delivery_status: 'queued', delivered_activation_id: null });
  });

  it('messages taken by a turn the CEO stops are cancelled, not put back', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    t.mock.script(a.id, [{ delayMs: 2000 }]);
    const m = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'request', body: 'long job' });
    expect(msgRow(m.id).delivery_status).toBe('delivered');
    await t.ctx.orchestrator.stopEmployee(a.id, 'stop');
    expect(msgRow(m.id).delivery_status).toBe('cancelled');
  });

  it('resume and leaving manual autonomy activate an employee with queued messages', async () => {
    t = await makeTestApp();
    const p = hire('Pat');
    t.ctx.orchestrator.pauseEmployee(p.id);
    const m1 = t.ctx.messaging.send({ senderId: 'ceo', recipientId: p.id, type: 'chat', body: 'while paused' });
    expect(activations(p.id)).toHaveLength(0);
    t.ctx.orchestrator.resumeEmployee(p.id);
    expect(activations(p.id)).toHaveLength(1);
    await t.ctx.orchestrator.onIdle();
    expect(msgRow(m1.id).delivery_status).toBe('delivered');

    const q = hire('Quinn', 'manual');
    const m2 = t.ctx.messaging.send({ senderId: 'ceo', recipientId: q.id, type: 'chat', body: 'while manual' });
    expect(activations(q.id)).toHaveLength(0);
    const res = await t.inject('PATCH', `/api/employees/${q.id}`, { autonomy: 'autonomous', confirmEscalation: true });
    expect(res.statusCode).toBe(200);
    expect(activations(q.id)).toHaveLength(1);
    await t.ctx.orchestrator.onIdle();
    expect(msgRow(m2.id).delivery_status).toBe('delivered');
    // nothing queued: resume does not create an empty activation
    t.ctx.orchestrator.pauseEmployee(q.id);
    t.ctx.orchestrator.resumeEmployee(q.id);
    expect(activations(q.id)).toHaveLength(1);
  });

  it('broadcast idempotency does not match unrelated sends that share a key prefix', async () => {
    t = await makeTestApp();
    const a = hire('Ada', 'manual');
    const b = hire('Bob', 'manual');
    const general = t.ctx.messaging.listChannels().find((c) => c.name === '#general')!;
    t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'direct', idempotencyKey: `k:${a.id}` });
    const out = t.ctx.messaging.broadcast({ senderId: 'ceo', channelId: general.id, body: 'all hands', idempotencyKey: 'k' });
    expect(out.map((m) => m.body)).toEqual(['all hands', 'all hands']);
    const again = t.ctx.messaging.broadcast({ senderId: 'ceo', channelId: general.id, body: 'all hands', idempotencyKey: 'k' });
    expect(again.map((m) => m.id).sort()).toEqual(out.map((m) => m.id).sort());
    expect(out.map((m) => m.recipientId).sort()).toEqual([a.id, b.id].sort());
  });

  it('hop limit stops ping-pong', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    const b = hire('Bob');
    t.mock.script('*', [{ text: 'reply' }]);
    const errors: unknown[] = [];
    // test-only driver standing in for the send/reply tools (Task 10): when an agent's turn ends it answers
    // the newest message it received; a CEO request is passed on to the other agent in the same thread.
    const stopDriver = t.ctx.bus.subscribe((e) => {
      if (e.type !== 'turn.ended' || !e.employeeId) return;
      t.mock.script('*', [{ text: 'reply' }]);
      const me = e.employeeId;
      const last = t.ctx.db.raw.prepare(
        "SELECT id, sender_id FROM messages WHERE recipient_id = ? AND delivery_status = 'delivered' ORDER BY created_at DESC, rowid DESC LIMIT 1",
      ).get(me) as { id: string; sender_id: string } | undefined;
      if (!last) return;
      try {
        if (last.sender_id === 'ceo') {
          const other = me === a.id ? b.id : a.id;
          t.ctx.messaging.send({ senderId: me, recipientId: other, parentMessageId: last.id, type: 'request', body: `over to you from ${me}` });
        } else {
          t.ctx.messaging.reply(last.id, { senderId: me, body: `reply from ${me}` });
        }
      } catch (err) {
        errors.push(err);
      }
    });
    // in #general, so Bob is a member of the thread Ada passes the request on in
    const general = t.ctx.messaging.listChannels().find((c) => c.kind === 'company')!;
    const root = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, channelId: general.id, type: 'request', body: 'Discuss with Bob' });
    await t.ctx.orchestrator.onIdle();
    const rows = t.ctx.db.raw.prepare('SELECT hop, sender_id FROM messages WHERE thread_id = ? AND sender_id != ? ORDER BY rowid')
      .all(root.threadId, 'system') as any[];
    expect(rows.map((r) => r.hop)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(LimitError);
    expect(events('limits.hit').map((e) => e.payload)).toEqual([expect.objectContaining({ threadId: root.threadId, kind: 'hops' })]);
    const notices = t.ctx.db.raw.prepare("SELECT * FROM messages WHERE sender_id = 'system' AND recipient_id = 'ceo'").all() as any[];
    expect(notices).toHaveLength(1);
    expect(notices[0].type).toBe('system');
    expect(t.ctx.messaging.inbox('ceo').map((m) => m.id)).toContain(notices[0].id);
    expect(activations()).toHaveLength(9);
    // a second blocked attempt does not post a second notice
    stopDriver();
    const newest = t.ctx.db.raw.prepare("SELECT id FROM messages WHERE thread_id = ? AND hop = 8 AND sender_id != 'system'").get(root.threadId) as any;
    expect(() => t.ctx.messaging.reply(newest.id, { senderId: a.id, body: 'again' })).toThrow(LimitError);
    // the block is sticky: the system notice does not reset the count, and older parents do not help
    expect(() => t.ctx.messaging.send({ senderId: a.id, recipientId: b.id, threadId: root.threadId, type: 'chat', body: 'x' }))
      .toThrow(LimitError);
    expect(() => t.ctx.messaging.send({ senderId: b.id, recipientId: a.id, threadId: root.threadId, type: 'chat', body: 'x' }))
      .toThrow(LimitError);
    const early = t.ctx.db.raw.prepare('SELECT id FROM messages WHERE thread_id = ? AND hop = 2').get(root.threadId) as any;
    expect(() => t.ctx.messaging.reply(early.id, { senderId: b.id, body: 'dodge' })).toThrow(LimitError);
    expect(t.ctx.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE sender_id = 'system'").get()).toEqual({ n: 1 });
    // the CEO is exempt and starts a fresh hop count
    const ceo = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, threadId: root.threadId, type: 'decision', body: 'Stop here' });
    expect(ceo.hop).toBe(0);
    await t.ctx.orchestrator.onIdle();
    expect(activations()).toHaveLength(10);
    // after the CEO writes, agents may continue with a fresh count
    const cont = t.ctx.messaging.send({ senderId: b.id, recipientId: a.id, threadId: root.threadId, type: 'chat', body: 'continuing' });
    expect(cont.hop).toBe(1);
    await t.ctx.orchestrator.onIdle();
    // exhaust the thread again: a second block after the CEO posted gets its own notice
    let from = a.id;
    let to = b.id;
    for (let hop = 2; hop <= 8; hop++) {
      t.ctx.messaging.send({ senderId: from, recipientId: to, threadId: root.threadId, type: 'chat', body: `again ${hop}` });
      [from, to] = [to, from];
    }
    expect(() => t.ctx.messaging.send({ senderId: from, recipientId: to, threadId: root.threadId, type: 'chat', body: 'x' }))
      .toThrow(LimitError);
    expect(() => t.ctx.messaging.send({ senderId: to, recipientId: from, threadId: root.threadId, type: 'chat', body: 'y' }))
      .toThrow(LimitError);
    expect(t.ctx.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE sender_id = 'system'").get()).toEqual({ n: 2 });
    await t.ctx.orchestrator.onIdle();
  });

  it('thread message limit rejects the send', async () => {
    t = await makeTestApp({ settings: { maxMessagesPerThread: 3 } });
    const a = hire('Ada', 'manual');
    const b = hire('Bob', 'manual');
    const root = t.ctx.messaging.send({ senderId: a.id, recipientId: b.id, type: 'chat', body: '1' });
    t.ctx.messaging.reply(root.id, { senderId: b.id, body: '2' });
    t.ctx.messaging.send({ senderId: a.id, recipientId: b.id, threadId: root.threadId, type: 'chat', body: '3' });
    expect(() => t.ctx.messaging.send({ senderId: b.id, recipientId: a.id, threadId: root.threadId, type: 'chat', body: '4' }))
      .toThrow(LimitError);
    expect(events('limits.hit').map((e) => e.payload)).toEqual([expect.objectContaining({ kind: 'thread_messages' })]);
  });

  it('busy recipient: 3 messages during a running turn produce one follow-up activation containing all 3', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    const b = hire('Bob', 'manual');
    t.mock.script(a.id, [{ delayMs: 150 }, { text: 'first done' }]);
    t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'request', body: 'start' });
    expect(events('turn.started')).toHaveLength(1);
    for (const n of ['alpha', 'beta', 'gamma']) {
      t.ctx.messaging.send({ senderId: b.id, recipientId: a.id, type: 'chat', body: `note ${n}` });
    }
    expect(activations(a.id)).toHaveLength(2);
    await t.ctx.orchestrator.onIdle();
    expect(activations(a.id)).toHaveLength(2);
    const inputs = lastUserInput(a.id);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).not.toContain('note alpha');
    for (const n of ['alpha', 'beta', 'gamma']) expect(inputs[1]).toContain(`note ${n}`);
    expect(inputs[1]).toContain('Bob');
  });

  it('FTS search finds by word', async () => {
    t = await makeTestApp();
    const a = hire('Ada', 'manual');
    const m = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'The quarterly roadmap is ready' });
    t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'Lunch at noon' });
    expect(t.ctx.messaging.search('roadmap').map((x) => x.id)).toEqual([m.id]);
    expect(t.ctx.messaging.search('"unbalanced (query')).toEqual([]);
  });

  it('every send writes an audit_log row with the sender as actor', async () => {
    t = await makeTestApp();
    const a = hire('Ada', 'manual');
    const b = hire('Bob', 'manual');
    const m1 = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'one' });
    const m2 = t.ctx.messaging.send({ senderId: a.id, recipientId: b.id, type: 'chat', body: 'two' });
    const rows = t.ctx.db.raw.prepare("SELECT actor, target FROM audit_log WHERE action = 'message.send' ORDER BY seq").all();
    expect(rows).toEqual([{ actor: 'ceo', target: m1.id }, { actor: a.id, target: m2.id }]);
  });

  it('inbox and markRead', async () => {
    t = await makeTestApp();
    const a = hire('Ada', 'manual');
    const m1 = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'one' });
    const m2 = t.ctx.messaging.send({ senderId: 'ceo', recipientId: a.id, type: 'chat', body: 'two' });
    expect(t.ctx.messaging.inbox(a.id).map((m) => m.id).sort()).toEqual([m1.id, m2.id].sort());
    expect(t.ctx.messaging.markRead(a.id, [m1.id])).toBe(1);
    expect(msgRow(m1.id).delivery_status).toBe('read');
    expect(t.ctx.messaging.inbox(a.id, { unreadOnly: true }).map((m) => m.id)).toEqual([m2.id]);
  });

  it('broadcast to a department channel fans out to its members at hop 0', async () => {
    t = await makeTestApp();
    const { createDepartment } = await import('../../src/org/repo');
    const dep = createDepartment(t.ctx.db, { name: 'Engineering' });
    const a = createEmployee(t.ctx.db, { name: 'Ada', role: 'x', provider: 'mock', autonomy: 'manual', departmentId: dep.id });
    const b = createEmployee(t.ctx.db, { name: 'Bob', role: 'x', provider: 'mock', autonomy: 'manual', departmentId: dep.id });
    const ch = t.ctx.messaging.listChannels().find((c) => c.kind === 'department' && c.refId === dep.id)!;
    expect(ch).toBeTruthy();
    expect(t.ctx.messaging.listChannels().some((c) => c.name === '#general')).toBe(true);
    const out = t.ctx.messaging.broadcast({ senderId: a.id, channelId: ch.id, body: 'standup at 10' });
    expect(out.map((m) => m.recipientId)).toEqual([b.id]);
    expect(out[0]).toMatchObject({ hop: 0, type: 'broadcast', channelId: ch.id });
  });
});
