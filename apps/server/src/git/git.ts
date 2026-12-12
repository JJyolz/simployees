import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { disabledHooksPath, safeEnv } from '../tools/workspace/command';

export const GIT_TIMEOUT_MS = 60_000;
export const GIT_OUTPUT_CAP = 4 * 1024 * 1024;

export interface GitResult { stdout: string; stderr: string; code: number | null; truncated: boolean }

let safeDir: string | undefined; // set by openContext

/** Where server-side git's hooks path lives: `<dataDir>/git-safe`; set by openContext. */
export function configureServerGit(dataDir: string): void {
  safeDir = join(dataDir, 'git-safe');
}

/**
 * `-c` settings on EVERY server-side git run (reads included: status, diff, ls-files and rev-list can run hooks such
 * as post-index-change or an fsmonitor command, also inside an agent's worktree): the user's own config still
 * applies, but no hook or fsmonitor runs and nothing is signed with the user's keyring.
 */
export function serverGitConfig(): string[] {
  // a fresh never-created folder on every run, never the path any agent process was given (P2)
  const hooks = disabledHooksPath(safeDir ?? join(tmpdir(), 'simployees-git-safe'));
  return ['-c', `core.hooksPath=${hooks}`, '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false'];
}

/**
 * Runs `git` without a shell (argv only), with a 60 s timeout and capped output. Inherited GIT_* variables are
 * dropped, so only `opts.env` decides where git looks; it never prompts. Hooks, fsmonitor and signing are always
 * off (serverGitConfig). Used for the server's own git work on the CEO's repository (connect, worktrees, diff,
 * history, merge) and for commit_work; agent git goes through run_command.
 */
export function git(args: string[], cwd: string, opts: { env?: Record<string, string>; maxBytes?: number; timeoutMs?: number } = {}): Promise<GitResult> {
  const base = Object.fromEntries(Object.entries(safeEnv(process.env)).filter(([k]) => !/^GIT_/i.test(k)));
  const env = { ...base, GIT_TERMINAL_PROMPT: '0', ...opts.env };
  const forced = serverGitConfig();
  const max = opts.maxBytes ?? GIT_OUTPUT_CAP;
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['--no-pager', ...forced, ...args], { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = []; const err: Buffer[] = [];
    let outSize = 0; let errSize = 0; let truncated = false;
    child.stdout.on('data', (b: Buffer) => {
      if (outSize >= max) { truncated = true; return; }
      const part = b.subarray(0, max - outSize);
      if (part.length < b.length) truncated = true;
      out.push(part); outSize += part.length;
    });
    child.stderr.on('data', (b: Buffer) => { if (errSize < 64 * 1024) { err.push(b); errSize += b.length; } });
    const timer = setTimeout(() => child.kill(), opts.timeoutMs ?? GIT_TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), code, truncated });
    });
  });
}

/** git, and a readable error when it fails. */
export async function gitOk(args: string[], cwd: string, opts?: Parameters<typeof git>[2]): Promise<string> {
  const r = await git(args, cwd, opts);
  if (r.code !== 0) throw new Error(`git ${args.find((a) => !a.startsWith('-')) ?? ''} failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`);
  return r.stdout;
}

/** Branch names the server accepts from requests: git-safe characters, never an option. */
export const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]{1,200}$/;
