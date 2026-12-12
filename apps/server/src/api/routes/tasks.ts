import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PRIORITIES, TASK_STATUSES } from '@simployees/shared';
import type { AppContext } from '../../context';

const Id = z.string().min(1).max(100);
const Note = z.object({ note: z.string().trim().max(2000).optional() }).strict();
const Criteria = z.array(z.string().trim().min(1).max(500)).max(30);

const NewTask = z.object({
  title: z.string().trim().min(1).max(200), description: z.string().max(8000).optional(), acceptanceCriteria: Criteria.optional(),
  projectId: Id.optional(), parentId: Id.optional(), assigneeId: Id.optional(), reviewerId: Id.optional(),
  priority: z.enum(PRIORITIES).optional(), requiresApproval: z.boolean().optional(),
  dueAt: z.string().max(40).optional(), budgetUsd: z.number().positive().optional(), dependsOn: z.array(Id).max(30).optional(),
  // P1: the evidence kinds workflow steps already use; ["file_change","test_result"] is the verified engineering path
  requiredEvidence: z.array(z.enum(['file_change', 'test_result', 'artifact'])).max(3).optional(),
}).strict();

const Patch = z.object({
  title: z.string().trim().min(1).max(200), description: z.string().max(8000), acceptanceCriteria: Criteria,
  priority: z.enum(PRIORITIES), reviewerId: Id.nullable(), requiresApproval: z.boolean(),
  dueAt: z.string().max(40).nullable(), budgetUsd: z.number().positive().nullable(),
}).partial().strict();

const Filter = z.object({ project: Id.optional(), assignee: Id.optional(), status: z.enum(TASK_STATUSES).optional() });

/** REST is the CEO's door: every action here is attributed to 'ceo'. */
export function taskRoutes(app: FastifyInstance, ctx: AppContext): void {
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  /** The CEO giving an employee a task wakes them if the CEO had stopped them (I2); internal task creation never does. */
  const wake = <T extends { assigneeId: string | null; status: string }>(t: T): T => {
    if (t.assigneeId && t.status === 'assigned') ctx.orchestrator.wakeStopped(t.assigneeId);
    return t;
  };

  app.get('/api/tasks', async (req) => {
    const q = Filter.parse(req.query);
    return ctx.tasks.list({ projectId: q.project, assigneeId: q.assignee, status: q.status });
  });

  app.post('/api/tasks', async (req, reply) => {
    reply.status(201);
    return wake(ctx.tasks.create(NewTask.parse(req.body ?? {}), 'ceo'));
  });

  app.get('/api/tasks/:id', async (req) => ctx.tasks.detail(id(req)));

  app.patch('/api/tasks/:id', async (req) => ctx.tasks.update(id(req), Patch.parse(req.body ?? {}) as never, 'ceo'));

  app.post('/api/tasks/:id/assign', async (req) =>
    wake(ctx.tasks.assign(id(req), z.object({ employeeId: Id }).strict().parse(req.body ?? {}).employeeId, 'ceo')));

  // The Kanban board: completing goes through approval and cancelling through cancel, so their side effects run;
  // anything else follows the transition rules, and an illegal move comes back with the reason.
  app.post('/api/tasks/:id/status', async (req) => {
    const { status, note } = z.object({ status: z.enum(TASK_STATUSES), note: z.string().trim().max(2000).optional() }).strict().parse(req.body ?? {});
    if (status === 'completed') return ctx.tasks.approve(id(req), 'ceo', note);
    if (status === 'cancelled') return ctx.tasks.cancel(id(req), 'ceo', note);
    return ctx.tasks.transition(id(req), status, 'ceo', note ?? '');
  });

  app.post('/api/tasks/:id/approve', async (req) => ctx.tasks.approve(id(req), 'ceo', Note.parse(req.body ?? {}).note));
  app.post('/api/tasks/:id/reject', async (req) => ctx.tasks.reject(id(req), 'ceo', Note.parse(req.body ?? {}).note));
  // P1: a CEO reminder about this task, to the person who has to act (assignee, or reviewer while in review)
  app.post('/api/tasks/:id/nudge', async (req) => {
    const { note, requestId } = z.object({
      note: z.string().trim().max(2000).optional(), requestId: z.string().trim().min(1).max(100).optional(),
    }).strict().parse(req.body ?? {});
    return ctx.tasks.remind(id(req), { note, requestId });
  });
  app.post('/api/tasks/:id/cancel', async (req) => ctx.tasks.cancel(id(req), 'ceo', Note.parse(req.body ?? {}).note));
}
