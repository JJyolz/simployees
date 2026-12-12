import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, posix, win32 } from 'node:path';
import { z } from 'zod';
import type { Employee } from '@simployees/shared';
import type { AppContext } from '../../context';
import { getSettings } from '../../settings';
import { defineTool, ToolDenied, ToolError } from '../registry';
import { ownWorktreeContaining } from '../../git/worktrees';
import { getProject, ranNoTests } from '../../tasks/repo';
import { runningActivation, workspaceRootFor } from './jail';
import { boxArgs, containerName, DEFAULT_LIMITS, isolation, LAUNCHER_ENV, SYSTEM32, type Isolation } from './sandbox';

const ARG = /^[\w@.\/\\:=,+%-]+$/;
const GIT_SUBCOMMANDS = new Set(['init', 'status', 'diff', 'log', 'show', 'add', 'commit', 'branch', 'switch', 'checkout', 'restore']);
// in a project worktree the branch is fixed (simployees/<employee>) and refs are shared with the CEO's repository, so
// nothing that creates, moves or switches branches, and no init
const WORKTREE_SUBCOMMANDS = new Set(['status', 'diff', 'log', 'show', 'add', 'commit', 'restore']);
// long options that write files, run programs, read files by name, change config or use the user's gpg keyring,
// whatever the subcommand; git accepts any unambiguous prefix, so a prefix of 3+ letters of these is refused too
const GIT_BLOCKED_LONG = [
  'output', 'exec-path', 'upload-pack', 'receive-pack', 'config', 'config-env', 'git-dir', 'work-tree', 'ext-diff',
  'pathspec-from-file', 'template', 'separate-git-dir', 'exec', 'gpg-sign', 'show-signature',
];
const GIT_BLOCKED_SHORT = new Set(['c', 'C', 'S']);
// deleting, renaming, copying or force-overwriting branches and work
const BRANCH_SUBCOMMANDS = new Set(['branch', 'checkout', 'switch']);
const GIT_BRANCH_BLOCKED_LONG = ['delete', 'move', 'copy', 'force'];
const GIT_BRANCH_BLOCKED_SHORT = new Set(['d', 'D', 'm', 'M', 'c', 'C', 'f']);
// node/python options that run code given on the command line (attached forms like --eval=… and -mpip too)
const INLINE_CODE = /^(-e|-p|-c|-m|--eval|--print)/;
// node options that load and run a module before the script: --import (also a data: URL), --require/-r, loaders (SEC-4)
const NODE_PRELOAD = /^(-r|--require|--import|--loader|--experimental-loader)(=|$)/;
// secrets by name, and the usual cloud / forge / registry credential variables (GH_TOKEN, GITHUB_*, AWS_*, ...);
// also passwords, DSNs, auth settings (npm_config__auth, DOCKER_AUTH_CONFIG), credential files and DATABASE_URL (SEC-5)
const SECRET_ENV = /KEY|TOKEN|SECRET|PASSWORD|^(GH|GITHUB|GITLAB|AWS|AZURE)_|NPM_TOKEN|NODE_AUTH_TOKEN|_PWD$|_DSN$|_AUTH|CREDENTIAL|^DATABASE_URL$/i;
// a URL value with a password in it (redis://:pw@host, postgres://u:pw@host), whatever the variable is called
const SECRET_URL_VALUE = /:\/\/[^/\s@]*:[^/\s@]*@/;
const RUNNABLE = new Set(['.exe', '.com', '.cmd', '.bat']);
const isWin = process.platform === 'win32';

export const COMMAND_TIMEOUT_MS = 120_000;
export const OUTPUT_CAP = 64 * 1024;

/**
 * Throws ToolDenied unless argv is an allowlisted program with plain arguments (no shell syntax, no spaces).
 * `worktree`: the command runs in a project worktree, where git may not init, branch, switch or checkout.
 */
export function checkArgv(argv: string[], allowlist: string[], opts: { worktree?: boolean } = {}): void {
  if (!argv.length) throw new ToolDenied('argv is empty: give the program and its arguments, e.g. ["git","status"].');
  const [name, ...args] = argv as [string, ...string[]];
  if (!allowlist.includes(name)) {
    throw new ToolDenied(`"${name}" is not an allowed command. Allowed: ${allowlist.join(', ')}.`);
  }
  for (const a of argv) {
    if (!ARG.test(a)) {
      throw new ToolDenied(
        `Argument "${a}" is not allowed: use only letters, digits and @ . / \\ : = , + % - (no spaces, quotes or shell syntax). `
        + 'Put complex logic in a script file and run that.',
      );
    }
  }
  for (const a of args) {
    const why = pathEscape(a);
    if (why) throw new ToolDenied(`Argument "${a}" is not allowed: ${why}. Commands may only name paths inside your workspace.`);
  }
  const response = args.find((a) => a.startsWith('@'));
  if (response) throw new ToolDenied(`Argument "${response}" is not allowed: arguments may not start with "@" (response files).`);
  if (name === 'git') {
    const sub = args[0] ?? '';
    const subs = opts.worktree ? WORKTREE_SUBCOMMANDS : GIT_SUBCOMMANDS;
    if (!subs.has(sub)) {
      const why = opts.worktree && GIT_SUBCOMMANDS.has(sub) ? ' in a project worktree (your branch is fixed; save work with commit_work)' : '';
      throw new ToolDenied(`git ${sub} is not allowed${why}. Allowed git subcommands: ${[...subs].join(', ')}.`);
    }
    if (sub === 'init' && args.length > 1) throw new ToolDenied('git init with options is not allowed: use a plain `git init`.');
    const branchy = BRANCH_SUBCOMMANDS.has(sub);
    const bad = args.find((a) => a.startsWith(':')
      || longBlocked(a, GIT_BLOCKED_LONG) || shortBlocked(a, GIT_BLOCKED_SHORT)
      || (branchy && (longBlocked(a, GIT_BRANCH_BLOCKED_LONG) || shortBlocked(a, GIT_BRANCH_BLOCKED_SHORT))));
    if (bad) throw new ToolDenied(`git option "${bad}" is not allowed.`);
  }
}

/** `--x` or `--x=…` where x is a blocked name or a 3+ letter prefix of one (git expands unambiguous prefixes). */
function longBlocked(arg: string, names: string[]): boolean {
  const m = /^--([^=]+)/.exec(arg);
  if (!m) return false;
  const x = m[1]!.toLowerCase();
  return names.some((n) => n === x || (x.length >= 3 && n.startsWith(x)));
}

/** A short-flag cluster like `-dq` containing any blocked letter. */
function shortBlocked(arg: string, letters: Set<string>): boolean {
  return /^-[^-]/.test(arg) && [...arg.slice(1)].some((ch) => letters.has(ch));
}

/** Why an argument could name a path outside the workspace, or undefined. Checks each `=`/`,` piece too. */
function pathEscape(arg: string): string | undefined {
  if (/(^|[^A-Za-z])[A-Za-z]:/.test(arg)) return 'drive letters are not allowed';
  for (const piece of arg.split(/[=,]/)) {
    if (win32.isAbsolute(piece) || posix.isAbsolute(piece)) return 'absolute and UNC paths are not allowed';
    if (piece.split(/[\\/]/).includes('..')) return '".." is not allowed';
  }
  return undefined;
}

/**
 * Classified by executable, not by parsing subcommands: every npm/npx/pip/pip3 run, and python/py with a
 * `-m…` module, can download and run packages, so it also needs the network permission.
 */
export function usesNetwork(argv: string[]): boolean {
  const [name, ...args] = argv;
  if (['npm', 'npx', 'pip', 'pip3'].includes(name ?? '')) return true;
  // -m pip, -mpip and clusters like -Im pip all run a module
  if (name === 'python' || name === 'py') return args.some((a) => a.startsWith('-m') || (/^-[^-]/.test(a) && a.includes('m')));
  return false;
}

/** node/python options that run code from the command line, including short-flag clusters (-Im, -Sc, -pe). */
function runsInlineCode(argv: string[]): boolean {
  const [name, ...args] = argv;
  const cluster = name === 'node' ? /[epr]/ : name === 'python' || name === 'py' ? /[cm]/ : undefined;
  if (!cluster) return false;
  if (name === 'node' && args.some((a) => NODE_PRELOAD.test(a) || /(^|=)data:/i.test(a))) return true;
  return args.some((a) => INLINE_CODE.test(a) || (/^-[^-]/.test(a) && cluster.test(a.slice(1))));
}

/** The exact command for the CEO, with a warning when it runs inline code or may download packages. */
export function describeArgv(argv: string[], cwd: string): string {
  const notes: string[] = [];
  if (runsInlineCode(argv)) {
    notes.push('runs inline code or a module given on the command line');
  }
  if (usesNetwork(argv)) notes.push('may download and run packages from the internet');
  return `run \`${argv.join(' ')}\` with working directory ${cwd}${notes.length ? ` (WARNING: ${notes.join('; ')})` : ''}`;
}

function envGet(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const k = Object.keys(env).find((x) => x.toUpperCase() === key);
  return k ? env[k] : undefined;
}

/**
 * Finds the program on PATH (absolute entries only; never the working directory, so a file the agent
 * wrote into its workspace cannot stand in for git or node). On Windows only .exe/.com/.cmd/.bat count.
 */
export function resolveExecutable(name: string, env: NodeJS.ProcessEnv): string | undefined {
  const dirs = (envGet(env, 'PATH') ?? '').split(delimiter).filter((d) => d && isAbsolute(d));
  const exts = isWin
    ? (envGet(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.toLowerCase()).filter((e) => RUNNABLE.has(e))
    : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = join(dir, name + ext);
      if (statSync(p, { throwIfNoEntry: false })?.isFile()) return p;
    }
  }
  return undefined;
}

/**
 * Set on EVERY agent process (run_command, run_tests, commit_work), whatever it runs: a git started by an npm script
 * or a node file reads no global or system config, so it cannot use the user's credential helpers, and askpass, the
 * Git Credential Manager prompt and ssh all fail. This is hardening, not a sandbox: an approved command runs with
 * the user's account (see README.md section 16).
 */
/**
 * core.hooksPath for every git Simployees starts or lets an agent start: a folder that is never created, with a fresh random
 * name on every call. An approved script can read the path from its own environment and create it, but no other git
 * run ever uses that path again: not the server's, not another agent run's (P2). A missing folder has no hooks.
 */
export function disabledHooksPath(safeDir: string): string {
  return join(safeDir, `hooks-disabled-${randomUUID()}`);
}

export function credentialFreeEnv(safeDir: string): Record<string, string> {
  const globalConfig = join(safeDir, 'empty.gitconfig');
  const npmrc = join(safeDir, 'empty.npmrc');
  const hooks = disabledHooksPath(safeDir);
  mkdirSync(safeDir, { recursive: true });
  // rewritten on every use: an earlier script may have written credentials into them
  writeFileSync(globalConfig, '');
  writeFileSync(npmrc, '');
  const fail = join(safeDir, 'no-askpass'); // never created: running it fails
  const noGpg = join(safeDir, 'no-gpg'); // never created
  // GIT_CONFIG_COUNT beats repository config, so it also binds a git that a script starts in a repo it controls
  const config: [string, string][] = [
    ['credential.helper', ''], ['core.hooksPath', hooks], ['core.fsmonitor', 'false'], ['commit.gpgSign', 'false'],
    ['tag.gpgSign', 'false'], ['gpg.program', noGpg],
  ];
  return {
    GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never',
    GIT_ASKPASS: fail, SSH_ASKPASS: fail, GIT_SSH_COMMAND: 'false', NPM_CONFIG_USERCONFIG: npmrc,
    GIT_CONFIG_COUNT: String(config.length),
    ...Object.fromEntries(config.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])),
  };
}

/** A copy of env without variables whose names look secret, or whose value is a URL with a password. */
export function safeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k, v]) => !SECRET_ENV.test(k) && !SECRET_URL_VALUE.test(v ?? '')));
}

/**
 * The child's environment: no secrets, no inherited GIT_* overrides, and git may not look above `cwd`'s
 * parent for a repository, so a workspace without its own repo never reaches a repo it sits inside
 * (e.g. the Simployees source tree when the data dir is <repo>/data). git runs are pinned on top (gitSafety).
 */
export function commandEnv(cwd: string): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(safeEnv(process.env)).filter(([k]) => !/^GIT_/i.test(k)));
  return { ...env, GIT_CEILING_DIRECTORIES: dirname(realpathSync.native(cwd)) };
}

function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  if (isWin) {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawn(taskkill, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
  } else {
    child.kill('SIGKILL');
  }
}

export interface GitIdentity { name: string; email: string }

/**
 * What the server forces on every agent git run. GIT_DIR and GIT_WORK_TREE are pinned to `<workTree>/.git` and
 * `<workTree>`, or for a project worktree to the real admin dir the server recorded when it made the worktree
 * (`<repo>/.git/worktrees/<name>`, never read from the agent-writable `.git` file), so git never discovers a
 * repository from a layout the agent built (a `.git` file, `commondir`, a bare-looking folder); `.git` itself is
 * not writable by the file tools. On top, command-line `-c` (which beats repository config): no hooks (an empty
 * hooks dir), no fsmonitor, pager, editor, ssh, askpass, credential helper, alternate-refs command or file://
 * transport, no signing; no system or global config; GNUPGHOME is an empty folder, so the user's keyring is never
 * reachable, and gpg.program (and its ssh/x509 forms) point at a program that does not exist; never prompt.
 * `diff.external` and other drivers can only come from the repository's own config: the agent cannot write it in its
 * personal workspace (no `git config`, no writes under `.git`), and in a project worktree it is the user's config.
 */
export function gitSafety(
  safeDir: string, workTree: string, identity?: GitIdentity, gitDir?: string,
): { args: string[]; env: Record<string, string> } {
  const hooks = disabledHooksPath(safeDir);
  const gnupg = join(safeDir, 'gnupg');
  const noGpg = join(safeDir, 'no-gpg'); // never created
  mkdirSync(gnupg, { recursive: true });
  const config = [
    `core.hooksPath=${hooks}`, 'core.fsmonitor=false', 'core.sshCommand=false', 'core.pager=cat', 'core.editor=false',
    'core.askPass=', 'credential.helper=', 'protocol.file.allow=never', 'core.alternateRefsCommand=',
    'commit.gpgSign=false', 'tag.gpgSign=false', 'log.showSignature=false',
    `gpg.program=${noGpg}`, `gpg.ssh.program=${noGpg}`, `gpg.x509.program=${noGpg}`,
    ...(identity ? [`user.name=${identity.name}`, `user.email=${identity.email}`] : []),
  ];
  return {
    args: ['--no-pager', ...config.flatMap((c) => ['-c', c])],
    env: {
      ...credentialFreeEnv(safeDir),
      GIT_DIR: gitDir ?? join(workTree, '.git'), GIT_WORK_TREE: workTree, GNUPGHOME: gnupg,
    },
  };
}

export interface CommandResult {
  code: number | null; output: string; truncated: boolean; timedOut: boolean; aborted: boolean;
}

/**
 * Runs argv without a shell in `cwd`. The caller must have passed checkArgv. A .cmd/.bat shim runs via
 * `cmd.exe /d /s /c` with the (already restricted) arguments unquoted; `%` is refused there because
 * cmd.exe would expand environment variables. Output is capped; abort and timeout kill the process tree.
 */
export function runCommand(
  argv: string[],
  opts: {
    cwd: string; signal: AbortSignal; timeoutMs?: number; maxBytes?: number; gitSafeDir?: string; gitIdentity?: GitIdentity;
    /** A project worktree: git is pinned to its recorded admin dir and work tree (cwd may be a folder inside it). */
    worktree?: { path: string; gitDir: string };
    /** P0 item 3: run inside the OS sandbox, with only `workspace` writable. */
    box?: { iso: Isolation; name: string; workspace: string };
  },
): Promise<CommandResult> {
  const safeDir = opts.gitSafeDir ?? join(tmpdir(), 'simployees-git-safe');
  let env: NodeJS.ProcessEnv = { ...commandEnv(opts.worktree?.path ?? opts.cwd), ...credentialFreeEnv(safeDir) };
  if (opts.box) {
    const b = opts.box;
    // only programs the sandbox may read: its own copy of Node, and Windows system programs
    const program: string | null | undefined = argv[0] === 'node' ? join(b.iso.nodeDir!, 'node.exe') : resolveExecutable(argv[0]!, env);
    if (argv[0] === 'git') {
      return Promise.reject(new ToolDenied('git cannot run inside the sandbox. Save your work with commit_work; the server runs git for you.'));
    }
    if (!program || argv[0] !== 'node' && !program.toLowerCase().startsWith(`${SYSTEM32.toLowerCase()}\\`)) {
      return Promise.reject(new ToolDenied(`"${argv[0]}" cannot run inside the sandbox: only node and Windows system programs can.`));
    }
    const limits = { ...DEFAULT_LIMITS, timeoutMs: (opts.timeoutMs ?? COMMAND_TIMEOUT_MS) + 5_000 };
    const child = spawn(b.iso.box!, boxArgs(b.iso, { name: b.name, workspace: b.workspace, limits }, program, argv.slice(1)), {
      cwd: opts.cwd, env: LAUNCHER_ENV, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
    });
    return collectOutput(child, opts);
  }
  const exe = resolveExecutable(argv[0]!, env);
  if (!exe) return Promise.reject(new ToolDenied(`"${argv[0]}" was not found on PATH.`));
  let args = argv.slice(1);
  if (argv[0] === 'git') {
    const workTree = opts.worktree ? opts.worktree.path : realpathSync.native(opts.cwd);
    if (opts.worktree && argv[1] === 'init') return Promise.reject(new ToolDenied('git init is not allowed in a project worktree.'));
    if (!opts.worktree && argv[1] !== 'init' && !statSync(join(workTree, '.git'), { throwIfNoEntry: false })?.isDirectory()) {
      return Promise.reject(new ToolError('Your workspace has no git repository yet: run ["git","init"] first.'));
    }
    const forced = gitSafety(safeDir, workTree, opts.gitIdentity, opts.worktree?.gitDir);
    args = [...forced.args, ...args];
    env = { ...env, ...forced.env };
  }
  let child: ChildProcess;
  if (isWin && /^\.(cmd|bat)$/i.test(extname(exe))) {
    if (args.some((a) => a.includes('%'))) return Promise.reject(new ToolDenied('"%" is not allowed in arguments to this command.'));
    const cmd = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
    // agent arguments cannot contain spaces; only server-added values (paths, names) may need quotes
    const line = args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
    child = spawn(cmd, ['/d', '/s', '/c', `""${exe}" ${line}"`], {
      cwd: opts.cwd, env, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } else {
    child = spawn(exe, args, { cwd: opts.cwd, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  return collectOutput(child, opts);
}

/** Output capped; abort and timeout kill the process tree (the box and everything in it). */
function collectOutput(child: ChildProcess, opts: { signal: AbortSignal; timeoutMs?: number; maxBytes?: number }): Promise<CommandResult> {
  const max = opts.maxBytes ?? OUTPUT_CAP;
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  const collect = (b: Buffer) => {
    if (size >= max) { truncated = true; return; }
    const part = b.subarray(0, max - size);
    if (part.length < b.length) truncated = true;
    chunks.push(part);
    size += part.length;
  };
  child.stdout!.on('data', collect);
  child.stderr!.on('data', collect);

  return new Promise((resolvePromise, reject) => {
    let timedOut = false;
    let aborted = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, opts.timeoutMs ?? COMMAND_TIMEOUT_MS);
    const onAbort = () => { aborted = true; killTree(child); };
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
    const done = () => { clearTimeout(timer); opts.signal.removeEventListener('abort', onAbort); };
    child.on('error', (e) => { done(); reject(e); });
    child.on('close', (code) => {
      done();
      const output = Buffer.concat(chunks).toString('utf8');
      resolvePromise({ code, output, truncated, timedOut, aborted });
    });
  });
}

const Argv = z.array(z.string().max(1000)).min(1).max(64);

/** Where the caller's command runs: the workspace root, and the project worktree it is in (if any). */
function placeFor(ctx: AppContext, caller: Employee) {
  const root = workspaceRootFor(ctx, caller);
  return { root, ws: ownWorktreeContaining(ctx.db, caller.id, root) };
}

async function runTool(ctx: AppContext, caller: Employee, argv: string[], signal: AbortSignal) {
  const { root, ws } = placeFor(ctx, caller);
  checkArgv(argv, getSettings(ctx.db).commandAllowlist, { worktree: !!ws });
  let box: { iso: Isolation; name: string; workspace: string } | undefined;
  if (ctx.commands === 'box') {
    const iso = await isolation();
    if (!iso.available) {
      throw new ToolDenied(`Commands are switched off: ${iso.reason} Simployees does not run employee commands on this computer without OS isolation. The CEO can see why under Settings (GET /api/isolation).`);
    }
    box = { iso, name: containerName(ctx.dataDir, caller.id), workspace: ws ? ws.path : root };
  }
  const r = await runCommand(argv, {
    ...(box ? { box } : {}),
    cwd: root, signal, gitSafeDir: join(ctx.dataDir, 'git-safe'),
    gitIdentity: { name: caller.name, email: `${caller.id}@simployees.local` },
    ...(ws ? { worktree: { path: ws.path, gitDir: ws.gitDir } } : {}),
  });
  const head = r.timedOut ? `Timed out after ${COMMAND_TIMEOUT_MS / 1000} s and was stopped.`
    : r.aborted ? 'Stopped.' : `Exit code ${r.code}.`;
  const tail = r.truncated ? `\n[output truncated at ${OUTPUT_CAP / 1024} KB]` : '';
  return { r, ws, ok: r.code === 0 && !r.timedOut && !r.aborted, content: `$ ${argv.join(' ')}\n${head}\n${r.output}${tail}` };
}

export const runCommandTool = defineTool({
  name: 'run_command',
  description: 'Run a program with your workspace as working directory, without a shell, e.g. {"argv":["git","status"]}. '
    + 'Allowed programs are set by the CEO. Arguments may not contain spaces, quotes, shell syntax, absolute paths or "..". '
    + 'Timeout 120 s, output capped at 64 KB.',
  risk: 'exec',
  schema: z.object({ argv: Argv.describe('Program and arguments, one array item each.') }),
  extraRisks: ({ argv }) => (usesNetwork(argv) ? ['network'] : []),
  describe: (ctx, caller, { argv }) => {
    const { root, ws } = placeFor(ctx, caller);
    checkArgv(argv, getSettings(ctx.db).commandAllowlist, { worktree: !!ws });
    return describeArgv(argv, root);
  },
  handler: async (ctx, caller, _s, { argv }, signal) => {
    const { ok, content } = await runTool(ctx, caller, argv, signal);
    return { ok, content };
  },
});

/** The CEO-configured test command: the project's when working in a project worktree, else the settings default. */
function testCommand(ctx: AppContext, caller: Employee): string[] {
  const { ws } = placeFor(ctx, caller);
  const configured = ws ? getProject(ctx.db, ws.projectId)?.testCommand?.trim() : undefined;
  return configured ? configured.split(/\s+/) : getSettings(ctx.db).defaultTestCommand;
}

/**
 * Runs the CEO-configured test command (the project's `test_command`, else settings `defaultTestCommand`), never
 * agent-chosen argv, so it is an exec risk only: the network-by-executable rule of run_command does not apply.
 * In a project worktree the run is recorded in `test_runs`, and as `test_result` evidence on the task.
 */
export const runTestsTool = defineTool({
  name: 'run_tests',
  description: 'Run the test suite in your workspace with the test command the CEO configured.',
  risk: 'exec',
  schema: z.object({}),
  describe: async (ctx, caller) => {
    const argv = testCommand(ctx, caller);
    const { root, ws } = placeFor(ctx, caller);
    checkArgv(argv, getSettings(ctx.db).commandAllowlist, { worktree: !!ws });
    if (!ws) return `run the configured tests: ${describeArgv(argv, root)}`;
    // the scripts come from the employee's copy, which they can edit: say so, and say when they did
    const changed = await ctx.git.testScriptsChanged(ws);
    return `runs the project's test command (${argv.join(' ')}) using scripts from ${caller.name}'s working copy: ${describeArgv(argv, root)}`
      + (changed.length ? ` ⚠ the employee changed the test scripts (${changed.join(', ')})` : '');
  },
  handler: async (ctx, caller, _s, _a, signal) => {
    const argv = testCommand(ctx, caller);
    const act = runningActivation(ctx, caller.id);
    const taskId = act?.refType === 'task' ? act.refId : null;
    // what is tested: the branch tip before the run, and which commits of the work it tests that tip holds
    const before = placeFor(ctx, caller).ws;
    const tested = before ? await ctx.git.testedCommits(before, taskId) : null;
    const started = new Date().toISOString();
    const out = await runTool(ctx, caller, argv, signal);
    if (out.ws) {
      ctx.git.recordTestRun(out.ws, {
        taskId, command: argv.join(' '), exitCode: out.r.timedOut ? null : out.r.code, output: out.content, startedAt: started,
        tested: before?.id === out.ws.id ? tested : null,
      });
    }
    if (out.ok && ranNoTests(out.content)) {
      return { ok: false, content: `${out.content}\nNo tests ran, so this is not test evidence. Write test files the test command finds (for node --test: *.test.js), commit them, then run the tests again.` };
    }
    return { ok: out.ok, content: out.content };
  },
});

/** Commits everything in the caller's project worktree on its own branch. No push, merge or fetch tool exists. */
export const commitWorkTool = defineTool({
  name: 'commit_work',
  description: 'Save your work in the project: commits every change (staged and unstaged, new files too) in your project worktree '
    + 'on your own branch. The CEO reviews and merges it; you cannot push or merge.',
  risk: 'exec',
  schema: z.object({ message: z.string().trim().min(1).max(2000).describe('Commit message, e.g. "feat: add the login form".') }),
  describe: (ctx, caller, { message }) => {
    const { ws } = placeFor(ctx, caller);
    if (!ws) throw new ToolError('commit_work works only on a task of a connected code project (your project worktree).');
    return `commit all changes in its worktree on branch ${ws.branch}: "${message.slice(0, 200)}"`;
  },
  handler: async (ctx, caller, _s, { message }) => {
    const { ws } = placeFor(ctx, caller);
    if (!ws) throw new ToolError('commit_work works only on a task of a connected code project (your project worktree).');
    const act = runningActivation(ctx, caller.id);
    const c = await ctx.git.commitAll(ws, caller, message, act?.refType === 'task' ? act.refId : null);
    if (c.adopted) return `No new changes. Your work was already committed as ${c.sha.slice(0, 8)} on ${ws.branch} (before a restart); it is now recorded for this task: ${c.files.slice(0, 20).join(', ')}.`;
    return `Committed ${c.sha.slice(0, 8)} on ${ws.branch}: ${c.files.length} file(s) (${c.files.slice(0, 20).join(', ')}${c.files.length > 20 ? ', …' : ''}).`;
  },
});
