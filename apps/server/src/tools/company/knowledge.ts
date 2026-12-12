import { z } from 'zod';
import type { Employee } from '@simployees/shared';
import type { AppContext } from '../../context';
import { MEMORY_LIMIT, createKnowledge, memoryCount, memoryEntries, searchKnowledge } from '../../knowledge/repo';
import type { Session } from '../../orchestrator/sessions';
import { getTask } from '../../tasks/repo';
import { runningWorkflowRun } from '../../workflows/repo';
import { defineTool, ToolError } from '../registry';
import { quoteUntrusted } from '../../security/untrusted';

const SNIPPET_CHARS = 600;
export const MEMORY_BODY_MAX = 4000;

/** What the model sees for each hit: kind and scope, id, and the start of the text. Never the other employees' private memory. */
export const queryKnowledgeTool = defineTool({
  name: 'query_knowledge',
  description: 'Search the company knowledge base (policies, documents, decisions, meeting summaries) and your own private memory.',
  risk: 'safe',
  schema: z.object({ query: z.string().trim().min(1).max(500), limit: z.number().int().min(1).max(20).default(5) }),
  handler: async (ctx, caller, _s, { query, limit }) => {
    const hits = searchKnowledge(ctx.db, query, caller, { limit });
    return hits.length
      ? hits.map((h) => `[${h.kind}, ${h.scope}] ${h.id}:\n${quoteUntrusted(`${h.title}\n${h.body.length > SNIPPET_CHARS ? `${h.body.slice(0, SNIPPET_CHARS)}…` : h.body}`)}`).join('\n\n')
      : `Nothing found for "${query}".`;
  },
});

export const rememberTool = defineTool({
  name: 'remember',
  description: `Save a note to your own private memory (only you can search it later). Up to ${MEMORY_LIMIT} notes.`,
  risk: 'message',
  schema: z.object({ title: z.string().trim().min(1).max(120), body: z.string().trim().min(1).max(MEMORY_BODY_MAX) }),
  handler: async (ctx, caller, _s, { title, body }) => {
    if (memoryCount(ctx.db, caller.id) >= MEMORY_LIMIT) {
      const oldest = memoryEntries(ctx.db, caller.id, 'ASC', 3).map((m) => `"${m.title}" (${m.id})`).join(', ');
      throw new ToolError(`Your memory is full (${MEMORY_LIMIT} notes). Nothing was saved or deleted. Oldest notes: ${oldest}. Ask the CEO to delete some from your Memory tab.`);
    }
    const k = createKnowledge(ctx.db, { scope: 'employee', scopeId: caller.id, kind: 'memory', title, body, createdBy: caller.id });
    return `Remembered "${k.title}" (${k.id}).`;
  },
});

/** The task this session's running activation is about, if any. */
function currentTaskProject(ctx: AppContext, session: Session): { taskId: string; projectId: string | null } | undefined {
  const a = ctx.db.raw.prepare("SELECT ref_type, ref_id FROM activations WHERE session_id = ? AND status = 'running' ORDER BY rowid DESC LIMIT 1")
    .get(session.id) as { ref_type: string | null; ref_id: string | null } | undefined;
  const task = a?.ref_type === 'task' && a.ref_id ? getTask(ctx.db, a.ref_id) : undefined;
  return task && { taskId: task.id, projectId: task.projectId };
}

/**
 * Saves a published decision as knowledge. `company` is always company-wide (the explicit scope wins over the task's
 * project); `department` goes to the running task's project if there is one, else the department (or the company).
 */
export function recordDecision(ctx: AppContext, caller: Employee, session: Session, scope: 'department' | 'company', body: string): void {
  const task = currentTaskProject(ctx, session);
  const place = scope === 'company' ? { scope: 'company' as const, scopeId: null }
    : task?.projectId ? { scope: 'project' as const, scopeId: task.projectId }
    : caller.departmentId ? { scope: 'department' as const, scopeId: caller.departmentId }
    : { scope: 'company' as const, scopeId: null };
  const line = body.replace(/\s+/g, ' ').trim();
  createKnowledge(ctx.db, {
    ...place, kind: 'decision', title: `Decision: ${line.length > 80 ? `${line.slice(0, 79)}…` : line}`, body,
    sourceRef: task ? `task:${task.taskId}` : null, createdBy: caller.id,
  });
}

/**
 * A research finding with its sources, shared as knowledge: in the running task's project if it has one, else
 * company-wide. A finding made during a workflow run carries the run, so the run's synthesis can use exactly its own.
 */
export const publishFindingTool = defineTool({
  name: 'publish_finding',
  description: 'Publish a research finding to the company knowledge base, with the sources it rests on (URLs, files, documents).',
  risk: 'message',
  schema: z.object({
    title: z.string().trim().min(1).max(120), body: z.string().trim().min(1).max(MEMORY_BODY_MAX),
    sources: z.array(z.string().trim().min(1).max(500)).min(1).max(20).describe('Where each claim comes from.'),
  }),
  handler: async (ctx, caller, session, { title, body, sources }) => {
    const task = currentTaskProject(ctx, session);
    const runId = runningWorkflowRun(ctx.db, caller.id);
    const k = createKnowledge(ctx.db, {
      ...(task?.projectId ? { scope: 'project' as const, scopeId: task.projectId } : { scope: 'company' as const, scopeId: null }),
      kind: 'finding', title, body: `${body}\n\nSources:\n${sources.map((x) => `- ${x}`).join('\n')}`,
      sourceRef: task ? `task:${task.taskId}` : null, createdBy: caller.id,
    });
    if (runId) ctx.db.raw.prepare('UPDATE knowledge SET workflow_run_id = ? WHERE id = ?').run(runId, k.id);
    return `Published finding "${k.title}" (${k.id}).`;
  },
});
