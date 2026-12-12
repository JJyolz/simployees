import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path';

/**
 * Private trial: the user's own, unmodified Claude Code CLI, signed in by the user through the CLI itself. Simployees
 * never reads credential files, never starts a sign-in, and keeps only a few allowlisted status fields in memory.
 *
 * Everything that leaves this module is scrubbed of paths, e-mail addresses and identifiers.
 */

/** The version this connector was built and tested against. Older CLIs are refused; newer ones are feature-checked. */
export const TESTED_VERSION = '2.1.346';
/**
 * Flags a call needs; `--help` must list every one, or the CLI is refused (fail closed). `--max-turns` is also passed:
 * the CLI reference documents it but 2.1.346's `--help` does not list it, so a CLI that rejects it fails the call.
 */
export const REQUIRED_FLAGS = [
  '--print', '--restricted', '--safe-mode', '--tools', '--strict-mcp-config', '--disable-slash-commands',
  '--no-session-persistence', '--output-format', '--json-schema', '--system-prompt', '--model',
] as const;
/** Plans whose sign-in counts as a first-party Claude plan. */
const PLANS = new Set(['pro', 'max', 'ultra', 'team', 'enterprise']);
const STATUS_TIMEOUT_MS = 20_000;
export const MAX_STDOUT_BYTES = 256 * 1024;

/** What Simployees keeps of `claude auth status --json`: nothing that identifies the account. */
export interface SignIn { loggedIn: boolean; method: string | null; provider: string | null; plan: string | null }
export interface SignInCheck extends SignIn { ok: boolean; reason: string | null; next: string | null }

export interface Detection {
  installed: boolean; version: string | null; compatible: boolean; missingFlags: string[];
  reason: string | null; next: string | null;
}

/** Removes anything that could identify the machine or the account from text shown to the user or logged. */
export function scrub(text: string): string {
  return text
    .replace(/[A-Za-z]:[\\/][^\s"'`<>|]*/g, '<path>')
    .replace(/(?:\/(?:Users|home|root|var|tmp|private)\/)[^\s"'`<>|]*/g, '<path>')
    .replace(/\\\\[^\s"'`<>|]+/g, '<path>')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '<secret>')
    .slice(0, 600);
}

/**
 * The child's environment: only what Windows and the CLI need to find the user's own profile. No ANTHROPIC_* or
 * CLAUDE_* variable, no proxy or endpoint override, no Simployees variable, and a PATH of System32 only.
 */
export function childEnv(src: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const keep = ['SystemRoot', 'SystemDrive', 'windir', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'APPDATA', 'LOCALAPPDATA',
    'TEMP', 'TMP', 'PATHEXT', 'USERNAME', 'ProgramData', 'ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)', 'COMSPEC'];
  const env: Record<string, string> = {};
  for (const k of keep) if (src[k]) env[k] = src[k]!;
  env.PATH = src.SystemRoot ? join(src.SystemRoot, 'System32') : '';
  env.NO_COLOR = '1';
  return env;
}

/**
 * Finds the CLI on the Simployees process PATH (absolute entries only). Never a relative entry, the current folder, or a
 * folder inside the Simployees data folder (employee projects and worktrees live there).
 */
export function resolveExecutable(opts: { path?: string; exclude: string[]; names?: string[] }): string | null {
  const names = opts.names ?? (process.platform === 'win32' ? ['claude.exe'] : ['claude']);
  const excluded = opts.exclude.map((d) => resolve(d).toLowerCase() + sep);
  for (const dir of (opts.path ?? process.env.PATH ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const abs = resolve(dir);
    if (excluded.some((x) => (abs.toLowerCase() + sep).startsWith(x))) continue;
    for (const n of names) {
      const f = join(abs, n);
      try { if (existsSync(f) && statSync(f).isFile()) return f; } catch { /* unreadable entry: skip */ }
    }
  }
  return null;
}

/** How to start the CLI: its file, plus fixed leading arguments (tests run a fake CLI as `node fake.mjs`). */
export interface Cli { exe: string; prefix: string[] }
export const cliAt = (exe: string): Cli => ({ exe, prefix: [] });

export const fingerprint = (exe: string): string => {
  const s = statSync(exe);
  return `${s.size}:${Math.round(s.mtimeMs)}`;
};

const cmp = (a: string, b: string) => {
  const pa = a.split('.').map(Number); const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
};

/** The probes run with no shell, the minimal environment and an empty folder; no model is called. */
function quiet(cli: Cli, args: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), 'simployees-cli-'));
  try {
    return spawnSync(cli.exe, [...cli.prefix, ...args], { cwd, env: childEnv(), encoding: 'utf8', timeout: STATUS_TIMEOUT_MS, windowsHide: true, shell: false, maxBuffer: 1024 * 1024 });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

export function detect(cli: Cli | null): Detection {
  const exe = cli?.exe ?? null;
  const no = (reason: string, next: string, extra: Partial<Detection> = {}): Detection =>
    ({ installed: !!exe, version: null, compatible: false, missingFlags: [], reason, next, ...extra });
  if (!exe) return no('Claude Code is not installed for this Windows user (no claude.exe on the Simployees PATH).', 'Install Claude Code from Anthropic, open a new terminal, then press Check again.');
  const v = quiet(cli!, ['--version']);
  const version = /(\d+\.\d+\.\d+)/.exec(v.stdout ?? '')?.[1] ?? null;
  if (v.status !== 0 || !version) return no('The Claude Code CLI did not report its version.', 'Run "claude --version" in a terminal to check the installation.');
  if (cmp(version, TESTED_VERSION) < 0) return no(`Claude Code ${version} is older than ${TESTED_VERSION}, the version this connector was tested with.`, 'Run "claude update" in a terminal, then press Check again.', { version });
  const help = quiet(cli!, ['--help']);
  const text = `${help.stdout ?? ''}`;
  const missing = REQUIRED_FLAGS.filter((f) => !text.includes(f));
  if (help.status !== 0 || missing.length) {
    return no(`This Claude Code does not offer options Simployees needs to run it safely (${missing.join(', ') || 'help unavailable'}).`, 'Update Claude Code ("claude update"). Simployees will not run it without these options.', { version, missingFlags: missing });
  }
  return { installed: true, version, compatible: true, missingFlags: [], reason: null, next: null };
}

/** Keeps only the allowlisted fields; the raw output never leaves this function. */
export function readSignIn(raw: string): SignIn {
  let j: Record<string, unknown> = {};
  try { j = JSON.parse(raw) as Record<string, unknown>; } catch { /* unreadable: nothing kept */ }
  const s = (v: unknown) => (typeof v === 'string' && /^[\w.-]{1,40}$/.test(v) ? v : null);
  return { loggedIn: j.loggedIn === true, method: s(j.authMethod), provider: s(j.apiProvider), plan: s(j.subscriptionType) };
}

/** Accepts only a first-party Claude plan sign-in; anything that could bill an API key or another provider is refused. */
export function judgeSignIn(si: SignIn): SignInCheck {
  const no = (reason: string, next: string): SignInCheck => ({ ...si, ok: false, reason, next });
  if (!si.loggedIn) return no('The Claude Code CLI is not signed in.', 'Open a terminal, run "claude auth login", sign in with your Claude plan, then press Check again.');
  if (si.provider !== 'firstParty') return no('The CLI is set up for another cloud provider, not a Claude plan.', 'This trial uses only a Claude plan sign-in. Remove the provider setting from the CLI yourself, or leave the connector off.');
  if (si.method !== 'claude.ai') {
    return no(`The CLI signs in with ${si.method === 'api_key' || si.method === 'api_key_helper' ? 'an API key' : si.method === 'oauth_token' ? 'a long-lived token' : 'something other than a Claude plan'}, which can bill API usage.`,
      'In a terminal run "claude auth logout", then "claude auth login" and choose your Claude plan (not the Console).');
  }
  if (!si.plan || !PLANS.has(si.plan)) return no('The signed-in account has no Claude plan that includes Claude Code.', 'Sign in with a Pro, Max, Ultra, Team or Enterprise plan.');
  return { ...si, ok: true, reason: null, next: null };
}

export function checkSignIn(cli: Cli): SignInCheck {
  const r = quiet(cli, ['auth', 'status', '--json']);
  // exit 1 means "not signed in"; the JSON still says so
  return judgeSignIn(readSignIn(r.stdout ?? ''));
}

export type CallFailure = 'quota' | 'auth' | 'offline' | 'refusal' | 'invalid_output' | 'timeout' | 'aborted' | 'too_large' | 'crashed';
export interface CallResult {
  ok: boolean; output?: unknown; model: string | null; ms: number;
  usage: { inputTokens?: number; outputTokens?: number };
  failure?: CallFailure; message?: string;
}

/** Fixed arguments: no built-in tools, no settings files, no MCP, no skills, no saved session, JSON out. */
export function callArgs(o: { schema: object; system: string; model?: string; maxTurns: number }): string[] {
  return [
    '--print', '--restricted', '--safe-mode', '--tools', '', '--strict-mcp-config', '--disable-slash-commands',
    '--no-session-persistence', '--output-format', 'json', '--json-schema', JSON.stringify(o.schema),
    '--max-turns', String(o.maxTurns), '--system-prompt', o.system,
    ...(o.model ? ['--model', o.model] : []),
  ];
}

export function classify(text: string): CallFailure | null {
  if (/usage limit|limit reached|limit will reset|resets? at|out of (extra )?usage|credit balance|quota/i.test(text)) return 'quota';
  if (/not logged in|please run \/login|\/login|authenticat|invalid api key|oauth|unauthori[sz]ed|401/i.test(text)) return 'auth';
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|offline|unable to connect|connection error|overloaded|529|503/i.test(text)) return 'offline';
  return null;
}

/** One call: prompt on stdin, a fresh empty folder, bounded stdout and time; the child tree dies on abort or timeout. */
export function runCall(cli: Cli, o: { prompt: string; schema: object; system: string; model?: string; maxTurns: number; timeoutMs: number }, signal: AbortSignal): Promise<CallResult> {
  const started = Date.now();
  const cwd = mkdtempSync(join(tmpdir(), 'simployees-cli-'));
  return new Promise((done) => {
    let out = ''; let err = ''; let failure: CallFailure | null = null; let settled = false;
    const child = spawn(cli.exe, [...cli.prefix, ...callArgs(o)], { cwd, env: childEnv(), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = (why: CallFailure) => {
      if (!failure) failure = why;
      if (child.pid && process.platform === 'win32') {
        spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
          .on('error', () => child.kill());
      } else child.kill('SIGKILL');
    };
    const timer = setTimeout(() => kill('timeout'), o.timeoutMs);
    const onAbort = () => kill('aborted');
    if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (b: Buffer) => { out += b.toString('utf8'); if (out.length > MAX_STDOUT_BYTES) kill('too_large'); });
    child.stderr.on('data', (b: Buffer) => { if (err.length < 8192) err += b.toString('utf8'); });
    child.stdin.on('error', () => { /* the child may exit before reading everything */ });
    child.stdin.end(o.prompt, 'utf8');
    const finish = (r: CallResult) => {
      if (settled) return; settled = true;
      clearTimeout(timer); signal.removeEventListener('abort', onAbort);
      rmSync(cwd, { recursive: true, force: true });
      done(r);
    };
    child.on('error', (e) => finish({ ok: false, model: null, ms: Date.now() - started, usage: {}, failure: 'crashed', message: scrub(`The CLI could not start: ${e.message}`) }));
    child.on('close', (code) => {
      const ms = Date.now() - started;
      if (failure) {
        const msg = { timeout: `The CLI did not answer within ${Math.round(o.timeoutMs / 1000)} s.`, aborted: 'Stopped.', too_large: 'The CLI output was larger than Simployees accepts.' } as Record<string, string>;
        return finish({ ok: false, model: null, ms, usage: {}, failure, message: msg[failure] ?? failure });
      }
      let j: Record<string, any> | null = null;
      try { j = JSON.parse(out.trim()) as Record<string, any>; } catch { j = null; }
      const model = j?.modelUsage && typeof j.modelUsage === 'object' ? Object.keys(j.modelUsage)[0] ?? null : null;
      const usage = { inputTokens: num(j?.usage?.input_tokens), outputTokens: num(j?.usage?.output_tokens) };
      const text = `${typeof j?.result === 'string' ? j.result : ''} ${err}`;
      if (!j || j.is_error || code !== 0) {
        const kind = classify(text) ?? (j ? 'invalid_output' : code === 0 ? 'invalid_output' : 'crashed');
        return finish({ ok: false, model, ms, usage, failure: kind, message: scrub(text.trim() || `The CLI exited with code ${code}.`) });
      }
      if (j.stop_reason === 'refusal') return finish({ ok: false, model, ms, usage, failure: 'refusal', message: 'The model declined this request.' });
      if (j.structured_output === undefined || j.structured_output === null) {
        return finish({ ok: false, model, ms, usage, failure: 'invalid_output', message: 'The CLI did not return the structured answer Simployees asked for.' });
      }
      finish({ ok: true, output: j.structured_output, model, ms, usage });
    });
  });
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
