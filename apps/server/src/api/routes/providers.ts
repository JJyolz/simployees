import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../context';
import { getSettings } from '../../settings';

export function providerRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/providers', async () => {
    const health = await ctx.adapters.health(getSettings(ctx.db));
    return ctx.adapters.list().map((a) => {
      const h = health[a.id] ?? { available: false, detail: 'not probed' };
      return { id: a.id, label: a.label, available: h.available, detail: h.detail, models: h.models ?? [], capabilities: a.capabilities };
    });
  });
}
