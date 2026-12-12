import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { companyPart, type AppContext } from '../../context';
import { postFromCeo } from '../../messaging/fanout';
import { BroadcastInputSchema, SendInputSchema } from '../../messaging/service';
import { invalid } from '../errors';

// The CEO is the only REST sender, so senderId is not accepted from the client.
const PostBody = SendInputSchema.omit({ senderId: true }).extend({
  type: SendInputSchema.shape.type.default('chat'),
  to: z.array(z.string().min(1).max(100)).max(20).optional(),
}).strict();
const InboxQuery = z.object({
  unreadOnly: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
const LimitQuery = z.object({ limit: z.coerce.number().int().min(1).max(1000).optional() });
const SearchQuery = z.object({ q: z.string().trim().min(1).max(500), channelId: z.string().optional() });

export function messageRoutes(app: FastifyInstance, ctx: AppContext): void {
  const m = companyPart(ctx, 'messaging');
  const param = (req: { params: unknown }) => (req.params as { id: string }).id;

  /**
   * A recipientId sends one message. Otherwise @mentions (and `to`) in the body fan out one message per person in
   * one thread; with nobody named, a channelId broadcasts to the channel. Idempotency-Key header supported.
   */
  app.post('/api/messages', async (req, reply) => {
    const { to, ...body } = PostBody.parse(req.body ?? {});
    const header = req.headers['idempotency-key'];
    if (!body.idempotencyKey && typeof header === 'string' && header) body.idempotencyKey = header.slice(0, 200);
    if (body.recipientId) return reply.status(201).send(m.send({ ...body, senderId: 'ceo' }));
    if (body.parentMessageId) throw invalid('parentMessageId needs a recipientId');
    const posted = postFromCeo(ctx, m, { ...body, to });
    if (posted) return reply.status(201).send(posted);
    if (!body.channelId) throw invalid('recipientId or channelId is required');
    if (body.threadId) throw invalid('a channel post starts its own thread');
    const { channelId, type, priority, body: text, projectId, taskId, idempotencyKey, attachments } = body;
    const input = BroadcastInputSchema.parse({
      senderId: 'ceo', channelId, type: type === 'chat' ? 'broadcast' : type, priority, body: text, projectId, taskId,
      idempotencyKey, attachments,
    });
    return reply.status(201).send({ messages: m.broadcast(input) });
  });

  app.get('/api/employees/:id/inbox', async (req) => {
    const q = InboxQuery.parse(req.query);
    return m.inbox(param(req), { unreadOnly: q.unreadOnly === 'true', limit: q.limit });
  });

  app.get('/api/inbox/ceo', async (req) => {
    const q = InboxQuery.parse(req.query);
    return m.inbox('ceo', { unreadOnly: q.unreadOnly === 'true', limit: q.limit });
  });

  app.post('/api/inbox/ceo/read', async (req) => {
    const { ids } = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) }).strict().parse(req.body ?? {});
    return { marked: m.markRead('ceo', ids) };
  });

  app.get('/api/channels', async () => m.listChannels());

  app.get('/api/channels/:id/messages', async (req) => m.channelMessages(param(req), LimitQuery.parse(req.query).limit));

  app.get('/api/threads/:id', async (req) => m.thread(param(req)));

  app.get('/api/messages/search', async (req) => {
    const q = SearchQuery.parse(req.query);
    return m.search(q.q, { channelId: q.channelId });
  });
}
