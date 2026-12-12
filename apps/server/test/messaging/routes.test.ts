import { afterEach, describe, expect, it } from 'vitest';
import { createEmployee } from '../../src/org/repo';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const hire = (name: string) => createEmployee(t.ctx.db, { name, role: `${name} role`, provider: 'mock', autonomy: 'manual' });

describe('messaging routes', () => {
  it('POST /api/messages sends as the CEO; a client senderId is refused', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    const res = await t.inject('POST', '/api/messages', { recipientId: a.id, type: 'request', body: 'Hello Ada' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ senderId: 'ceo', recipientId: a.id, body: 'Hello Ada', deliveryStatus: 'queued' });
    const forged = await t.inject('POST', '/api/messages', { senderId: a.id, recipientId: a.id, body: 'x' });
    expect(forged.statusCode).toBe(400);
  });

  it('validates the body and reports unknown recipients', async () => {
    t = await makeTestApp();
    expect((await t.inject('POST', '/api/messages', { recipientId: 'emp_nope', body: '' })).json().error.code).toBe('validation');
    const r = await t.inject('POST', '/api/messages', { recipientId: 'emp_nope', body: 'hi' });
    expect(r.statusCode).toBe(404);
    expect((await t.inject('POST', '/api/messages', { body: 'x'.repeat(8001), recipientId: 'emp_nope' })).statusCode).toBe(400);
  });

  it('a limit hit maps to 409 limit', async () => {
    t = await makeTestApp({ settings: { maxMessagesPerThread: 1 } });
    const a = hire('Ada');
    const b = hire('Bob');
    const root = t.ctx.messaging.send({ senderId: a.id, recipientId: b.id, type: 'chat', body: 'one' });
    let err: any;
    try { t.ctx.messaging.reply(root.id, { senderId: b.id, body: 'two' }); } catch (e) { err = e; }
    expect(err.status).toBe(409);
    expect(err.code).toBe('limit');
    const inbox = await t.inject('GET', '/api/inbox/ceo');
    expect(inbox.statusCode).toBe(200);
    expect(inbox.json()).toEqual([expect.objectContaining({ senderId: 'system', type: 'system', threadId: root.threadId })]);
  });

  it('inbox, channels, channel messages, thread and search', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    const sent = (await t.inject('POST', '/api/messages', { recipientId: a.id, body: 'Review the migration plan' })).json();
    const inbox = await t.inject('GET', `/api/employees/${a.id}/inbox`);
    expect(inbox.json().map((m: any) => m.id)).toEqual([sent.id]);
    expect((await t.inject('GET', '/api/employees/emp_nope/inbox')).statusCode).toBe(404);
    const channels = (await t.inject('GET', '/api/channels')).json();
    expect(channels.some((c: any) => c.name === '#general' && c.kind === 'company')).toBe(true);
    const msgs = await t.inject('GET', `/api/channels/${sent.channelId}/messages`);
    expect(msgs.json().map((m: any) => m.id)).toEqual([sent.id]);
    expect((await t.inject('GET', '/api/channels/chn_nope/messages')).statusCode).toBe(404);
    const thread = (await t.inject('GET', `/api/threads/${sent.threadId}`)).json();
    expect(thread.thread).toMatchObject({ id: sent.threadId, rootMessageId: sent.id, messageCount: 1 });
    expect(thread.messages.map((m: any) => m.id)).toEqual([sent.id]);
    expect((await t.inject('GET', '/api/threads/thr_nope')).statusCode).toBe(404);
    const found = await t.inject('GET', '/api/messages/search?q=migration');
    expect(found.json().map((m: any) => m.id)).toEqual([sent.id]);
    expect((await t.inject('GET', '/api/messages/search?q=')).statusCode).toBe(400);
  });

  it('POST /api/messages with a channelId and no recipient broadcasts to the channel', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    const b = hire('Bob');
    const general = (await t.inject('GET', '/api/channels')).json().find((c: any) => c.name === '#general');
    const res = await t.inject('POST', '/api/messages', { channelId: general.id, body: 'All hands at 3' });
    expect(res.statusCode).toBe(201);
    expect(res.json().messages.map((m: any) => m.recipientId).sort()).toEqual([a.id, b.id].sort());
  });

  it('routes need the token', async () => {
    t = await makeTestApp();
    const r = await t.app.inject({ method: 'GET', url: '/api/inbox/ceo', headers: { host: '127.0.0.1:4317' } });
    expect(r.statusCode).toBe(401);
  });
});
