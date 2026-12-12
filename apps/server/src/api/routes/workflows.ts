import type { FastifyInstance } from 'fastify';
import { MODE_INFO, WORKFLOW_MODES, WorkflowDefinitionSchema } from '@simployees/shared';
import { companyPart, type AppContext } from '../../context';

/** REST is the CEO's door: the CEO starts workflow runs and steers them. Every mode listed here is implemented. */
export function workflowRoutes(app: FastifyInstance, ctx: AppContext): void {
  const w = companyPart(ctx, 'workflows');
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get('/api/workflows/modes', async () => WORKFLOW_MODES.map((mode) => ({ mode, ...MODE_INFO[mode], available: true })));

  /** Checks a definition's shape without starting anything; the issues carry paths for inline errors. */
  app.post('/api/workflows/validate', async (req) => {
    const r = WorkflowDefinitionSchema.safeParse((req.body as { definition?: unknown } | undefined)?.definition);
    return r.success ? { ok: true, issues: [] } : { ok: false, issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) };
  });

  app.post('/api/workflows', async (req, reply) => {
    const body = (req.body ?? {}) as { name?: unknown; definition?: unknown };
    return reply.status(201).send(w.create({ name: body.name as string, definition: body.definition }));
  });

  app.get('/api/workflow-runs', async () => w.list());
  app.get('/api/workflow-runs/:id', async (req) => w.get(id(req)));
  app.post('/api/workflow-runs/:id/pause', async (req) => w.pause(id(req)));
  app.post('/api/workflow-runs/:id/resume', async (req) => w.resume(id(req)));
  app.post('/api/workflow-runs/:id/cancel', async (req) => w.cancel(id(req)));
}
