import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';

const Start = z.object({
  mode: z.enum(['rehearsal', 'unattended']), confirm: z.string().max(200),
  maxMinutes: z.number().int().min(1).max(12 * 60), maxTurns: z.number().int().min(1).max(500),
  maxCostUsd: z.number().min(0).max(1000), maxConcurrent: z.number().int().min(1).max(8),
}).strict();

/** P1 item 22: start, watch and stop a bounded overnight run (see overnight/service.ts for the gates). */
export function overnightRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/overnight', async () => ({ runs: ctx.overnight.list(), gates: { rehearsal: await ctx.overnight.gates('rehearsal'), unattended: await ctx.overnight.gates('unattended') } }));
  app.post('/api/overnight', async (req, reply) => { reply.status(201); return ctx.overnight.start(Start.parse(req.body ?? {})); });
  app.get('/api/overnight/:id', async (req) => ctx.overnight.get((req.params as { id: string }).id));
  app.post('/api/overnight/:id/stop', async (req) => ctx.overnight.stop((req.params as { id: string }).id));
}
