import { MODE_INFO, type WorkflowDefinition } from '@simployees/shared';
import type { AppContext } from '../../context';
import type { Activation } from '../../orchestrator/sessions';
import { getTask, type EvidenceKind, type Task } from '../../tasks/repo';
import type { RunState, Workflow, WorkflowRun } from '../repo';

/** What a mode sees of its run. `setState` persists at once. */
export interface RunCtx {
  ctx: AppContext; run: WorkflowRun; workflow: Workflow; def: WorkflowDefinition;
  setState(patch: Partial<RunState>): void;
}

/** `paused`: the run cannot go on without the CEO (the note says why). */
export type Outcome = { status: 'completed' | 'failed' | 'paused'; note: string } | undefined;

export interface ModeHandler {
  /** Runs inside one task transaction (events and activations wait for its commit). */
  start(r: RunCtx): void;
  /** Work after the commit (messages, a meeting). Must be safe to run again: a resume repeats it if it did not finish. */
  launch?(r: RunCtx): void;
  /** Called after anything of the run changed; returns the outcome once the run is over, and may move the run on. */
  evaluate(r: RunCtx): Outcome;
  /** An activation of the run reached a final state. */
  onSettled?(r: RunCtx, act: Activation): void;
  /** Extra work when a paused run resumes (open tasks are woken by the engine). */
  resume?(r: RunCtx): void;
  pause?(r: RunCtx, note: string): void;
  /** Stop what the mode itself drives (a meeting) when the run is cancelled or fails. */
  stop?(r: RunCtx, note: string): void;
}

export const roleEmployee = (def: WorkflowDefinition, key: string): string => {
  const r = def.roles.find((x) => x.key === key);
  if (!r) throw new Error(`no role ${key}`);
  return r.employeeId;
};

export function header(r: RunCtx): string {
  return `Part of the workflow "${r.workflow.name}" (${MODE_INFO[r.def.mode].label} mode).\nObjective: ${r.def.objective}`;
}

/** Every task a run creates: by the CEO (who started the run), in the run's project, with the definition's acceptance criteria. */
export function newTask(r: RunCtx, t: {
  title: string; description: string; assigneeId?: string; reviewerId?: string; dependsOn?: string[];
  acceptanceCriteria?: string[]; requiredEvidence?: EvidenceKind[];
}): Task {
  return r.ctx.tasks.create({
    title: t.title.slice(0, 200), description: t.description, assigneeId: t.assigneeId, reviewerId: t.reviewerId,
    dependsOn: t.dependsOn, projectId: r.def.projectId, workflowRunId: r.run.id, requiredEvidence: t.requiredEvidence,
    acceptanceCriteria: [...r.def.acceptanceCriteria, ...(t.acceptanceCriteria ?? [])],
  }, 'ceo');
}

/** Done when every task is completed or cancelled and at least one completed; a failed task fails the run. */
export function tasksOutcome(r: RunCtx, ids: string[], what: string): Outcome {
  const tasks = ids.map((id) => getTask(r.ctx.db, id)).filter((t): t is Task => !!t);
  const failed = tasks.find((t) => t.status === 'failed');
  if (failed) return { status: 'failed', note: `The task "${failed.title}" failed.` };
  const finished = tasks.every((t) => t.status === 'completed' || t.status === 'cancelled');
  if (!finished) return undefined;
  if (!tasks.some((t) => t.status === 'completed')) return { status: 'failed', note: `Every ${what} was cancelled.` };
  return { status: 'completed', note: `All ${tasks.length} ${what}${tasks.length === 1 ? '' : 's'} finished.` };
}

export const title = (s: string, n = 70) => {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length > n ? `${line.slice(0, n - 1)}…` : line;
};
