import { afterEach, expect, it } from 'vitest';
import { createEmployee } from '../../src/org/repo';
import { makeTestApp } from '../helpers/testApp';

// Found in the LIVE run (qwen2.5:7b): the model passed the CEO's thread id when messaging a colleague who is not in that
// thread; the refusal ended its work. The tool now starts a new conversation instead and says so.
let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
afterEach(async () => { await t?.close(); t = undefined; });

it('send_message with a thread the recipient is not part of starts a new conversation and says so', async () => {
  t = await makeTestApp();
  const ada = createEmployee(t.ctx.db, { name: 'Ada', role: 'r', provider: 'mock', autonomy: 'manual' } as never);
  const bob = createEmployee(t.ctx.db, { name: 'Bob', role: 'r', provider: 'mock', autonomy: 'manual' } as never);
  const ceo = t.ctx.messaging.send({ senderId: 'ceo', recipientId: ada.id, type: 'chat', body: 'Tell Bob the report is ready.' });
  const s = t.ctx.orchestrator.startSession(ada.id);
  const o = await t.ctx.orchestrator.toolHost.execute(ada, s, { id: 'c', name: 'send_message', args: { to: 'Bob', body: 'The report is ready.', threadId: ceo.threadId } }, new AbortController().signal);
  expect(o.ok, o.content).toBe(true);
  expect(o.content).toMatch(/started a new conversation/i);
  const m = t.ctx.db.raw.prepare('SELECT thread_id FROM messages WHERE recipient_id = ?').get(bob.id) as { thread_id: string };
  expect(m.thread_id).not.toBe(ceo.threadId);
});
