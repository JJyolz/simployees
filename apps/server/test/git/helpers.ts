import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import type { Employee } from '@simployees/shared';
import { newId } from '@simployees/shared';
import type { ToolOutcome } from '../../src/runtime/types';
import { now } from '../../src/orchestrator/sessions';
import { toolKit, type T } from '../tools/setup';

const made: string[] = [];

/** Every repo a test makes lives under the OS temp dir, never in the Simployees source tree. */
export function underTmp(p: string): boolean {
  const rel = relative(realpathSync.native(tmpdir()), realpathSync.native(p));
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
}

/** Plain git for test set-up, isolated from the developer's global config. */
export function g(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(tmpdir(), 'simployees-test-empty.gitconfig'), GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

/** A fresh repo on `main` with one commit (README.md), in the OS temp dir. */
export function makeRepo(files: Record<string, string> = {}): string {
  writeFileSync(join(tmpdir(), 'simployees-test-empty.gitconfig'), '');
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'simployees-git-repo-')));
  if (!underTmp(dir)) throw new Error(`test repo outside the temp dir: ${dir}`);
  made.push(dir);
  g(dir, 'init', '-q', '-b', 'main');
  g(dir, 'config', 'user.name', 'Repo Owner');
  g(dir, 'config', 'user.email', 'owner@example.invalid');
  g(dir, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(dir, 'README.md'), '# demo\n');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  g(dir, 'add', '-A');
  g(dir, 'commit', '-q', '-m', 'initial');
  return dir;
}

export function cleanupRepos(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

/** A coding employee who may write and run commands without asking, so tests do not wait for approvals. */
export function kit(t: T) {
  const k = toolKit(t);
  const coder = (name: string) => k.hire(name, {
    autonomy: 'manual', permissionProfile: 'custom', permissions: { safe: 'allow', message: 'allow', write: 'allow', exec: 'allow' },
  });
  const project = async (repo: string, members: Employee[]) => {
    const p = (await t.inject('POST', '/api/projects', { name: `P ${randomUUID().slice(-6)}`, members: members.map((m) => ({ employeeId: m.id })) })).json();
    const c = await t.inject('POST', `/api/projects/${p.id}/connect`, { path: repo });
    if (c.statusCode !== 200) throw new Error(`connect failed: ${c.body}`);
    return c.json() as { id: string; repoPath: string; defaultBranch: string; testCommand: string | null };
  };
  const task = (projectId: string | undefined, emp: Employee, title = 'Build it') =>
    t.ctx.tasks.create({ title, projectId, assigneeId: emp.id }, 'ceo');
  /** Runs fn as if inside a turn working on `taskId` (a running activation for the employee's session). */
  const inTurn = async <R>(emp: Employee, taskId: string, fn: (session: ReturnType<typeof t.ctx.orchestrator.startSession>) => Promise<R>): Promise<R> => {
    const session = t.ctx.orchestrator.startSession(emp.id);
    const id = newId('act');
    t.ctx.db.raw.prepare(
      "INSERT INTO activations (id, employee_id, session_id, reason, ref_type, ref_id, status, created_at, started_at) VALUES (?,?,?,?,?,?,'running',?,?)",
    ).run(id, emp.id, session.id, 'test', 'task', taskId, now(), now());
    try {
      return await fn(session);
    } finally {
      t.ctx.db.raw.prepare("UPDATE activations SET status = 'done' WHERE id = ?").run(id);
    }
  };
  /** Runs one tool call as if inside a turn working on `taskId`. */
  const callIn = (emp: Employee, taskId: string, name: string, args: unknown): Promise<ToolOutcome> =>
    inTurn(emp, taskId, (session) => t.ctx.orchestrator.toolHost.execute(emp, session, { id: 'call_t', name, args }, new AbortController().signal));
  return { ...k, coder, project, task, callIn, inTurn };
}
