import { z } from 'zod';
import { askCeo } from '../../security/approvals';
import { defineTool } from '../registry';

export const requestApprovalTool = defineTool({
  name: 'request_approval',
  description: 'Ask the CEO to approve something before you do it. Waits for the decision.',
  risk: 'safe',
  schema: z.object({
    summary: z.string().trim().min(1).max(500).describe('What you want to do, in one sentence.'),
    detail: z.string().max(4000).optional(),
  }),
  handler: async (ctx, caller, session, { summary, detail }, signal) => {
    const r = await askCeo(ctx, caller, session, { tool: 'request_approval', risk: 'safe', summary, args: { summary, detail } }, signal);
    if (r.status === 'approved') return `Approved by CEO${r.note ? `: ${r.note}` : '.'}`;
    return { ok: false, content: `Denied by CEO: ${r.note ?? r.status}` };
  },
});
