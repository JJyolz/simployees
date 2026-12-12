import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { executePlan, internalCall, PlanStore } from '../../commands/execute';
import { parseCommand } from '../../commands/parse';
import { listDepartments, listEmployees } from '../../org/repo';
import { getSettings } from '../../settings';
import { ApiError } from '../errors';

const PlanBody = z.object({ text: z.string().trim().min(1).max(500) }).strict();
const ExecuteBody = z.object({ planId: z.string().min(1).max(100), confirm: z.boolean().optional() }).strict();

/** Plan first, execute second: execute runs exactly the stored plan and never reads the typed text again. */
export function commandRoutes(app: FastifyInstance, ctx: AppContext): void {
  const plans = new PlanStore();
  const call = internalCall(app, ctx);

  app.post('/api/commands/plan', async (req) => {
    const { text } = PlanBody.parse(req.body ?? {});
    const s = getSettings(ctx.db);
    const parsed = parseCommand(text, {
      employees: listEmployees(ctx.db), departments: listDepartments(ctx.db),
      projects: ctx.projects.list().map((p) => ({ id: p.id, name: p.name, status: p.status })),
      settings: { defaultProvider: s.defaultProvider, defaultModel: s.defaultModel },
    });
    if ('error' in parsed) return parsed;
    return { planId: plans.save(text, parsed), ...parsed };
  });

  app.post('/api/commands/execute', async (req) => {
    const { planId, confirm } = ExecuteBody.parse(req.body ?? {});
    const stored = plans.peek(planId);
    if (!stored.plan.actions.length) throw new ApiError(400, 'validation', 'That plan has no actions, so there is nothing to run.');
    if (stored.plan.requiresConfirm && confirm !== true) {
      throw new ApiError(409, 'confirmation_required', `This needs your confirmation (${stored.plan.reason}). Confirm to run it.`, { reason: stored.plan.reason });
    }
    if (!plans.take(planId)) throw new ApiError(404, 'not_found', 'That plan was already used.');
    return executePlan(ctx, call, planId, stored, confirm === true);
  });
}
