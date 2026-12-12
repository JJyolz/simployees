import { existsSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { newId, type Employee } from '@simployees/shared';
import type { AppContext } from '../context';
import type { Db } from '../db/db';
import type { Activation } from '../orchestrator/sessions';
import { getProject, getTask, now, type Project } from '../tasks/repo';
import { git, gitOk } from './git';

type Row = Record<string, any>;

/** One employee's worktree of one project. `path` and `gitDir` were recorded by the server when it made it. */
export interface Workspace {
  id: string; projectId: string; employeeId: string; path: string; gitDir: string; branch: string; baseBranch: string;
  createdAt: string; removedAt: string | null;
  /** The outcome of the last approved merge of this worktree's branch. */
  lastMerge: { status: 'merged' | 'refused' | 'conflicts'; note: string; at: string } | null;
}

const toWorkspace = (r: Row): Workspace => ({
  id: r.id, projectId: r.project_id, employeeId: r.employee_id, path: r.path, gitDir: r.git_dir, branch: r.branch,
  baseBranch: r.base_branch, createdAt: r.created_at, removedAt: r.removed_at,
  lastMerge: r.last_merge_status ? { status: r.last_merge_status, note: r.last_merge_note ?? '', at: r.last_merge_at } : null,
});

export const activeWorkspace = (db: Db, projectId: string, employeeId: string): Workspace | undefined => {
  const r = db.raw.prepare('SELECT * FROM workspaces WHERE project_id = ? AND employee_id = ? AND removed_at IS NULL').get(projectId, employeeId) as Row | undefined;
  return r && toWorkspace(r);
};

export function listWorkspaces(db: Db, f: { projectId?: string; employeeId?: string } = {}): Workspace[] {
  const where = ['removed_at IS NULL']; const args: string[] = [];
  if (f.projectId) { where.push('project_id = ?'); args.push(f.projectId); }
  if (f.employeeId) { where.push('employee_id = ?'); args.push(f.employeeId); }
  return (db.raw.prepare(`SELECT * FROM workspaces WHERE ${where.join(' AND ')} ORDER BY created_at, rowid`).all(...args) as Row[]).map(toWorkspace);
}

export const isMember = (p: Project, employeeId: string) => p.members.some((m) => m.employeeId === employeeId);

/** A project agents can work on in a worktree: code, active, connected. */
export const isCodeProject = (p: Project | undefined): p is Project & { repoPath: string } =>
  !!p && p.kind === 'code' && p.status === 'active' && !!p.repoPath;

/** The project an activation works for, when it is a connected code project the employee is a member of. */
export function projectForActivation(ctx: AppContext, employee: Employee, act: Pick<Activation, 'refType' | 'refId'> | undefined): (Project & { repoPath: string }) | undefined {
  if (act?.refType !== 'task' || !act.refId) return undefined;
  const task = getTask(ctx.db, act.refId);
  const p = task?.projectId ? getProject(ctx.db, task.projectId) : undefined;
  return isCodeProject(p) && isMember(p, employee.id) ? p : undefined;
}

/** The worktree an activation runs in, if it has one already (created by the scheduler before the turn). */
export function workspaceForActivation(ctx: AppContext, employee: Employee, act: Pick<Activation, 'refType' | 'refId'> | undefined): Workspace | undefined {
  const p = projectForActivation(ctx, employee, act);
  const ws = p && activeWorkspace(ctx.db, p.id, employee.id);
  return ws && existsSync(ws.path) ? ws : undefined;
}

export function inside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The employee's own active worktree that contains `dir` (the worktree root or a folder in it). */
export function ownWorktreeContaining(db: Db, employeeId: string, dir: string): Workspace | undefined {
  return listWorkspaces(db, { employeeId }).find((w) => inside(w.path.toLowerCase(), dir.toLowerCase()));
}

/** Environment that pins git to the worktree's real admin dir, whatever `.git` in the worktree says. */
export const pinnedEnv = (ws: Workspace): Record<string, string> => ({
  GIT_DIR: ws.gitDir, GIT_WORK_TREE: ws.path, GIT_CEILING_DIRECTORIES: dirname(ws.path),
});

export function branchFor(employee: Employee): string {
  const slug = employee.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'agent';
  return `simployees/${slug}-${employee.id.slice(-6).toLowerCase()}`;
}

/**
 * Creates `<dataDir>/worktrees/<projectId>/<employeeId>` on branch `simployees/<slug>` (from the base branch, or the
 * existing branch when an earlier worktree was removed) and records its real admin dir. Hooks are off.
 */
export async function createWorktree(ctx: AppContext, project: Project & { repoPath: string }, employee: Employee): Promise<Workspace> {
  const repo = project.repoPath;
  const path = join(ctx.dataDir, 'worktrees', project.id, employee.id);
  await git(['worktree', 'prune'], repo);
  if (existsSync(path) && readdirSync(path).length) throw new Error(`the folder ${path} already exists and is not empty`);
  mkdirSync(dirname(path), { recursive: true });
  let branch = branchFor(employee);
  let exists = (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo)).code === 0;
  if (!exists) {
    // an employee's branch made before the product was renamed keeps their earlier work
    const old = branch.replace(/^simployees\//, 'nexus/');
    if ((await git(['rev-parse', '--verify', '--quiet', `refs/heads/${old}`], repo)).code === 0) { branch = old; exists = true; }
  }
  await gitOk(['worktree', 'add', ...(exists ? [path, branch] : ['-b', branch, path, project.defaultBranch])], repo);
  const real = realpathSync.native(path);
  // read once, right after git itself wrote the gitfile, and checked to be inside the repository's own git dir
  const gitDir = resolve((await gitOk(['rev-parse', '--absolute-git-dir'], real)).trim());
  const common = resolve((await gitOk(['rev-parse', '--path-format=absolute', '--git-common-dir'], repo)).trim());
  if (!inside(join(common, 'worktrees').toLowerCase(), gitDir.toLowerCase()) || gitDir.toLowerCase() === join(common, 'worktrees').toLowerCase()) {
    await git(['worktree', 'remove', '--force', real], repo);
    throw new Error('the new worktree does not point into the repository\'s git dir');
  }
  const ws: Workspace = {
    id: newId('ws'), projectId: project.id, employeeId: employee.id, path: real, gitDir: realpathSync.native(gitDir), branch,
    baseBranch: project.defaultBranch, createdAt: now(), removedAt: null, lastMerge: null,
  };
  ctx.db.raw.prepare(
    'INSERT INTO workspaces (id, project_id, employee_id, path, git_dir, branch, base_branch, created_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(ws.id, ws.projectId, ws.employeeId, ws.path, ws.gitDir, ws.branch, ws.baseBranch, ws.createdAt);
  return ws;
}

/** Uncommitted (or untracked) files in the worktree, read with git pinned to its admin dir. */
export async function worktreeStatus(ws: Workspace): Promise<string> {
  return (await gitOk(['status', '--porcelain'], ws.path, { env: pinnedEnv(ws) })).trim();
}

/** Removes a worktree only when it has no uncommitted work; the branch (with its commits) stays. */
export async function removeWorktree(ctx: AppContext, ws: Workspace): Promise<{ removed: boolean; reason?: string }> {
  const project = getProject(ctx.db, ws.projectId);
  const mark = () => ctx.db.raw.prepare('UPDATE workspaces SET removed_at = ? WHERE id = ?').run(now(), ws.id);
  if (!existsSync(ws.path)) {
    if (project?.repoPath) await git(['worktree', 'prune'], project.repoPath);
    mark();
    return { removed: true };
  }
  let dirty: string;
  try {
    dirty = await worktreeStatus(ws);
  } catch (e) {
    return { removed: false, reason: `could not read its status: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (dirty) return { removed: false, reason: 'it has uncommitted changes; kept so no work is lost' };
  if (!project?.repoPath) return { removed: false, reason: 'the project has no repository' };
  const r = await git(['worktree', 'remove', ws.path], project.repoPath);
  if (r.code !== 0) return { removed: false, reason: (r.stderr || r.stdout).trim().slice(0, 300) };
  mark();
  return { removed: true };
}
