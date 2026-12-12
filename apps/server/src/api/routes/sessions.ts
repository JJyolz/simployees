import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { companyPart, type AppContext } from '../../context';
import { audit } from '../../events/audit';
import { getSession, listSessions, loadHistory } from '../../orchestrator/sessions';
import { getEmployee } from '../../org/repo';
import { ApiError, notFound } from '../errors';
import { employeeView } from './employees';

const ActivateBody = z.object({ input: z.string().max(20_000).optional() }).strict();
const SESSION_EVENTS_LIMIT = 1000;

export function sessionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const o = companyPart(ctx, 'orchestrator');
  const workable = (id: string) => {
    const e = getEmployee(ctx.db, id);
    if (!e) throw notFound('employee');
    if (e.status === 'archived') throw new ApiError(409, 'conflict', 'employee is archived');
    return e;
  };
  const param = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.post('/api/employees/:id/activate', async (req, reply) => {
    const e = workable(param(req));
    const { input } = ActivateBody.parse(req.body ?? {});
    const session = o.startSession(e.id);
    if (!input?.trim()) {
      // "Resume session": pending inbox messages or assigned tasks get one activation (same rule as delivery)
      o.resumePendingWork(e.id);
      return reply.status(202).send({ session, activation: null });
    }
    const activation = o.enqueue({ employeeId: e.id, reason: 'manual', refType: 'manual', input });
    if (!activation) throw new ApiError(429, 'limit', 'activation limit reached for this employee; try again later');
    audit(ctx.db, 'ceo', 'employee.activate', e.id, { activationId: activation.id });
    return reply.status(202).send({ session, activation });
  });

  app.post('/api/employees/:id/stop', async (req) => {
    const e = workable(param(req));
    await o.stopEmployee(e.id, 'stopped by the CEO');
    return { ok: true };
  });

  app.post('/api/employees/:id/pause', async (req) => employeeView(ctx, o.pauseEmployee(workable(param(req)).id)));
  app.post('/api/employees/:id/resume', async (req) => employeeView(ctx, o.resumeEmployee(workable(param(req)).id)));
  app.post('/api/employees/:id/restart', async (req) => o.restartSession(workable(param(req)).id));

  app.post('/api/stop-all', async () => {
    const r = await o.stopAll('stop-all by the CEO');
    const night = ctx.overnight.running();
    if (night) await ctx.overnight.stop(night.id, 'Stop all by the CEO.'); // Stop all also ends an overnight run
    return r;
  });

  app.get('/api/employees/:id/sessions', async (req) => {
    const id = param(req);
    if (!getEmployee(ctx.db, id)) throw notFound('employee');
    return listSessions(ctx, id);
  });

  app.get('/api/sessions/:id', async (req) => {
    const session = getSession(ctx, param(req));
    if (!session) throw notFound('session');
    return { session, history: loadHistory(ctx, session.id), events: ctx.bus.forSession(session.id, SESSION_EVENTS_LIMIT) };
  });
}
