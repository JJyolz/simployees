import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { switchMode } from '../../demo/mode';
import { listEmployees, getCompany } from '../../org/repo';
import { getSettings, updateSettings } from '../../settings';
import { ApiError } from '../errors';

/** The name migration 001 gives a new company: still this name means the CEO has not named it. */
const UNNAMED_COMPANY = 'My Company';

/** Live/demo switch and the first-run wizard's progress. */
export function modeRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/mode', async () => ({ mode: ctx.mode, switching: ctx.modeHost.switching }));
  app.post('/api/mode', async (req) => switchMode(ctx, z.object({ mode: z.enum(['live', 'demo']) }).strict().parse(req.body ?? {}).mode));

  const wizard = () => {
    const s = getSettings(ctx.db);
    const fresh = getCompany(ctx.db).name === UNNAMED_COMPANY && listEmployees(ctx.db).length === 0;
    // "not done" stored on purpose (Settings → Open the setup wizard), as opposed to never having run it
    const reopened = !s.wizardDone && !!ctx.db.raw.prepare("SELECT 1 FROM settings WHERE key = 'wizardDone'").get();
    return { show: ctx.mode === 'live' && !s.wizardDone && (s.wizardStep > 1 || fresh || reopened), step: s.wizardStep, done: s.wizardDone };
  };
  app.get('/api/wizard', async () => wizard());
  app.post('/api/wizard', async (req) => {
    const body = z.object({ step: z.number().int().min(1).max(6).optional(), done: z.boolean().optional() }).strict().parse(req.body ?? {});
    if (ctx.mode !== 'live') throw new ApiError(409, 'conflict', 'The setup wizard is for the live company. Switch to live mode first.');
    const current = getSettings(ctx.db).wizardStep;
    if (body.step !== undefined && body.step > current) {
      if (body.step >= 3) {
        const health = await ctx.adapters.health(getSettings(ctx.db));
        if (!Object.values(health).some((h) => h?.available)) {
          throw new ApiError(409, 'conflict', 'No provider is available yet. Start Ollama or add a Claude API key, then check again.');
        }
      }
      if (body.step >= 4 && listEmployees(ctx.db).length === 0) throw new ApiError(409, 'conflict', 'Hire your first employee before going on.');
    }
    updateSettings(ctx.db, { ...(body.step !== undefined ? { wizardStep: body.step } : {}), ...(body.done !== undefined ? { wizardDone: body.done } : {}) });
    return wizard();
  });
}
