import { afterEach, describe, expect, it } from 'vitest';
import { createDepartment, createEmployee, updateDepartment } from '../../src/org/repo';
import { makeTestApp } from '../helpers/testApp';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); t = undefined as any; });

const hire = (name: string, extra: Record<string, unknown> = {}) =>
  createEmployee(t.ctx.db, { name, role: `${name} role`, provider: 'mock', autonomy: 'manual', ...extra });
const post = (body: unknown, headers?: Record<string, string>) =>
  t.app.inject({ method: 'POST', url: '/api/messages', headers: { 'x-simployees-token': t.token, host: '127.0.0.1:4317', ...headers }, payload: body as any });

describe('POST /api/messages with @mentions', () => {
  it('@Alex goes to Alex only, in a new DM thread', async () => {
    t = await makeTestApp();
    const alex = hire('Alex Rivera'); hire('Bea');
    const res = await t.inject('POST', '/api/messages', { body: '@Alex review the authentication system' });
    expect(res.statusCode).toBe(201);
    const out = res.json();
    expect(out.warnings).toEqual([]);
    expect(out.messages).toHaveLength(1);
    expect(out.messages[0]).toMatchObject({ senderId: 'ceo', recipientId: alex.id, threadId: out.threadId });
  });

  it('two mentions fan out into one thread in one group channel', async () => {
    t = await makeTestApp();
    const a = hire('Alex'); const b = hire('Bea');
    const out = (await t.inject('POST', '/api/messages', { body: '@Alex and @Bea sync on the release' })).json();
    expect(out.messages.map((m: any) => m.recipientId).sort()).toEqual([a.id, b.id].sort());
    expect(new Set(out.messages.map((m: any) => m.threadId)).size).toBe(1);
    const ch = (await t.inject('GET', '/api/channels')).json().find((c: any) => c.id === out.channelId);
    expect(ch.kind).toBe('group');
  });

  it('@Department goes to its manager when it has one', async () => {
    t = await makeTestApp();
    const dep = createDepartment(t.ctx.db, { name: 'Engineering' } as any);
    const mgr = hire('Maya', { departmentId: dep.id }); hire('Noel', { departmentId: dep.id });
    updateDepartment(t.ctx.db, dep.id, { managerId: mgr.id });
    const out = (await t.inject('POST', '/api/messages', { body: '@Engineering investigate why the build is failing' })).json();
    expect(out.messages.map((m: any) => m.recipientId)).toEqual([mgr.id]);
  });

  it('@Department without a manager goes to members, capped at 10 with a warning', async () => {
    t = await makeTestApp();
    const dep = createDepartment(t.ctx.db, { name: 'Support' } as any);
    for (let i = 0; i < 12; i++) hire(`Agent${String.fromCharCode(65 + i)}`, { departmentId: dep.id });
    const out = (await t.inject('POST', '/api/messages', { body: '@Support please triage the queue' })).json();
    expect(out.messages).toHaveLength(10);
    expect(out.warnings.join(' ')).toContain('first 10');
  });

  it('a title alias resolves; an unknown name is a warning when others resolve', async () => {
    t = await makeTestApp();
    const cos = hire('Ada', { title: 'Chief of Staff' });
    const out = (await t.inject('POST', '/api/messages', { body: '@ChiefOfStaff assemble a team, ask @Zed too' })).json();
    expect(out.messages.map((m: any) => m.recipientId)).toEqual([cos.id]);
    expect(out.warnings).toEqual(['No employee or department matches @Zed.']);
  });

  it('nothing resolves and no channel: 400 naming the unresolved mention', async () => {
    t = await makeTestApp();
    hire('Ada');
    const res = await t.inject('POST', '/api/messages', { body: '@Zed do something' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({ code: 'validation' });
    expect(res.json().error.message).toContain('@Zed');
  });

  it('F3: an ambiguous mention error lists the ids, and says what to do when the names are the same', async () => {
    t = await makeTestApp();
    const a = hire('Twin'); const b = hire('Twin');
    const res = await t.inject('POST', '/api/messages', { body: '@Twin hello there' });
    expect(res.statusCode).toBe(400);
    const msg = res.json().error.message as string;
    expect(msg).toContain(a.id);
    expect(msg).toContain(b.id);
    expect(msg).toMatch(/same name/i);
  });

  it('nothing named with a channel still broadcasts', async () => {
    t = await makeTestApp();
    hire('Ada');
    const general = (await t.inject('GET', '/api/channels')).json()[0];
    const res = await t.inject('POST', '/api/messages', { body: 'Hello all', channelId: general.id });
    expect(res.statusCode).toBe(201);
    expect(res.json().messages).toHaveLength(1);
  });

  it('mentions with a channel start a thread in that channel', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    const general = (await t.inject('GET', '/api/channels')).json()[0];
    const out = (await t.inject('POST', '/api/messages', { body: '@Ada status?', channelId: general.id })).json();
    expect(out.channelId).toBe(general.id);
    expect(out.messages[0].recipientId).toBe(a.id);
  });

  it('an explicit to list works without mentions', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    const out = (await t.inject('POST', '/api/messages', { body: 'ping', to: ['Ada'] })).json();
    expect(out.messages[0].recipientId).toBe(a.id);
    expect((await t.inject('POST', '/api/messages', { body: 'ping', to: ['Nobody'] })).statusCode).toBe(400);
  });

  it('the Idempotency-Key header makes a retry return the same messages', async () => {
    t = await makeTestApp();
    hire('Ada'); hire('Bea');
    const h = { 'idempotency-key': 'k1', 'content-type': 'application/json' };
    const one = (await post({ body: '@Ada @Bea hello' }, h)).json();
    const two = (await post({ body: '@Ada @Bea hello' }, h)).json();
    expect(two.messages.map((m: any) => m.id)).toEqual(one.messages.map((m: any) => m.id));
    expect(two.threadId).toBe(one.threadId);
    const count = (t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM messages').get() as any).n;
    expect(count).toBe(2);
  });

  it('the CEO can mark inbox messages read', async () => {
    t = await makeTestApp();
    const a = hire('Ada');
    const note = t.ctx.messaging.send({ senderId: a.id, recipientId: 'ceo', type: 'chat', body: 'Done' });
    expect((await t.inject('GET', '/api/inbox/ceo?unreadOnly=true')).json()).toHaveLength(1);
    expect((await t.inject('POST', '/api/inbox/ceo/read', { ids: [note.id] })).json()).toEqual({ marked: 1 });
    expect((await t.inject('GET', '/api/inbox/ceo?unreadOnly=true')).json()).toHaveLength(0);
  });

  it('caps the people one message may name: 400 limit, nothing sent, nothing silently dropped', async () => {
    t = await makeTestApp({ settings: { maxFanoutRecipients: 5 } });
    const d1 = createDepartment(t.ctx.db, { name: 'Alpha' } as any);
    const d2 = createDepartment(t.ctx.db, { name: 'Beta' } as any);
    for (let i = 0; i < 4; i++) { hire(`Aone${String.fromCharCode(65 + i)}`, { departmentId: d1.id }); hire(`Btwo${String.fromCharCode(65 + i)}`, { departmentId: d2.id }); }
    for (let i = 0; i < 4; i++) hire(`Solo${String.fromCharCode(65 + i)}`);
    const res = await t.inject('POST', '/api/messages', { body: '@Alpha @Beta @SoloA @SoloB please look' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('limit');
    expect(res.json().error.message).toContain('10 people');
    expect(res.json().error.message).toContain('channel');
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM messages').get() as any).n).toBe(0);
    const ok = await t.inject('POST', '/api/messages', { body: '@SoloA @SoloB @SoloC please look' });
    expect(ok.statusCode).toBe(201);
  });

  it('a non-member mentioned into a department channel thread: 400 and no thread or messages', async () => {
    t = await makeTestApp();
    const dep = createDepartment(t.ctx.db, { name: 'Ops' } as any);
    const inside = hire('Ina', { departmentId: dep.id }); hire('Outi');
    const chan = (await t.inject('GET', '/api/channels')).json().find((c: any) => c.refId === dep.id);
    const threads = () => (t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM threads').get() as any).n;
    const before = threads();
    const res = await t.inject('POST', '/api/messages', { body: '@Ina and @Outi hello', channelId: chan.id });
    expect(res.statusCode).toBe(400);
    expect(threads()).toBe(before);
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM messages').get() as any).n).toBe(0);
    expect(t.ctx.bus.since(0, 1000).filter((e) => e.type === 'message.created')).toHaveLength(0);
    const ok = await t.inject('POST', '/api/messages', { body: '@Ina hello', channelId: chan.id });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().messages[0].recipientId).toBe(inside.id);
  });

  it('an existing thread plus a recipient who is not in it: 400, nothing created', async () => {
    t = await makeTestApp();
    const a = hire('Ada'); hire('Bea');
    const first = (await t.inject('POST', '/api/messages', { body: '@Ada hi' })).json();
    const res = await t.inject('POST', '/api/messages', { body: '@Ada and @Bea again', threadId: first.threadId });
    expect(res.statusCode).toBe(400);
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM messages').get() as any).n).toBe(1);
    expect(a.id).toBeTruthy();
  });

  it('a retry after a partly stored attempt returns the stored messages and adds the missing one to the same thread', async () => {
    t = await makeTestApp();
    hire('Ada'); const b = hire('Bea');
    const h = { 'idempotency-key': 'k2', 'content-type': 'application/json' };
    const one = (await post({ body: '@Ada @Bea hello' }, h)).json();
    t.ctx.db.raw.prepare('DELETE FROM messages WHERE idempotency_key = ?').run(`k2:${b.id}`);
    const two = (await post({ body: '@Ada @Bea hello' }, h)).json();
    expect(two.threadId).toBe(one.threadId);
    expect(two.messages).toHaveLength(2);
    expect(two.messages[0].id).toBe(one.messages[0].id);
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM messages').get() as any).n).toBe(2);
  });

  it("matches names with apostrophes by their mention form (@ONeil)", async () => {
    t = await makeTestApp();
    const p = hire("Pat O'Neil");
    const out = (await t.inject('POST', '/api/messages', { body: '@PatONeil check this' })).json();
    expect(out.messages[0].recipientId).toBe(p.id);
  });
});
