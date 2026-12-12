import { afterEach, describe, expect, it } from 'vitest';
import { fast, toolKit, type T } from '../tools/setup';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });

describe('archived team channel is read-only for agent tools', () => {
  it('send_message and reply_to_message into an archived team thread fail with the read-only reason', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada');
    const b = k.hire('Bob');
    const team = t.ctx.org.createTeam('Tiger', [a.id, b.id]);
    const [m] = t.ctx.messaging.broadcast({ senderId: 'ceo', channelId: team.id, body: 'kickoff' });
    expect((await k.call(a, 'send_message', { to: b.id, body: 'ok', threadId: m!.threadId })).ok).toBe(true);
    t.ctx.org.archiveTeam(team.id);
    const out = await k.call(a, 'send_message', { to: b.id, body: 'late', threadId: m!.threadId });
    expect(out.ok).toBe(false);
    expect(out.content).toMatch(/read-only/);
    const reply = await k.call(a, 'reply_to_message', { messageId: m!.id, body: 'late' });
    expect(reply.ok).toBe(false);
    expect(reply.content).toMatch(/read-only/);
  });
});
