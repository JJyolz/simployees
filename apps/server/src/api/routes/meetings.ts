import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { companyPart, type AppContext } from '../../context';
import { NewMeetingSchema } from '../../meetings/service';

const SayBody = z.object({ text: z.string().trim().min(1).max(4000) }).strict();

/** REST is the CEO's door: the CEO sets meetings up, steers them and turns action items into tasks. */
export function meetingRoutes(app: FastifyInstance, ctx: AppContext): void {
  const m = companyPart(ctx, 'meetings');
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get('/api/meetings', async () => m.list());

  app.post('/api/meetings', async (req, reply) => reply.status(201).send(m.create(NewMeetingSchema.parse(req.body ?? {}))));

  app.get('/api/meetings/:id', async (req) => m.get(id(req)));

  app.post('/api/meetings/:id/start', async (req) => m.start(id(req)));
  app.post('/api/meetings/:id/pause', async (req) => m.pause(id(req)));
  app.post('/api/meetings/:id/resume', async (req) => m.resume(id(req)));
  app.post('/api/meetings/:id/end', async (req) => m.end(id(req)));
  app.post('/api/meetings/:id/decide', async (req) => m.decide(id(req)));
  app.post('/api/meetings/:id/say', async (req) => m.say(id(req), SayBody.parse(req.body ?? {}).text));

  app.post('/api/meetings/:id/action-items/:i/to-task', async (req, reply) => {
    const i = z.coerce.number().int().min(0).max(1000).parse((req.params as { i: string }).i);
    return reply.status(201).send(m.actionItemToTask(id(req), i));
  });
}
