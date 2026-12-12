import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';

export function eventRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/events', async (req) => {
    const q = req.query as { since?: string; employeeId?: string; limit?: string };
    const since = Number(q.since ?? 0);
    const from = Number.isFinite(since) ? since : 0;
    if (q.employeeId) {
      const limit = Number(q.limit);
      return { events: ctx.bus.forEmployee(q.employeeId, from, Number.isInteger(limit) && limit > 0 ? Math.min(limit, 2000) : 500) };
    }
    return { events: ctx.bus.since(from) };
  });
}
