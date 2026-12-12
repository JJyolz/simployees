import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { newId, type Employee } from '@simployees/shared';
import { ApiError, invalid, notFound } from '../api/errors';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import type { Activation } from '../orchestrator/sessions';
import { getEmployee } from '../org/repo';
import type { Approval } from '../security/approvals';
import { addEvidence, dependencyCommits, getProject, getTask, listTasks, now, type Project } from '../tasks/repo';
import { gitSafety } from '../tools/workspace/command';
import { ToolError } from '../tools/registry';
import { BRANCH_RE, git, gitOk } from './git';
import {
  activeWorkspace, createWorktree, inside, isCodeProject, isMember, listWorkspaces, pinnedEnv, projectForActivation,
  removeWorktree, worktreeStatus, type Workspace,
} from './worktrees';

/** The product's old name: git refs and commit authors made before the rename still belong to Simployees. */
const LEGACY = 'nexus';

const conflict = (msg: string) => new ApiError(409, 'conflict', msg);
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(\..*)?$/i;
export const DIFF_MAX_CHARS = 512 * 1024;
const TEST_OUTPUT_CHARS = 64 * 1024;
const TEST_SCRIPT_FILES = ['package.json', 'pyproject.toml', 'pytest.ini'];
const EVIDENCE_OUTPUT_CHARS = 4000;
// the author of merges and snapshots; the e-mail keeps the old domain so history and tools that match it keep working
const SIMPLOYEES_IDENTITY = ['-c', 'user.name=Simployees', '-c', 'user.email=simployees@local'];
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const lines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

export interface TestRun {
  id: string; projectId: string; employeeId: string; taskId: string | null; command: string; exitCode: number | null;
  output: string; startedAt: string; endedAt: string | null;
}
export interface Commit { sha: string; author: string; date: string; subject: string }
export interface MergeOutcome { ok: boolean; status: 'merged' | 'refused' | 'conflicts'; note: string; sha?: string }
export interface CleanupReport { removed: string[]; kept: { employeeId: string; path: string; reason: string }[] }

type Row = Record<string, any>;
const toTestRun = (r: Row): TestRun => ({
  id: r.id, projectId: r.project_id, employeeId: r.employee_id, taskId: r.task_id, command: r.command, exitCode: r.exit_code,
  output: r.output, startedAt: r.started_at, endedAt: r.ended_at,
});

/** `https://github.com/o/r` for a GitHub origin; other remotes without credentials; display only. */
export function displayRemote(url: string): string {
  const u = url.trim();
  const gh = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(u);
  if (gh) return `https://github.com/${gh[1]}/${gh[2]}`;
  return u.replace(/^(\w+:\/\/)[^@/]+@/, '$1');
}

/** `npm test` for a package.json with a test script; `pytest` for pyproject.toml or pytest.ini; else null. */
export function guessTestCommand(dir: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
    if (typeof pkg.scripts?.test === 'string') return 'npm test';
  } catch {
    // no package.json, or not JSON
  }
  if (existsSync(join(dir, 'pyproject.toml')) || existsSync(join(dir, 'pytest.ini'))) return 'pytest';
  return null;
}

/**
 * Connected repositories, per-employee worktrees, diffs, history, test runs and CEO-approved merges.
 * The server's own git work on the CEO's repository (connect, worktree add/remove, diff, history, merge) is the
 * CEO's action: it uses the user's normal git config, except that automated steps (worktree add, merge) force
 * hooks off and signing off. Agent git (run_command, commit_work) is pinned and hardened by `gitSafety`.
 * Nothing here pushes, fetches or touches remotes.
 */
export class GitService {
  private locks = new Map<string, Promise<unknown>>();
  private pending = new Set<Promise<unknown>>();

  constructor(private ctx: AppContext) {
    ctx.bus.subscribe((e) => {
      if (e.type === 'employee.archived' && e.employeeId) this.track(this.removeEmployeeWorktrees(e.employeeId));
    });
  }

  private get db() { return this.ctx.db; }

  /** Runs fn after any earlier fn with the same key has finished. */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tail = next.catch(() => undefined);
    this.locks.set(key, tail);
    void tail.then(() => { if (this.locks.get(key) === tail) this.locks.delete(key); });
    return next;
  }

  private track(p: Promise<unknown>): void {
    const q = p.catch(() => undefined).finally(() => this.pending.delete(q));
    this.pending.add(q);
  }

  /** Resolves when background worktree clean-ups have finished (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  private project(id: string): Project {
    const p = getProject(this.db, id);
    if (!p) throw notFound('project');
    return p;
  }

  private codeProject(id: string): Project & { repoPath: string } {
    const p = this.project(id);
    if (p.status !== 'active') throw conflict('The project is archived.');
    if (!isCodeProject(p)) throw conflict('The project has no connected repository.');
    return p;
  }

  private workspace(projectId: string, employeeId: string): Workspace {
    const ws = activeWorkspace(this.db, projectId, employeeId);
    if (!ws) throw notFound('worktree');
    return ws;
  }

  // ---- connect ---------------------------------------------------------------------------

  /** The CEO connects a local repository to a project. */
  async connect(projectId: string, path: string): Promise<Project> {
    const p = this.project(projectId);
    if (p.status !== 'active') throw conflict('The project is archived.');
    if (typeof path !== 'string' || path.includes('\0') || /^[\\/]{2}/.test(path) || !isAbsolute(path)
      || (process.platform === 'win32' && !/^[a-zA-Z]:[\\/]/.test(path))) {
      throw invalid('Give the full path of a local folder, like C:\\code\\my-app (network and device paths are not allowed).');
    }
    if (resolve(path).split(/[\\/]+/).slice(1).some((s) => DEVICE.test(s) || s.includes(':'))) throw invalid('That path names a device.');
    if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw invalid('That folder does not exist.');
    const top = await git(['rev-parse', '--show-toplevel'], path);
    if (top.code !== 0 || !top.stdout.trim()) throw invalid('That folder is not inside a git repository with a working tree.');
    const repo = realpathSync.native(resolve(top.stdout.trim()));
    const data = realpathSync.native(this.ctx.dataDir);
    if (inside(data.toLowerCase(), repo.toLowerCase())) throw invalid('A repository inside the Simployees data folder cannot be connected.');
    if (inside(repo.toLowerCase(), data.toLowerCase())) {
      throw invalid('That repository contains the Simployees data folder (it is the Simployees folder itself, or holds it). Connect a different repository.');
    }
    if (p.repoPath && p.repoPath.toLowerCase() !== repo.toLowerCase() && listWorkspaces(this.db, { projectId }).length) {
      throw conflict('This project already has worktrees in another repository. Archive the project (or remove its worktrees) before connecting a different repository.');
    }
    const other = (this.db.raw.prepare("SELECT id, name, repo_path FROM projects WHERE id != ? AND status = 'active' AND repo_path IS NOT NULL").all(projectId) as Row[])
      .find((r) => String(r.repo_path).toLowerCase() === repo.toLowerCase());
    if (other) throw conflict(`That repository is already connected to the project "${other.name}".`);
    const head = await git(['symbolic-ref', '--short', '-q', 'HEAD'], repo);
    const defaultBranch = head.stdout.trim();
    if (head.code !== 0 || !BRANCH_RE.test(defaultBranch)) throw invalid('The repository has no branch checked out (detached HEAD). Check out its main branch first.');
    const origin = await git(['remote', 'get-url', 'origin'], repo);
    const remoteUrl = origin.code === 0 && origin.stdout.trim() ? displayRemote(origin.stdout) : null;
    const testCommand = p.testCommand ?? guessTestCommand(repo);
    const protectedBranches = p.protectedBranches.length && p.repoPath ? p.protectedBranches : [defaultBranch];
    this.db.tx(() => {
      this.db.raw.prepare(
        "UPDATE projects SET kind = 'code', repo_path = ?, default_branch = ?, remote_url = ?, test_command = ?, protected_branches = ? WHERE id = ?",
      ).run(repo, defaultBranch, remoteUrl, testCommand, JSON.stringify(protectedBranches), projectId);
      audit(this.db, 'ceo', 'project.connect', projectId, { repoPath: repo, defaultBranch });
    });
    this.ctx.bus.emit({ type: 'system.notice', payload: { scope: 'project', projectId, message: `Connected ${repo}` } });
    return this.project(projectId);
  }

  // ---- worktrees -------------------------------------------------------------------------

  /** One worktree per employee per project, reused across tasks; two employees never share one. */
  ensureWorktree(projectId: string, employeeId: string): Promise<Workspace> {
    return this.serial(`wt:${projectId}:${employeeId}`, async () => {
      const p = this.codeProject(projectId);
      const emp = getEmployee(this.db, employeeId);
      if (!emp || emp.status === 'archived') throw invalid('That employee does not exist or is archived.');
      if (!isMember(p, employeeId)) throw conflict(`${emp.name} is not a member of ${p.name}.`);
      const cur = activeWorkspace(this.db, projectId, employeeId);
      if (cur && existsSync(cur.path) && existsSync(cur.gitDir)) return cur;
      if (cur) this.db.raw.prepare('UPDATE workspaces SET removed_at = ? WHERE id = ?').run(now(), cur.id);
      const ws = await this.serial(`repo:${p.id}`, () => createWorktree(this.ctx, p, emp));
      audit(this.db, 'ceo', 'worktree.create', ws.id, { projectId, employeeId, branch: ws.branch });
      return ws;
    });
  }

  /**
   * Called by the scheduler before a turn: a project task gets its worktree first. Returns undefined (no await,
   * so the turn starts in the same tick as before) when the activation is not for a code project.
   */
  prepareForActivation(employee: Employee, act: Pick<Activation, 'refType' | 'refId'>): Promise<Workspace> | undefined {
    const p = projectForActivation(this.ctx, employee, act);
    return p ? this.ensureWorktree(p.id, employee.id) : undefined;
  }

  async listWorktrees(projectId: string): Promise<(Workspace & { ahead: number | null; dirty: boolean | null })[]> {
    const p = this.project(projectId);
    return Promise.all(listWorkspaces(this.db, { projectId }).map(async (ws) => {
      let ahead: number | null = null; let dirty: boolean | null = null;
      if (p.repoPath && existsSync(ws.path)) {
        const r = await git(['rev-list', '--count', `refs/heads/${ws.baseBranch}..refs/heads/${ws.branch}`], p.repoPath);
        ahead = r.code === 0 ? Number(r.stdout.trim()) : null;
        dirty = await worktreeStatus(ws).then((s) => !!s, () => null);
      }
      return { ...ws, ahead, dirty };
    }));
  }

  private async cleanup(list: Workspace[]): Promise<CleanupReport> {
    const report: CleanupReport = { removed: [], kept: [] };
    for (const ws of list) {
      const r = await this.serial(`repo:${ws.projectId}`, () => removeWorktree(this.ctx, ws)).catch((e) => ({ removed: false, reason: errMsg(e) }));
      if (r.removed) report.removed.push(ws.employeeId);
      else report.kept.push({ employeeId: ws.employeeId, path: ws.path, reason: r.reason ?? 'not removed' });
    }
    if (report.kept.length) {
      this.ctx.bus.emit({
        type: 'system.notice',
        payload: { scope: 'worktrees', message: `Kept ${report.kept.length} worktree(s) with uncommitted work: ${report.kept.map((k) => k.path).join(', ')}`, kept: report.kept },
      });
    }
    return report;
  }

  removeProjectWorktrees(projectId: string): Promise<CleanupReport> {
    return this.cleanup(listWorkspaces(this.db, { projectId }));
  }

  removeEmployeeWorktrees(employeeId: string): Promise<CleanupReport> {
    return this.cleanup(listWorkspaces(this.db, { employeeId }));
  }

  // ---- diff and history --------------------------------------------------------------------

  /** `base...branch` plus uncommitted and untracked work in the worktree; text only, size-capped. */
  async diff(projectId: string, employeeId: string): Promise<{ branch: string; base: string; diff: string; stat: string; tooLarge: boolean }> {
    const p = this.codeProject(projectId);
    const ws = this.workspace(projectId, employeeId);
    const flags = ['diff', '--no-ext-diff', '--no-textconv', '--no-color'];
    const range = `refs/heads/${ws.baseBranch}...refs/heads/${ws.branch}`;
    const committed = await git([...flags, range, '--'], p.repoPath, { maxBytes: DIFF_MAX_CHARS + 1 });
    const env = { env: pinnedEnv(ws), maxBytes: DIFF_MAX_CHARS + 1 };
    const uncommitted = await git([...flags, 'HEAD', '--'], ws.path, env);
    const untracked = lines((await git(['ls-files', '--others', '--exclude-standard'], ws.path, env)).stdout);
    const stat = (await git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--stat', range, '--'], p.repoPath)).stdout.trim();
    const parts = [
      committed.stdout.trim() ? `# Committed on ${ws.branch} (not yet in ${ws.baseBranch})\n${committed.stdout}` : '',
      uncommitted.stdout.trim() ? `# Uncommitted changes in the worktree\n${uncommitted.stdout}` : '',
      untracked.length ? `# New files not yet committed\n${untracked.map((f) => `new file: ${f}`).join('\n')}\n` : '',
    ].filter(Boolean);
    const text = parts.join('\n');
    const tooLarge = committed.truncated || uncommitted.truncated || text.length > DIFF_MAX_CHARS;
    return { branch: ws.branch, base: ws.baseBranch, diff: tooLarge ? '' : text, stat, tooLarge };
  }

  /**
   * P0-D: undo an employee's uncommitted edits in their worktree, without losing them. Every change (new files too) is
   * first saved in a backup commit made through a temporary index, so neither the worktree nor its index is touched
   * while saving; the commit is kept under `refs/simployees/backups/<employee>/<time>`. Only then are tracked files restored
   * to the branch's last commit and new files removed (ignored files are left alone). The employee's commits, other
   * worktrees and the person's own checkout are never touched. Refused while the employee is in a turn.
   * Recover with `git show <sha>:<path>` or `git checkout <sha> -- <path>`; delete the ref with `git update-ref -d`.
   */
  async restoreWorktree(projectId: string, employeeId: string): Promise<{ backupRef: string | null; sha: string | null; files: string[] }> {
    this.codeProject(projectId);
    const ws = this.workspace(projectId, employeeId);
    const busy = this.db.raw.prepare("SELECT 1 FROM activations WHERE employee_id = ? AND status = 'running'").get(employeeId);
    if (busy) throw conflict('This employee is working right now. Stop them first, then restore their worktree.');
    const env = { env: pinnedEnv(ws) };
    const files = lines(await gitOk(['status', '--porcelain', '--untracked-files=all'], ws.path, env));
    if (!files.length) return { backupRef: null, sha: null, files: [] };
    const sha = await this.captureWorktree(ws, `Simployees backup of ${ws.branch} before restore`);
    const backupRef = `refs/simployees/backups/${employeeId}/${Date.now()}`;
    await gitOk(['update-ref', backupRef, sha], ws.path, env);
    await gitOk(['restore', '--source=HEAD', '--staged', '--worktree', '--', '.'], ws.path, env);
    await gitOk(['clean', '-f', '-d', '--', '.'], ws.path, env);
    audit(this.db, 'ceo', 'worktree.restore', employeeId, { projectId, branch: ws.branch, backupRef, sha, files: files.slice(0, 200) });
    return { backupRef, sha, files };
  }

  /**
   * A commit holding the worktree exactly as it is (new files too, ignored files not), made through a temporary index,
   * so neither the worktree nor its index changes. A clean worktree is its HEAD.
   */
  private async captureWorktree(ws: Workspace, message: string): Promise<string> {
    const env = { env: pinnedEnv(ws) };
    if (!(await gitOk(['status', '--porcelain', '--untracked-files=all'], ws.path, env)).trim()) {
      return (await gitOk(['rev-parse', 'HEAD'], ws.path, env)).trim();
    }
    const tmp = join(this.ctx.dataDir, 'tmp');
    mkdirSync(tmp, { recursive: true });
    const index = join(tmp, `capture-${randomUUID()}.index`);
    try {
      const withIndex = { env: { ...pinnedEnv(ws), GIT_INDEX_FILE: index } };
      await gitOk(['read-tree', 'HEAD'], ws.path, withIndex);
      await gitOk(['add', '-A', '--', '.'], ws.path, withIndex);
      const tree = (await gitOk(['write-tree'], ws.path, withIndex)).trim();
      return (await gitOk([...SIMPLOYEES_IDENTITY, 'commit-tree', tree, '-p', 'HEAD', '-m', message], ws.path, env)).trim();
    } finally {
      rmSync(index, { force: true });
    }
  }

  /**
   * P0: called before every turn in a project worktree. Keeps the worktree's state under
   * `refs/simployees/snapshots/<employee>/<ms>` (skipped when nothing changed since the last one; the newest 50 are kept).
   * A failure stops the turn: the scheduler fails closed.
   */
  async snapshotTurn(ws: Workspace): Promise<string> {
    const sha = await this.captureWorktree(ws, `Simployees snapshot of ${ws.branch} before a turn`);
    const env = { env: pinnedEnv(ws) };
    const turns = (await this.listSnapshotRefs(ws)).filter((s) => s.kind === 'turn');
    if (turns[0]?.sha !== sha) await gitOk(['update-ref', `refs/simployees/snapshots/${ws.employeeId}/${Date.now()}`, sha], ws.path, env);
    for (const old of turns.slice(49)) await gitOk(['update-ref', '-d', old.ref], ws.path, env);
    return sha;
  }

  /**
   * Found live (Claude CLI trial run 2): a reviewer's worktree was made before the implementation was merged, and
   * nothing ever brought the merged work into it, so the review could not see what it reviewed. Before a turn, a clean
   * worktree whose branch is only behind the base branch is fast-forwarded to it. A branch with its own commits, or
   * with uncommitted changes, is never touched.
   */
  async catchUpWithBase(ws: Workspace): Promise<boolean> {
    const p = getProject(this.db, ws.projectId);
    if (!p?.repoPath || !BRANCH_RE.test(p.defaultBranch) || p.defaultBranch !== ws.baseBranch) return false;
    const env = { env: pinnedEnv(ws) };
    const branch = await git(['symbolic-ref', '-q', 'HEAD'], ws.path, env);
    if (branch.code !== 0 || branch.stdout.trim() !== `refs/heads/${ws.branch}`) {
      throw conflict('The employee worktree is on a different branch. Restore its assigned branch before continuing.');
    }
    if ((await gitOk(['status', '--porcelain', '--untracked-files=all'], ws.path, env)).trim()) return false;
    const base = (await gitOk(['rev-parse', '--verify', `refs/heads/${ws.baseBranch}`], ws.path, env)).trim();
    const head = (await gitOk(['rev-parse', '--verify', 'HEAD'], ws.path, env)).trim();
    if (head === base || (await git(['merge-base', '--is-ancestor', head, base], ws.path, env)).code !== 0) return false;
    // Ignored local files are absent from snapshots. A colliding update must stop the turn.
    await gitOk(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', '--quiet', base], ws.path, env);
    this.ctx.bus.emit({ type: 'system.notice', employeeId: ws.employeeId, payload: { level: 'info', scope: 'git', message: `${ws.branch} was brought up to date with ${p.defaultBranch} before the turn.` } });
    return true;
  }

  private async listSnapshotRefs(ws: Workspace): Promise<{ ref: string; sha: string; kind: 'turn' | 'backup'; at: string }[]> {
    const out = await gitOk(['for-each-ref', '--format=%(refname) %(objectname)', `refs/simployees/snapshots/${ws.employeeId}/`, `refs/simployees/backups/${ws.employeeId}/`,
      // snapshots and backups made before the product was renamed
      `refs/${LEGACY}/snapshots/${ws.employeeId}/`, `refs/${LEGACY}/backups/${ws.employeeId}/`], ws.path, { env: pinnedEnv(ws) });
    return lines(out).map((l) => {
      const [ref, sha] = l.split(' ') as [string, string];
      const ms = Number(ref.split('/').pop());
      return { ref, sha, kind: ref.includes('/snapshots/') ? 'turn' as const : 'backup' as const, at: new Date(Number.isFinite(ms) ? ms : 0).toISOString() };
    }).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.ref.localeCompare(a.ref)));
  }

  /** P0: an employee's worktree snapshots (before each turn) and backups (before a restore or rollback), newest first. */
  async snapshots(projectId: string, employeeId: string) {
    this.codeProject(projectId);
    return (await this.listSnapshotRefs(this.workspace(projectId, employeeId))).slice(0, 100);
  }

  /**
   * P0: guarded rollback. Only one of this employee's own snapshots or backups; refused while they are in a turn. The
   * current state is kept first (a backup ref), then the worktree's files become exactly the snapshot's. The branch
   * does not move, so the employee's commits stay; other worktrees and the person's checkout are never touched.
   */
  async rollback(projectId: string, employeeId: string, sha: string): Promise<{ restoredTo: string; backupRef: string; backupSha: string }> {
    this.codeProject(projectId);
    if (!/^[0-9a-f]{40,64}$/.test(sha)) throw invalid('sha must be a full commit id of one of this employee\'s snapshots.');
    const ws = this.workspace(projectId, employeeId);
    if (!(await this.listSnapshotRefs(ws)).some((s) => s.sha === sha)) throw notFound('snapshot');
    const busy = this.db.raw.prepare("SELECT 1 FROM activations WHERE employee_id = ? AND status = 'running'").get(employeeId);
    if (busy) throw conflict('This employee is working right now. Stop them first, then roll back their worktree.');
    const env = { env: pinnedEnv(ws) };
    const backupSha = await this.captureWorktree(ws, `Simployees backup of ${ws.branch} before rollback`);
    const backupRef = `refs/simployees/backups/${employeeId}/${Date.now()}`;
    await gitOk(['update-ref', backupRef, backupSha], ws.path, env);
    await gitOk(['restore', `--source=${sha}`, '--staged', '--worktree', '--', '.'], ws.path, env);
    await gitOk(['clean', '-f', '-d', '--', '.'], ws.path, env);
    await gitOk(['reset', '-q'], ws.path, env); // the index back to HEAD: the restored files are uncommitted changes
    audit(this.db, 'ceo', 'worktree.rollback', employeeId, { projectId, branch: ws.branch, restoredTo: sha, backupRef, backupSha });
    return { restoredTo: sha, backupRef, backupSha };
  }

  /** The last 50 commits on the default branch or a branch of one of this project's worktrees. */
  async history(projectId: string, branch?: string): Promise<Commit[]> {
    const p = this.codeProject(projectId);
    const b = branch ?? p.defaultBranch;
    const known = new Set([p.defaultBranch, ...(this.db.raw.prepare('SELECT branch FROM workspaces WHERE project_id = ?').all(projectId) as Row[]).map((r) => r.branch)]);
    if (!BRANCH_RE.test(b) || !known.has(b)) throw invalid('Unknown branch for this project.');
    const out = await gitOk(['log', '--max-count=50', '--format=%H%x1f%an%x1f%aI%x1f%s', `refs/heads/${b}`, '--'], p.repoPath);
    return lines(out).map((l) => {
      const [sha, author, date, subject] = l.split('\x1f');
      return { sha: sha!, author: author!, date: date!, subject: subject ?? '' };
    });
  }

  // ---- agent work ---------------------------------------------------------------------------

  /** commit_work: every change in the worktree, committed with the employee's identity, hooks and signing off. */
  async commitAll(ws: Workspace, employee: Employee, message: string, taskId: string | null): Promise<{ sha: string; files: string[]; adopted?: true }> {
    return this.serial(`wt:${ws.projectId}:${ws.employeeId}`, async () => {
      const forced = gitSafety(join(this.ctx.dataDir, 'git-safe'), ws.path, { name: employee.name, email: `${employee.id}@simployees.local` }, ws.gitDir);
      const opts = { env: { ...forced.env, GIT_CEILING_DIRECTORIES: dirname(ws.path) } };
      await gitOk([...forced.args, 'add', '-A'], ws.path, opts);
      if (!(await gitOk([...forced.args, 'status', '--porcelain'], ws.path, opts)).trim()) {
        const adopted = taskId ? await this.adoptUnrecorded(ws, employee, taskId, forced.args, opts) : null;
        if (adopted) return adopted;
        throw new ToolError('Nothing to commit: the worktree has no changes.');
      }
      await gitOk([...forced.args, 'commit', '-q', '-m', message], ws.path, opts);
      const sha = (await gitOk([...forced.args, 'rev-parse', 'HEAD'], ws.path, opts)).trim();
      const files = lines(await gitOk([...forced.args, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], ws.path, opts));
      if (taskId && getTask(this.db, taskId)) {
        // the server's own record of the commit: test steps count only these, never a sha in agent evidence
        this.db.raw.prepare('INSERT OR IGNORE INTO task_commits (task_id, sha, project_id, employee_id, branch, created_at) VALUES (?,?,?,?,?,?)')
          .run(taskId, sha, ws.projectId, employee.id, ws.branch, now());
        const list = files.slice(0, 30).join(', ') + (files.length > 30 ? ', …' : '');
        addEvidence(this.db, taskId, 'file_change', `Committed ${sha.slice(0, 8)} on ${ws.branch}: ${list}`, { sha, branch: ws.branch, files: files.slice(0, 200) }, employee.id);
        this.ctx.bus.emit({ type: 'task.updated', employeeId: employee.id, payload: { taskId, evidence: 'file_change' } });
      }
      return { sha, files };
    });
  }

  /**
   * Found live (benchmark run D): a crash between `git commit` and the record below leaves the work on the branch with
   * no record, and every later commit_work finds nothing to commit. The branch tip is adopted for the task when this
   * employee's commit_work made it (its forced identity), it is not on the base branch, and no task has it recorded.
   */
  private async adoptUnrecorded(ws: Workspace, employee: Employee, taskId: string, args: string[], opts: { env: Record<string, string> }): Promise<{ sha: string; files: string[]; adopted: true } | null> {
    const task = getTask(this.db, taskId);
    const project = getProject(this.db, ws.projectId);
    if (!task || !project) return null;
    const [sha, email] = (await gitOk([...args, 'log', '-1', '--format=%H%x1f%ae', 'HEAD'], ws.path, opts)).trim().split('\x1f');
    if (!sha || (email !== `${employee.id}@simployees.local` && email !== `${employee.id}@${LEGACY}.local`)) return null;
    if (this.db.raw.prepare('SELECT 1 FROM task_commits WHERE sha = ? LIMIT 1').get(sha)) return null;
    const onBase = await gitOk([...args, 'merge-base', '--is-ancestor', 'HEAD', project.defaultBranch], ws.path, opts).then(() => true, () => false);
    if (onBase) return null;
    const files = lines(await gitOk([...args, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], ws.path, opts));
    this.db.raw.prepare('INSERT OR IGNORE INTO task_commits (task_id, sha, project_id, employee_id, branch, created_at) VALUES (?,?,?,?,?,?)')
      .run(taskId, sha, ws.projectId, employee.id, ws.branch, now());
    addEvidence(this.db, taskId, 'file_change', `Recorded ${sha.slice(0, 8)} on ${ws.branch}, committed before a restart: ${files.slice(0, 30).join(', ')}`, { sha, branch: ws.branch, files: files.slice(0, 200), adopted: true }, employee.id);
    this.ctx.bus.emit({ type: 'task.updated', employeeId: employee.id, payload: { taskId, evidence: 'file_change' } });
    return { sha, files, adopted: true };
  }

  /**
   * Before a test run: the branch tip it tests, and which server-recorded commits of the task's dependencies that tip
   * holds (`git merge-base --is-ancestor` in the project repository, which shares its objects with every worktree).
   */
  async testedCommits(ws: Workspace, taskId: string | null): Promise<{ branch: string; headSha: string; holds: string[]; dirty: boolean } | null> {
    const p = getProject(this.db, ws.projectId);
    if (!p?.repoPath || !BRANCH_RE.test(ws.branch)) return null;
    const head = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${ws.branch}^{commit}`], p.repoPath);
    const headSha = head.stdout.trim();
    if (head.code !== 0 || !/^[0-9a-f]{40,64}$/.test(headSha)) return null;
    const holds: string[] = [];
    for (const sha of taskId ? dependencyCommits(this.db, taskId).map((c) => c.sha) : []) {
      if (!/^[0-9a-f]{40,64}$/.test(sha)) continue;
      if ((await git(['merge-base', '--is-ancestor', sha, headSha], p.repoPath)).code === 0) holds.push(sha);
    }
    // uncommitted changes (new files too) mean the run tests more than the commit
    const status = await git(['status', '--porcelain', '--untracked-files=all'], ws.path, { env: pinnedEnv(ws) });
    return { branch: ws.branch, headSha, holds, dirty: status.code !== 0 || status.stdout.trim() !== '' };
  }

  recordTestRun(ws: Workspace, r: { taskId: string | null; command: string; exitCode: number | null; output: string; startedAt: string; tested?: { branch: string; headSha: string; holds: string[]; dirty?: boolean } | null }): TestRun {
    const id = newId('trn');
    const output = r.output.length > TEST_OUTPUT_CHARS ? `${r.output.slice(0, TEST_OUTPUT_CHARS)}\n[output truncated]` : r.output;
    const taskId = r.taskId && getTask(this.db, r.taskId) ? r.taskId : null;
    this.db.raw.prepare(
      'INSERT INTO test_runs (id, project_id, employee_id, task_id, command, exit_code, output, started_at, ended_at, branch, head_sha, holds_commits, dirty) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(id, ws.projectId, ws.employeeId, taskId, r.command, r.exitCode, output, r.startedAt, now(),
      r.tested?.branch ?? null, r.tested?.headSha ?? null, r.tested ? JSON.stringify(r.tested.holds) : null,
      r.tested?.dirty === undefined ? null : r.tested.dirty ? 1 : 0);
    if (taskId) {
      const passed = r.exitCode === 0;
      const short = output.length > EVIDENCE_OUTPUT_CHARS ? `…${output.slice(-EVIDENCE_OUTPUT_CHARS)}` : output;
      addEvidence(this.db, taskId, 'test_result', `${r.command}: ${passed ? 'passed' : 'failed'} (exit ${r.exitCode ?? 'none'})`,
        { testRunId: id, command: r.command, exitCode: r.exitCode, output: short }, ws.employeeId);
      this.ctx.bus.emit({ type: 'task.updated', employeeId: ws.employeeId, payload: { taskId, evidence: 'test_result' } });
    }
    return this.testRuns(ws.projectId).find((t) => t.id === id)!;
  }

  /** Test-script files whose content in the worktree (committed or not) differs from the base branch. */
  async testScriptsChanged(ws: Workspace): Promise<string[]> {
    const p = getProject(this.db, ws.projectId);
    if (!p?.repoPath) return [];
    const norm = (t: string | null) => (t === null ? null : t.replace(/\r\n/g, '\n'));
    const changed: string[] = [];
    for (const f of TEST_SCRIPT_FILES) {
      let mine: string | null = null;
      try { mine = readFileSync(join(ws.path, f), 'utf8'); } catch { /* no such file */ }
      const r = await git(['cat-file', 'blob', `refs/heads/${ws.baseBranch}:${f}`], p.repoPath);
      if (norm(mine) !== norm(r.code === 0 ? r.stdout : null)) changed.push(f);
    }
    return changed;
  }

  testRuns(projectId: string): TestRun[] {
    return (this.db.raw.prepare('SELECT * FROM test_runs WHERE project_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 100').all(projectId) as Row[]).map(toTestRun);
  }

  private latestTest(projectId: string, employeeId: string): TestRun | undefined {
    const r = this.db.raw.prepare('SELECT * FROM test_runs WHERE project_id = ? AND employee_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1').get(projectId, employeeId) as Row | undefined;
    return r && toTestRun(r);
  }

  // ---- merge ---------------------------------------------------------------------------------

  /** Always a CEO approval; nothing is merged until it is approved (completeMerge). */
  async mergeRequest(projectId: string, employeeId: string, taskId?: string): Promise<Approval> {
    const p = this.codeProject(projectId);
    const ws = this.workspace(projectId, employeeId);
    const emp = getEmployee(this.db, employeeId)!;
    if (taskId) {
      const t = getTask(this.db, taskId);
      if (!t || t.projectId !== projectId) throw invalid('That task is not in this project.');
    }
    const task = taskId ?? listTasks(this.db, { projectId, assigneeId: employeeId })
      .find((t) => !['completed', 'cancelled', 'failed'].includes(t.status))?.id ?? null;
    const pending = this.db.raw.prepare(
      "SELECT 1 FROM approvals WHERE kind = 'merge' AND status = 'pending' AND json_extract(detail, '$.projectId') = ? AND json_extract(detail, '$.branch') = ?",
    ).get(projectId, ws.branch);
    if (pending) throw conflict(`A merge request for ${ws.branch} is already waiting for your decision.`);
    // the exact commit the CEO reviews; a later commit on the branch is not merged without a new request
    const sha = (await gitOk(['rev-parse', '--verify', `refs/heads/${ws.branch}^{commit}`], p.repoPath)).trim();
    const ahead = Number((await gitOk(['rev-list', '--count', `refs/heads/${ws.baseBranch}..${sha}`], p.repoPath)).trim());
    if (!ahead) throw conflict(`${ws.branch} has no commits that are not in ${ws.baseBranch}: nothing to merge.`);
    const files = lines(await gitOk(['diff', '--no-ext-diff', '--name-only', `refs/heads/${ws.baseBranch}...${sha}`, '--'], p.repoPath));
    const dirty = await worktreeStatus(ws).then((s) => !!s, () => false);
    const test = this.latestTest(projectId, employeeId);
    const testText = test ? `${test.command} ${test.exitCode === 0 ? 'passed' : `failed (exit ${test.exitCode ?? 'none'})`} at ${test.startedAt}` : 'no test run yet';
    const isProtected = p.protectedBranches.includes(ws.baseBranch);
    const summary = `merge ${ws.branch} at ${sha.slice(0, 8)} into ${ws.baseBranch}${isProtected ? ' (protected branch)' : ''} in ${p.name}: `
      + `${ahead} commit(s), ${files.length} file(s) changed; latest tests: ${testText}`
      + `${dirty ? '; the worktree also has uncommitted changes, which are NOT included' : ''}`;
    const a = this.ctx.approvals.request({
      employeeId, kind: 'merge', tool: 'merge', risk: 'merge', summary, args: {},
      detail: {
        projectId, employeeId, branch: ws.branch, sha, base: ws.baseBranch, ahead, files: files.slice(0, 200), protected: isProtected,
        latestTest: test ? { id: test.id, command: test.command, exitCode: test.exitCode, at: test.startedAt } : null,
        uncommittedChanges: dirty, taskId: task,
      },
      message: `Merge request for ${emp.name}'s work: ${summary}.`,
    });
    audit(this.db, 'ceo', 'merge.request', a.id, { projectId, employeeId, branch: ws.branch });
    return a;
  }

  /**
   * After the CEO approved: `git merge --no-ff` in the main repository, only when its working tree is clean and
   * has the base branch checked out. Conflicts abort the merge. The outcome becomes the approval's note.
   */
  async completeMerge(a: Approval): Promise<MergeOutcome> {
    const d = a.detail as { projectId: string; employeeId: string; branch: string; sha: string; base: string; taskId?: string | null };
    const out = await this.serial(`repo:${d.projectId}`, () => this.merge(d)).catch((e): MergeOutcome => ({ ok: false, status: 'refused', note: `merge failed: ${errMsg(e)}` }));
    // the CEO's own note stays; the outcome is appended
    this.db.raw.prepare('UPDATE approvals SET resolution_note = ? WHERE id = ?').run(a.resolutionNote ? `${a.resolutionNote} | ${out.note}` : out.note, a.id);
    this.db.raw.prepare(
      'UPDATE workspaces SET last_merge_status = ?, last_merge_note = ?, last_merge_at = ? WHERE project_id = ? AND employee_id = ? AND branch = ? AND removed_at IS NULL',
    ).run(out.status, out.note, now(), d.projectId, d.employeeId, d.branch);
    audit(this.db, 'ceo', out.ok ? 'merge.done' : 'merge.refused', a.id, { ...d, note: out.note });
    const p = getProject(this.db, d.projectId);
    if (out.ok) {
      if (d.taskId && getTask(this.db, d.taskId)) {
        addEvidence(this.db, d.taskId, 'artifact', `Merged ${d.branch} into ${d.base} at ${out.sha!.slice(0, 8)} (approved by the CEO)`, { sha: out.sha, branch: d.branch, base: d.base }, 'system');
      }
      this.ctx.bus.emit({ type: 'git.merged', employeeId: d.employeeId, payload: { projectId: d.projectId, branch: d.branch, base: d.base, sha: out.sha, approvalId: a.id, taskId: d.taskId ?? null } });
    } else {
      this.ctx.bus.emit({ type: 'system.notice', employeeId: d.employeeId, payload: { scope: 'merge', projectId: d.projectId, message: `Merge of ${d.branch} into ${p?.name ?? d.projectId} not done: ${out.note}` } });
    }
    return out;
  }

  private async merge(d: { projectId: string; branch: string; sha: string; base: string }): Promise<MergeOutcome> {
    const refuse = (note: string): MergeOutcome => ({ ok: false, status: 'refused', note });
    const p = getProject(this.db, d.projectId);
    if (!isCodeProject(p)) return refuse('the project is archived or has no repository');
    if (!BRANCH_RE.test(d.branch) || !BRANCH_RE.test(d.base) || !/^[0-9a-f]{40,64}$/.test(d.sha ?? '')) return refuse('invalid branch name or commit');
    const repo = p.repoPath;
    const tip = (await git(['rev-parse', '--verify', '-q', `refs/heads/${d.branch}^{commit}`], repo)).stdout.trim();
    if (tip !== d.sha) return refuse('branch moved since review — request again');
    const cur = (await git(['symbolic-ref', '--short', '-q', 'HEAD'], repo)).stdout.trim();
    if (cur !== d.base) return refuse(`the base branch ${d.base} is not checked out in the main working tree (it is on ${cur || 'a detached HEAD'})`);
    const list = await gitOk(['worktree', 'list', '--porcelain'], repo);
    const entries = list.split(/\r?\n\r?\n/).map((b) => lines(b)).filter((b) => b.length);
    const elsewhere = entries.slice(1).some((b) => b.includes(`branch refs/heads/${d.base}`));
    if (elsewhere) return refuse(`the base branch ${d.base} is checked out in another worktree`);
    if ((await gitOk(['status', '--porcelain', '--untracked-files=no'], repo)).trim()) {
      return refuse('main working tree has uncommitted changes; commit or stash them, then request the merge again');
    }
    const hasName = (await git(['config', 'user.name'], repo)).stdout.trim() && (await git(['config', 'user.email'], repo)).stdout.trim();
    const r = await git([
      ...(hasName ? [] : SIMPLOYEES_IDENTITY),
      'merge', '--no-ff', '--no-edit', '-m', `Merge ${d.branch} (${d.sha.slice(0, 8)}) into ${d.base} (approved by the CEO in Simployees)`, d.sha,
    ], repo);
    if (r.code !== 0) {
      const conflicts = lines((await git(['diff', '--name-only', '--diff-filter=U'], repo)).stdout);
      if ((await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], repo)).code === 0) await git(['merge', '--abort'], repo);
      return conflicts.length
        ? { ok: false, status: 'conflicts', note: `conflicts in: ${conflicts.join(', ')}; the merge was aborted and ${d.base} is unchanged` }
        : refuse(`merge failed: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
    }
    const sha = (await gitOk(['rev-parse', 'HEAD'], repo)).trim();
    return { ok: true, status: 'merged', note: `merged ${d.branch} (${d.sha.slice(0, 8)}) into ${d.base} at ${sha.slice(0, 8)}`, sha };
  }

  /** CEO-only: writes a PR description and returns the `gh pr create` command for the user to run. Never runs it. */
  async preparePr(projectId: string, employeeId: string): Promise<{ path: string; command: string; body: string }> {
    const p = this.codeProject(projectId);
    const ws = this.workspace(projectId, employeeId);
    const emp = getEmployee(this.db, employeeId);
    const range = `refs/heads/${ws.baseBranch}..refs/heads/${ws.branch}`;
    const commits = lines(await gitOk(['log', '--format=- %h %s', range, '--'], p.repoPath));
    const files = lines(await gitOk(['diff', '--no-ext-diff', '--name-only', `refs/heads/${ws.baseBranch}...refs/heads/${ws.branch}`, '--'], p.repoPath));
    const test = this.latestTest(projectId, employeeId);
    // one line, nothing a shell or cmd.exe would expand
    const title = `${p.name}: work by ${emp?.name ?? employeeId}`.replace(/[\r\n]+/g, ' ').replace(/["`$\\%]/g, '');
    const body = [
      `# ${title}`, '', `Branch \`${ws.branch}\` into \`${ws.baseBranch}\`, prepared by Simployees.`, '',
      '## Commits', ...(commits.length ? commits : ['- (none yet)']), '',
      '## Files changed', ...(files.length ? files.map((f) => `- ${f}`) : ['- (none)']), '',
      '## Tests', test ? `\`${test.command}\`: ${test.exitCode === 0 ? 'passed' : `failed (exit ${test.exitCode ?? 'none'})`} at ${test.startedAt}` : 'No test run recorded.', '',
    ].join('\n');
    const path = join(this.ctx.dataDir, 'pr', `${ws.branch}.md`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    audit(this.db, 'ceo', 'pr.prepare', projectId, { branch: ws.branch, path });
    const command = `gh pr create --base ${ws.baseBranch} --head ${ws.branch} --title "${title}" --body-file "${path}"`;
    return { path, command, body };
  }
}
