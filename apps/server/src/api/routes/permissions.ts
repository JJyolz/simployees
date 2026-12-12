import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AUTONOMIES, escalations, PERMISSION_PROFILES, type Employee } from '@simployees/shared';
import type { AppContext } from '../../context';
import { getEmployee } from '../../org/repo';
import { ALL_TOOLS } from '../../tools/host';
import { ASSISTED_ASKS, effectivePermissions, PROFILES, RISKS } from '../../tools/policy';
import { notFound } from '../errors';

/** Read-only views of tools/policy.ts, so the UI never keeps its own copy of the rules. */
export function permissionRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/permissions/policy', async () => ({ risks: RISKS, profiles: PROFILES, assistedAsks: ASSISTED_ASKS }));

  app.get('/api/employees/:id/permissions', async (req) => {
    const e = getEmployee(ctx.db, (req.params as { id: string }).id);
    if (!e) throw notFound('employee');
    return { profile: e.permissionProfile, autonomy: e.autonomy, decisions: effectivePermissions(e) };
  });

  // The Studio's preview of unsaved permission settings, by the same evaluate() the tool host uses. Saves nothing.
  const Draft = z.object({
    permissionProfile: z.enum(PERMISSION_PROFILES), autonomy: z.enum(AUTONOMIES),
    permissions: z.record(z.string(), z.enum(['allow', 'ask', 'deny'])).default({}),
  }).strict();
  app.post('/api/permissions/preview', async (req) => {
    const d = Draft.parse(req.body ?? {});
    return { decisions: effectivePermissions(d as unknown as Employee), escalations: escalations(d) };
  });

  /** Every agent tool, for the Studio's tools list. */
  app.get('/api/tools', async () => ALL_TOOLS.map((t) => ({ name: t.name, description: t.description, risk: t.risk })));

  app.get('/api/activations/queued', async () => {
    const rows = ctx.db.raw.prepare("SELECT employee_id AS id, COUNT(*) AS n FROM activations WHERE status = 'queued' GROUP BY employee_id").all() as { id: string; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.id, r.n]));
  });
}
