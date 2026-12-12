import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sweepStaleSessions } from '../../src/orchestrator/watchdog';
import type { TurnRequest } from '../../src/runtime/types';
import { workspaceRootFor } from '../../src/tools/workspace/jail';
import { fast, toolKit, waitFor, type T } from './setup';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });

describe('agents exchange real messages', () => {
  it('A sends to B → B is activated with the message → B replies → A has it in its inbox', async () => {
    t = await fast({ maxConcurrentAgents: 1 });
    const k = toolKit(t);
    const a = k.hire('Ada');
    const b = k.hire('Bob');
    t.mock.script(a.id, [{ tool: 'send_message', args: { to: b.id, body: 'Can you review the plan?', from: 'emp_other' } }, { text: 'sent' }]);
    t.mock.script(b.id, [
      { tool: 'reply_to_message', args: (req: TurnRequest) => ({ messageId: /message (msg_[\w-]+)/.exec(req.input)![1], body: 'Looks good to me' }) },
      { text: 'replied' },
    ]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'Ask Bob for a review.' });
    await t.ctx.orchestrator.onIdle();

    const bTurn = t.ctx.db.raw.prepare('SELECT input FROM activations WHERE employee_id = ? ORDER BY rowid LIMIT 1').get(b.id) as any;
    expect(bTurn.input).toContain('Can you review the plan?');
    expect(bTurn.input).toContain(`From Ada (${a.id})`);
    const results = k.events('turn.tool_result');
    expect(results.map((e) => [e.payload.name, e.payload.ok])).toEqual([['send_message', true], ['reply_to_message', true]]);
    const inbox = t.ctx.messaging.inbox(a.id);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ senderId: b.id, recipientId: a.id, type: 'reply', body: 'Looks good to me' });
    const sent = t.ctx.messaging.inbox(b.id)[0]!;
    expect(sent.senderId).toBe(a.id);
    expect(inbox[0]!.threadId).toBe(sent.threadId);
  });
});

describe('approval wait inside a turn', () => {
  it('the watchdog and the turn timeout do not end a session that is waiting for approval', async () => {
    t = await fast({ turnTimeoutMs: 100 });
    const k = toolKit(t);
    const a = k.hire('Ada', { autonomy: 'autonomous' });
    t.mock.script(a.id, [{ tool: 'write_file', args: { path: 'a.txt', content: 'hi' } }, { text: 'done' }]);
    const act = t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'write it' })!;
    await waitFor(() => k.approvals('pending').length === 1);
    // a stale heartbeat while waiting must not disconnect the session
    t.ctx.db.raw.prepare("UPDATE sessions SET heartbeat_at = '2000-01-01T00:00:00.000Z' WHERE employee_id = ?").run(a.id);
    expect(sweepStaleSessions(t.ctx, 0)).toBe(0);
    await new Promise((r) => setTimeout(r, 300)); // time must pass: longer than turnTimeoutMs (100)
    expect(k.sessionRow(a.id).status).toBe('waiting_approval');
    expect(k.approvals('pending')).toHaveLength(1);
    await t.inject('POST', `/api/approvals/${k.approvals('pending')[0]!.id}`, { decision: 'approve' });
    await t.ctx.orchestrator.onIdle();
    expect((t.ctx.db.raw.prepare('SELECT status FROM activations WHERE id = ?').get(act.id) as any).status).toBe('done');
    expect(existsSync(join(workspaceRootFor(t.ctx, a), 'a.txt'))).toBe(true);
    expect(k.sessionRow(a.id)).toMatchObject({ status: 'idle', activity: 'idle' });
  });

  it('stopping the employee while waiting ends the wait promptly and expires the approval', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { autonomy: 'autonomous' });
    t.mock.script(a.id, [{ tool: 'write_file', args: { path: 'a.txt', content: 'hi' } }]);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'write it' });
    await waitFor(() => k.approvals('pending').length === 1);
    const started = Date.now();
    await t.ctx.orchestrator.stopEmployee(a.id, 'ceo stop');
    expect(Date.now() - started).toBeLessThan(1000);
    expect(k.approvals()[0]).toMatchObject({ status: 'expired', resolution_note: 'session stopped' });
    expect(k.sessionRow(a.id).status).toBe('stopped');
  });
});
