import type { WorkflowDefinition, WorkflowMode, WorkflowRunStatus } from '@simployees/shared';
import type { Db } from '../db/db';

export interface Workflow {
  id: string; name: string; mode: WorkflowMode; definition: WorkflowDefinition; status: string; projectId: string | null;
  messageBudget: number; createdAt: string;
  /** Set only on demo-company rows: not real agent work. */
  simulated?: boolean;
}

export interface GauntletVerdict { reviewerId: string; verdict: 'approve' | 'changes'; note: string; at: string }

/** Per-run bookkeeping, persisted so a restart can pick it up. */
export interface RunState {
  /** The after-commit part of starting (messages, a meeting) is done. */
  launched?: boolean;
  /** Time spent running, and since when the clock runs (null while paused or ended). */
  elapsedMs: number; runningSince: string | null;
  /** Step key → task id (pipeline, swarm, engineering, custom). */
  taskIds?: Record<string, string>;
  topTaskId?: string;
  meetingId?: string;
  gauntlet?: { taskId: string; reviewers: string[]; current: number; approvals: string[]; reviewsSeen: number; verdicts: GauntletVerdict[] };
  research?: { taskIds: string[]; synthesisTaskId: string | null };
  /** Nudges per member since the last resume (`round` counts resumes). */
  swarm?: { nudges: Record<string, number>; round?: number };
}

export interface WorkflowRun {
  id: string; workflowId: string; status: WorkflowRunStatus; state: RunState; note: string | null; startedAt: string; endedAt: string | null;
  /** Set only on demo-company rows: not real agent work. */
  simulated?: boolean;
}

type Row = Record<string, any>;
export const now = () => new Date().toISOString();

const toWorkflow = (r: Row): Workflow => ({
  id: r.id, name: r.name, mode: r.mode, definition: JSON.parse(r.definition), status: r.status, projectId: r.project_id,
  messageBudget: r.message_budget, createdAt: r.created_at, ...(r.simulated ? { simulated: true } : {}),
});
const toRun = (r: Row): WorkflowRun => ({
  id: r.id, workflowId: r.workflow_id, status: r.status, state: JSON.parse(r.state), note: r.note, startedAt: r.started_at, endedAt: r.ended_at, ...(r.simulated ? { simulated: true } : {}),
});

export function insertWorkflow(db: Db, w: Workflow): void {
  db.raw.prepare('INSERT INTO workflows (id, name, mode, definition, status, project_id, message_budget, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(w.id, w.name, w.mode, JSON.stringify(w.definition), w.status, w.projectId, w.messageBudget, w.createdAt);
}

export function getWorkflow(db: Db, id: string): Workflow | undefined {
  const r = db.raw.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as Row | undefined;
  return r && toWorkflow(r);
}

export function insertRun(db: Db, r: WorkflowRun): void {
  db.raw.prepare('INSERT INTO workflow_runs (id, workflow_id, status, state, note, started_at, ended_at) VALUES (?,?,?,?,?,?,?)')
    .run(r.id, r.workflowId, r.status, JSON.stringify(r.state), r.note, r.startedAt, r.endedAt);
}

export function getRun(db: Db, id: string): WorkflowRun | undefined {
  const r = db.raw.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(id) as Row | undefined;
  return r && toRun(r);
}

export function listRuns(db: Db, status?: WorkflowRunStatus): WorkflowRun[] {
  const rows = status
    ? db.raw.prepare('SELECT * FROM workflow_runs WHERE status = ? ORDER BY started_at DESC, rowid DESC').all(status)
    : db.raw.prepare('SELECT * FROM workflow_runs ORDER BY started_at DESC, rowid DESC').all();
  return (rows as Row[]).map(toRun);
}

export function patchRun(db: Db, id: string, p: { status?: WorkflowRunStatus; state?: RunState; note?: string | null; endedAt?: string | null }): void {
  const sets: string[] = []; const args: (string | null)[] = [];
  if (p.status !== undefined) { sets.push('status = ?'); args.push(p.status); }
  if (p.state !== undefined) { sets.push('state = ?'); args.push(JSON.stringify(p.state)); }
  if (p.note !== undefined) { sets.push('note = ?'); args.push(p.note); }
  if (p.endedAt !== undefined) { sets.push('ended_at = ?'); args.push(p.endedAt); }
  if (sets.length) db.raw.prepare(`UPDATE workflow_runs SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
}

/** What a run has spent of its message budget: every activation and message it caused. */
export function budgetUsed(db: Db, runId: string): number {
  const r = db.raw.prepare(
    'SELECT (SELECT COUNT(*) FROM activations WHERE workflow_run_id = ?) + (SELECT COUNT(*) FROM messages WHERE workflow_run_id = ?) AS n',
  ).get(runId, runId) as { n: number };
  return r.n;
}

/**
 * The workflow run of the employee's running activation, if that run is still live (running or paused). A turn that
 * outlives its run (a completed run does not cancel its turns) makes ordinary work, not the ended run's.
 */
export function runningWorkflowRun(db: Db, employeeId: string): string | null {
  const r = db.raw.prepare(
    `SELECT a.workflow_run_id AS id FROM activations a JOIN workflow_runs w ON w.id = a.workflow_run_id
     WHERE a.employee_id = ? AND a.status = 'running' AND w.status IN ('running', 'paused') ORDER BY a.rowid DESC LIMIT 1`,
  ).get(employeeId) as { id: string } | undefined;
  return r?.id ?? null;
}

/** The run an activation belongs to, from what it is about. */
export function runOfRef(db: Db, refType: string | undefined, refId: string | undefined): string | null {
  const table = refType === 'task' ? 'tasks' : refType === 'meeting' ? 'meetings' : refType === 'message' ? 'messages' : null;
  if (!table || !refId) return null;
  const r = db.raw.prepare(`SELECT workflow_run_id AS id FROM ${table} WHERE id = ?`).get(refId) as { id: string | null } | undefined;
  return r?.id ?? null;
}

export function runTaskIds(db: Db, runId: string): string[] {
  return (db.raw.prepare('SELECT id FROM tasks WHERE workflow_run_id = ? ORDER BY created_at, rowid').all(runId) as Row[]).map((r) => r.id);
}

export interface Finding { id: string; title: string; body: string; createdBy: string; createdAt: string }
/** The run's own findings, nothing else. */
export function runFindings(db: Db, runId: string): Finding[] {
  return (db.raw.prepare(
    "SELECT id, title, body, created_by, created_at FROM knowledge WHERE workflow_run_id = ? AND kind = 'finding' AND deleted_at IS NULL ORDER BY created_at, rowid",
  ).all(runId) as Row[]).map((r) => ({ id: r.id, title: r.title, body: r.body, createdBy: r.created_by, createdAt: r.created_at }));
}
