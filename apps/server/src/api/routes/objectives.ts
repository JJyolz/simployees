import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { planObjective } from '../../org/plan';
import { ProposalService } from '../../org/proposals';
import { refuseInDemo } from '../../demo/mode';

const PlanRequest = z.object({
  objective: z.string().trim().min(1).max(4000), projectId: z.string().min(1).max(100), managerId: z.string().min(1).max(100),
}).strict();

/** Team contract: a draft plan for one objective (no side effects); the CEO submits it with POST /api/workflows. */
export function objectiveRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/api/objectives/plan', async (req) => planObjective(ctx, PlanRequest.parse(req.body ?? {})));
}

const ProposeRequest = z.object({
  objective: z.string().trim().min(1).max(4000), projectIds: z.array(z.string().min(1).max(100)).max(20).optional(),
  chiefOfStaffId: z.string().min(1).max(100).optional(),
}).strict();

/** P1 items 11–14: the Chief of Staff's proposal for a company objective (local model), edited, cancelled or dispatched. */
export function proposalRoutes(app: FastifyInstance, ctx: AppContext): void {
  const svc = () => new ProposalService(ctx);
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  app.post('/api/objectives/propose', async (req, reply) => {
    refuseInDemo(ctx, 'Planning an objective');
    reply.status(201);
    return svc().propose(ProposeRequest.parse(req.body ?? {}), ctx.lifetime.signal);
  });
  app.get('/api/objectives/proposals/:id', async (req) => svc().get(id(req)));
  app.put('/api/objectives/proposals/:id', async (req) => svc().update(id(req), z.object({ proposal: z.record(z.string(), z.unknown()) }).strict().parse(req.body ?? {}).proposal));
  app.post('/api/objectives/proposals/:id/cancel', async (req) => svc().cancel(id(req)));
  app.post('/api/objectives/proposals/:id/dispatch', async (req) => { refuseInDemo(ctx, 'Dispatching an objective'); return svc().dispatch(id(req)); });
}
