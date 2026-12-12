import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { proposeHire } from '../../org/hireWithAi';

/** Hire with AI, step one: a proposal only. Hiring is the normal POST /api/employees after the CEO reviews it. */
export function hireRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/api/hire/propose', async (req) => {
    const { description } = z.object({ description: z.string().trim().min(1).max(4000) }).strict().parse(req.body ?? {});
    return proposeHire(ctx, description);
  });
}
