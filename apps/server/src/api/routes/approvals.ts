import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { APPROVAL_STATUSES } from '@simployees/shared';
import type { AppContext } from '../../context';

const ListQuery = z.object({ status: z.enum(APPROVAL_STATUSES).optional() });
const Decision = z.object({ decision: z.enum(['approve', 'deny']), note: z.string().trim().max(2000).optional() }).strict();

/** Only the CEO (the token holder) resolves approvals; agents have no tool for it. */
export function approvalRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/approvals', async (req) => ctx.approvals.list(ListQuery.parse(req.query).status));

  // An approved merge request runs the merge now; its outcome becomes the approval's note.
  app.post('/api/approvals/:id', async (req) => {
    const { decision, note } = Decision.parse(req.body ?? {});
    const a = ctx.approvals.resolve((req.params as { id: string }).id, decision, note || undefined);
    if (a.kind !== 'merge' || a.status !== 'approved') return a;
    const merge = await ctx.git.completeMerge(a);
    return { ...ctx.approvals.get(a.id)!, merge };
  });
}
