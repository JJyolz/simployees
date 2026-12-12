import type { Priority, TaskStatus } from '@simployees/shared';
import type { Db } from '../db/db';

type Row = Record<string, any>;
export const now = () => new Date().toISOString();

/**
 * Whether a test run's output says it ran no tests (node:test "ℹ tests 0", TAP "# tests 0", Jest/Vitest "No test
 * files found"). Found live: `node --test` with no test files exits 0, and a stub was verified.
 */
export const ranNoTests = (output: string) => /(^|\n)\s*(ℹ|#) tests 0\b|No test files found|no tests? (were )?found/i.test(output);

export type EvidenceKind = 'file_change' | 'test_result' | 'artifact' | 'review' | 'note';
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ['file_change', 'test_result', 'artifact', 'review', 'note'];

export interface Task {
  id: string; projectId: string | null; parentId: string | null; title: string; description: string;
  acceptanceCriteria: string[]; status: TaskStatus; priority: Priority; assigneeId: string | null;
  reviewerId: string | null; createdBy: string; requiresApproval: boolean; dueAt: string | null;
  budgetUsd: number | null; assignSeq: number; blockedByDeps: boolean; createdAt: string; updatedAt: string;
  /** Set only on demo-company rows: not real agent work. */
  simulated?: boolean;
}
export interface Evidence { id: string; taskId: string; kind: EvidenceKind; summary: string; data: unknown; createdBy: string; createdAt: string }
export interface HistoryEntry { id: number; taskId: string; actor: string; fromStatus: TaskStatus | null; toStatus: TaskStatus; note: string; ts: string }
export interface Project {
  id: string; name: string; description: string; objective: string; kind: 'code' | 'general'; repoPath: string | null;
  defaultBranch: string; testCommand: string | null; status: 'active' | 'archived'; createdAt: string; archivedAt: string | null;
  /** Display only; Simployees never pushes or fetches. */
  remoteUrl: string | null;
  /** Merges into these branches need the CEO (every merge does). */
  protectedBranches: string[];
  members: { employeeId: string; role: string }[];
}

const toTask = (r: Row): Task => ({
  id: r.id, projectId: r.project_id, parentId: r.parent_id, title: r.title, description: r.description,
  acceptanceCriteria: JSON.parse(r.acceptance_criteria), status: r.status, priority: r.priority,
  assigneeId: r.assignee_id, reviewerId: r.reviewer_id, createdBy: r.created_by, requiresApproval: r.requires_approval === 1,
  dueAt: r.due_at, budgetUsd: r.budget_usd, assignSeq: r.assign_seq, blockedByDeps: r.blocked_by_deps === 1, createdAt: r.created_at, updatedAt: r.updated_at,
  ...(r.simulated ? { simulated: true } : {}),
});

export const getTask = (db: Db, id: string): Task | undefined => {
  const r = db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;
  return r && toTask(r);
};

export function listTasks(db: Db, f: { projectId?: string; assigneeId?: string; status?: string } = {}): Task[] {
  const where: string[] = []; const args: string[] = [];
  if (f.projectId) { where.push('project_id = ?'); args.push(f.projectId); }
  if (f.assigneeId) { where.push('assignee_id = ?'); args.push(f.assigneeId); }
  if (f.status) { where.push('status = ?'); args.push(f.status); }
  const sql = `SELECT * FROM tasks ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, rowid DESC`;
  return (db.raw.prepare(sql).all(...args) as Row[]).map(toTask);
}

export function insertTask(db: Db, t: Task): void {
  db.raw.prepare(
    `INSERT INTO tasks (id, project_id, parent_id, title, description, acceptance_criteria, status, priority, assignee_id,
       reviewer_id, created_by, requires_approval, due_at, budget_usd, assign_seq, blocked_by_deps, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(t.id, t.projectId, t.parentId, t.title, t.description, JSON.stringify(t.acceptanceCriteria), t.status, t.priority,
    t.assigneeId, t.reviewerId, t.createdBy, t.requiresApproval ? 1 : 0, t.dueAt, t.budgetUsd, t.assignSeq, t.blockedByDeps ? 1 : 0, t.createdAt, t.updatedAt);
}

const COLS: Record<string, string> = {
  title: 'title', description: 'description', priority: 'priority', status: 'status', assigneeId: 'assignee_id',
  reviewerId: 'reviewer_id', dueAt: 'due_at', budgetUsd: 'budget_usd', assignSeq: 'assign_seq', projectId: 'project_id',
};

export function patchTask(db: Db, id: string, p: Record<string, unknown>): void {
  const sets: string[] = ['updated_at = ?']; const args: unknown[] = [now()];
  for (const [k, v] of Object.entries(p)) {
    if (k === 'acceptanceCriteria') { sets.push('acceptance_criteria = ?'); args.push(JSON.stringify(v)); }
    else if (k === 'requiresApproval') { sets.push('requires_approval = ?'); args.push(v ? 1 : 0); }
    else if (k === 'blockedByDeps') { sets.push('blocked_by_deps = ?'); args.push(v ? 1 : 0); }
    else if (COLS[k]) { sets.push(`${COLS[k]} = ?`); args.push(v ?? null); }
  }
  db.raw.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...(args as any[]), id);
}

export function addHistory(db: Db, taskId: string, actor: string, from: TaskStatus | null, to: TaskStatus, note = ''): void {
  db.raw.prepare('INSERT INTO task_history (task_id, actor, from_status, to_status, note, ts) VALUES (?,?,?,?,?,?)')
    .run(taskId, actor, from, to, note, now());
}

export const listHistory = (db: Db, taskId: string): HistoryEntry[] =>
  (db.raw.prepare('SELECT * FROM task_history WHERE task_id = ? ORDER BY id').all(taskId) as Row[]).map((r) => ({
    id: r.id, taskId: r.task_id, actor: r.actor, fromStatus: r.from_status, toStatus: r.to_status, note: r.note, ts: r.ts,
  }));

export function addEvidence(db: Db, taskId: string, kind: EvidenceKind, summary: string, data: unknown, by: string): void {
  db.raw.prepare('INSERT INTO task_evidence (id, task_id, kind, summary, data, created_by, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(`evd_${globalThis.crypto.randomUUID()}`, taskId, kind, summary, JSON.stringify(data ?? {}), by, now());
}

export const listEvidence = (db: Db, taskId: string): Evidence[] =>
  (db.raw.prepare('SELECT * FROM task_evidence WHERE task_id = ? ORDER BY rowid').all(taskId) as Row[]).map((r) => ({
    id: r.id, taskId: r.task_id, kind: r.kind, summary: r.summary, data: JSON.parse(r.data), createdBy: r.created_by, createdAt: r.created_at,
  }));

export const depsOf = (db: Db, taskId: string): string[] =>
  (db.raw.prepare('SELECT depends_on_id FROM task_deps WHERE task_id = ?').all(taskId) as Row[]).map((r) => r.depends_on_id);

export const dependentsOf = (db: Db, taskId: string): string[] =>
  (db.raw.prepare('SELECT task_id FROM task_deps WHERE depends_on_id = ?').all(taskId) as Row[]).map((r) => r.task_id);

/** Dependencies that still hold a task back: anything not completed or cancelled (a failed one keeps it blocked). */
export const unfinishedDeps = (db: Db, taskId: string): Task[] =>
  (db.raw.prepare(
    `SELECT t.* FROM task_deps d JOIN tasks t ON t.id = d.depends_on_id WHERE d.task_id = ? AND t.status NOT IN ('completed', 'cancelled')`,
  ).all(taskId) as Row[]).map(toTask);

export const openCount = (db: Db, employeeId: string, statuses: readonly string[]): number =>
  (db.raw.prepare(
    `SELECT COUNT(*) AS n FROM tasks WHERE assignee_id = ? AND status IN (${statuses.map(() => '?').join(',')})`,
  ).get(employeeId, ...statuses) as { n: number }).n;

// ---- projects
const toProject = (db: Db, r: Row): Project => ({
  id: r.id, name: r.name, description: r.description, objective: r.objective, kind: r.kind, repoPath: r.repo_path,
  defaultBranch: r.default_branch, testCommand: r.test_command, status: r.status, createdAt: r.created_at, archivedAt: r.archived_at,
  remoteUrl: r.remote_url ?? null, protectedBranches: JSON.parse(r.protected_branches ?? '[]'),
  members: (db.raw.prepare('SELECT employee_id, role FROM project_members WHERE project_id = ? ORDER BY rowid').all(r.id) as Row[])
    .map((m) => ({ employeeId: m.employee_id, role: m.role })),
});

export const getProject = (db: Db, id: string): Project | undefined => {
  const r = db.raw.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
  return r && toProject(db, r);
};

export const listProjects = (db: Db): Project[] =>
  (db.raw.prepare('SELECT * FROM projects ORDER BY created_at, rowid').all() as Row[]).map((r) => toProject(db, r));

export interface TaskCommit { taskId: string; sha: string; projectId: string; employeeId: string; branch: string; createdAt: string }

/** Commits the server made (commit_work) on the task's dependencies, oldest first. */
export function dependencyCommits(db: Db, taskId: string): TaskCommit[] {
  const deps = depsOf(db, taskId);
  if (!deps.length) return [];
  return (db.raw.prepare(
    `SELECT * FROM task_commits WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid`,
  ).all(JSON.stringify(deps)) as Row[]).map((r) => ({
    taskId: r.task_id, sha: r.sha, projectId: r.project_id, employeeId: r.employee_id, branch: r.branch, createdAt: r.created_at,
  }));
}
