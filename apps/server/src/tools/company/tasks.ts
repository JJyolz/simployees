import { z } from 'zod';
import { PRIORITIES } from '@simployees/shared';
import type { AppContext } from '../../context';
import { getProject, type Task } from '../../tasks/repo';
import { setSessionState } from '../../orchestrator/sessions';
import { defineTool, ToolError } from '../registry';
import { resolveColleague } from './messaging';
import { runningActivation } from '../workspace/jail';

const TaskId = z.string().min(1).max(100);
/** Agents submit these kinds; `review` evidence is written only by the review itself. */
const Evidence = z.array(z.object({
  kind: z.enum(['file_change', 'test_result', 'artifact', 'note']), summary: z.string().trim().min(1).max(4000), data: z.unknown().optional(),
})).max(20).default([]);
const text = (r: Task, verb: string) => `${verb} task ${r.id} "${r.title}" (status ${r.status}).`;

export const taskTools = [
  defineTool({
    name: 'create_task',
    description: 'Create a task, optionally assigned to yourself, a direct report or a department peer.',
    risk: 'message',
    schema: z.object({
      title: z.string().trim().min(1).max(200), description: z.string().max(8000).optional(),
      assigneeId: z.string().max(100).optional().describe('Assignee: your own name, a colleague name, or an employee id.'), priority: z.enum(PRIORITIES).optional(),
      requiredEvidence: z.array(z.enum(['file_change', 'test_result', 'artifact'])).max(3).optional()
        .describe('What the server must see before the work counts as verified. In a code project, a coding task needs ["file_change","test_result"]; a review task needs ["test_result"].'),
    }),
    handler: async (ctx, caller, _s, a) => {
      const assigneeId = a.assigneeId ? resolveColleague(ctx, caller, a.assigneeId, { allowSelf: true }) : undefined;
      // found live: a small model given a task creates a copy for itself, reports the copy, and the real task never
      // moves. A task for yourself that repeats one you already hold is refused, naming the real one.
      if (!assigneeId || assigneeId === caller.id) {
        const copyOf = ctx.tasks.list({ assigneeId: caller.id }).find((t) => ['assigned', 'in_progress', 'waiting', 'blocked'].includes(t.status) && sameWork(t.title, a.title));
        if (copyOf) {
          throw new ToolError(`You already have this task: ${copyOf.id} "${copyOf.title}". Do not create a copy. Work on it, then call report_completion with taskId "${copyOf.id}".`);
        }
        if (assigneeId === caller.id) refuseOwnCopy(ctx, caller.id, 'create a task for yourself');
      }
      // found live (Claude CLI trial run 1): a manager's sub-tasks had no project, so the assignee could not commit
      // (commit_work needs a project task) and nothing could be merged. A task created while working on a project task
      // belongs to that project and hangs under it.
      const act = runningActivation(ctx, caller.id);
      const parent = act?.refType === 'task' && act.refId ? ctx.tasks.get(act.refId) : undefined;
      // found live (trial run 2): a sub-task without required evidence could never be verified, so never merged;
      // in a code project it gets ["file_change","test_result"] unless the manager says otherwise
      const code = parent?.projectId ? getProject(ctx.db, parent.projectId) : undefined;
      const evidence = a.requiredEvidence ?? (code?.kind === 'code' && code.repoPath ? ['file_change' as const, 'test_result' as const] : undefined);
      const scope = {
        ...(parent?.projectId ? { projectId: parent.projectId, parentId: parent.id } : {}),
        ...(evidence?.length ? { requiredEvidence: evidence } : {}),
      };
      return text(ctx.tasks.create({ ...a, assigneeId, ...scope }, caller.id), 'Created');
    },
  }),
  defineTool({
    name: 'claim_task',
    description: 'Take an unassigned task for yourself.',
    risk: 'message',
    schema: z.object({ taskId: TaskId }),
    handler: async (ctx, caller, _s, { taskId }) => {
      if (ctx.tasks.get(taskId)?.createdBy === caller.id) refuseOwnCopy(ctx, caller.id, 'claim a task you created');
      return text(ctx.tasks.claim(taskId, caller.id), 'Claimed');
    },
  }),
  defineTool({
    name: 'delegate_task',
    description: 'Hand a task to one of your direct reports or a colleague in your department (name or id).',
    risk: 'message',
    schema: z.object({ taskId: TaskId, to: z.string().min(1).max(100).describe('Colleague name or employee id.'), note: z.string().max(8000).optional() }),
    handler: async (ctx, caller, _s, { taskId, to, note }) => {
      const assigneeId = resolveColleague(ctx, caller, to);
      if (assigneeId === 'ceo') throw new ToolError('Tasks cannot be delegated to the CEO.');
      return text(ctx.tasks.delegate(taskId, assigneeId, caller.id, note), 'Delegated');
    },
  }),
  defineTool({
    name: 'request_review',
    description: 'Ask for a review of a task you are working on. Give a summary or evidence of what you did. If the task already has a reviewer you cannot change it.',
    risk: 'message',
    schema: z.object({
      taskId: TaskId, reviewerId: z.string().max(100).optional().describe('Reviewer: colleague name or employee id.'), note: z.string().trim().max(8000).default(''),
      evidence: Evidence,
    }),
    handler: async (ctx, caller, _s, { taskId, reviewerId, note, evidence }) => {
      const reviewer = reviewerId ? resolveColleague(ctx, caller, reviewerId) : undefined;
      // found live (benchmark run E): "employee not found" told the model nothing
      // a task that has a reviewer goes to that reviewer (seen live: the model names the CEO anyway)
      if (reviewer === 'ceo' && !ctx.tasks.get(taskId).reviewerId) throw new ToolError(`The CEO is not a task reviewer. When the task is done, call report_completion with taskId "${taskId}"; the CEO approves completed work.`);
      return text(ctx.tasks.requestReview(taskId, caller.id, { reviewerId: reviewer === 'ceo' ? undefined : reviewer, summary: note, evidence: evidence as any }), 'Review requested for');
    },
  }),
  defineTool({
    name: 'report_completion',
    description: 'Report that you finished a task, with a summary and evidence. This does not complete the task: a reviewer or the CEO decides.',
    risk: 'message',
    schema: z.object({
      taskId: TaskId, summary: z.string().trim().max(8000).default(''),
      evidence: Evidence,
    }),
    handler: async (ctx, caller, _s, { taskId, summary, evidence }) => {
      const t = ctx.tasks.reportCompletion(taskId, caller.id, { summary, evidence: evidence as any });
      return `Reported ${t.id} "${t.title}". It is now ${t.status}; ${t.status === 'in_review' ? 'the reviewer' : 'the CEO'} decides whether it is complete.`;
    },
  }),
  defineTool({
    name: 'review_task',
    description: 'As the assigned reviewer of a task in review, approve it or ask for changes.',
    risk: 'message',
    schema: z.object({ taskId: TaskId, verdict: z.enum(['approve', 'changes']), note: z.string().max(8000).optional() }),
    handler: async (ctx, caller, _s, { taskId, verdict, note }) =>
      text(ctx.tasks.review(taskId, caller.id, verdict, note ?? ''), verdict === 'approve' ? 'Approved' : 'Sent back'),
  }),
  defineTool({
    name: 'set_task_status',
    description: 'Set the status of your own task to in_progress, waiting or blocked. A note is required for waiting and blocked. To finish a task use report_completion.',
    risk: 'message',
    schema: z.object({ taskId: TaskId, status: z.enum(['in_progress', 'waiting', 'blocked']), note: z.string().trim().max(2000).default('') }),
    handler: async (ctx, caller, session, { taskId, status, note }) => {
      const t = ctx.tasks.transition(taskId, status, caller.id, note);
      if (status === 'blocked') setSessionState(ctx, session.id, { activity: 'blocked' });
      return text(t, 'Updated');
    },
  }),
];

/**
 * Found live with a reworded title ("Spec for toCsv" for "1. Specify"): while a task someone else gave you is open,
 * you may not take on work you made up for yourself; the refusal names the real task. Parts can still be handed to a
 * report or colleague with assigneeId.
 */
function refuseOwnCopy(ctx: AppContext, callerId: string, what: string): void {
  const given = ctx.tasks.list({ assigneeId: callerId }).find((t) => t.createdBy !== callerId && ['assigned', 'in_progress'].includes(t.status));
  if (given) {
    throw new ToolError(`You already have task ${given.id} "${given.title}" to do, so you may not ${what}. Work on that one, then call report_completion with taskId "${given.id}". To hand off part of it, create a task with assigneeId set to a report or colleague.`);
  }
}

/** Whether two task titles describe the same work: one's words (numbering dropped) are all in the other's. */
function sameWork(a: string, b: string): boolean {
  const words = (x: string) => new Set(x.toLowerCase().replace(/^\s*\d+[.)]\s*/, '').split(/[^a-z0-9]+/).filter((w) => w.length > 1));
  const [x, y] = [words(a), words(b)];
  if (!x.size || !y.size) return false;
  const inside = (p: Set<string>, q: Set<string>) => [...p].every((w) => q.has(w));
  return inside(x, y) || inside(y, x);
}
