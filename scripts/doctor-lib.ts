// Pure check logic for scripts/doctor.mjs. Plain Node (type stripping), builtins only.
// Touches nothing outside this folder, the data dir probe and 127.0.0.1. Never returns or prints a secret.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';

export interface CheckResult {
  id: string;
  label: string;
  /** A failing required item makes doctor exit 1; the others are notes. */
  required: boolean;
  ok: boolean;
  detail: string;
  fix?: string;
}

/** Runs a command and returns its trimmed output, or null if it could not run. */
export type RunCommand = () => string | null;

export const DEFAULT_MODEL = 'qwen2.5:7b';
export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

export function checkNode(version: string): CheckResult {
  const major = Number(/^v?(\d+)/.exec(version)?.[1] ?? 0);
  const ok = major >= 24;
  return {
    id: 'node', label: 'Node.js 24 or newer', required: true, ok, detail: version,
    fix: ok ? undefined : 'Install Node 24 or newer from https://nodejs.org, then open a new terminal.',
  };
}

export function checkGit(run: RunCommand): CheckResult {
  const out = run();
  return {
    id: 'git', label: 'Git', required: true, ok: out !== null, detail: out ?? 'not found',
    fix: out === null ? 'Install Git from https://git-scm.com/download/win, then open a new terminal.' : undefined,
  };
}

/** `required: false` is for setup's first run, before `npm ci` has had a chance to install them. */
export function checkDeps(repoRoot: string, opts: { required?: boolean } = {}): CheckResult {
  const ok = ['fastify', 'tsx'].every((p) => existsSync(join(repoRoot, 'node_modules', p)));
  return {
    id: 'deps', label: 'npm packages installed', required: opts.required ?? true, ok, detail: ok ? 'found' : 'missing',
    fix: ok ? undefined : 'Run: npm ci   (or npm run setup)',
  };
}

export interface PortProbes {
  isFree(port: number): Promise<boolean>;
  /** True if GET /api/health on that port answers like Simployees. */
  isSimployees(port: number): Promise<boolean>;
}

export async function checkPort(port: number, probes: PortProbes): Promise<CheckResult> {
  const base = { id: 'port', label: `Port ${port} free`, required: true };
  if (await probes.isFree(port)) return { ...base, ok: true, detail: 'free' };
  if (await probes.isSimployees(port)) return { ...base, ok: true, detail: `Simployees is already running at http://127.0.0.1:${port}` };
  return {
    ...base, ok: false, detail: 'in use by another program',
    fix: `Close the other program, or pick another port: set SIMPLOYEES_PORT=4400 (PowerShell: $env:SIMPLOYEES_PORT = '4400').`,
  };
}

/** Listens on the port, then closes it before answering: the port is not held afterwards. */
export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

export async function isSimployeesRunning(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await res.json()) as { ok?: unknown };
    return res.ok && body.ok === true;
  } catch {
    return false;
  }
}

export function checkDataDir(dir: string): CheckResult {
  const base = { id: 'data', label: 'Data folder writable', required: true };
  try {
    mkdirSync(dir, { recursive: true });
    const probe = join(dir, `.doctor-${process.pid}.tmp`);
    writeFileSync(probe, 'ok');
    rmSync(probe, { force: true });
    return { ...base, ok: true, detail: dir };
  } catch (e) {
    return {
      ...base, ok: false, detail: `${dir}: ${(e as NodeJS.ErrnoException).code ?? 'cannot write'}`,
      fix: 'Pick a folder you can write to: set SIMPLOYEES_DATA_DIR to it (PowerShell: $env:SIMPLOYEES_DATA_DIR = "D:\\simployees-data").',
    };
  }
}

const isLoopback = (url: string) => {
  try { return ['127.0.0.1', 'localhost'].includes(new URL(url).hostname); } catch { return false; }
};

/** `getTags` fetches Ollama's /api/tags JSON. Only a loopback address is ever contacted. */
export async function checkOllama(
  url: string, model: string, getTags: (url: string) => Promise<{ models?: { name: string }[] }>,
): Promise<CheckResult> {
  const base = { id: 'ollama', label: `Ollama with ${model}`, required: false };
  if (!isLoopback(url)) return { ...base, ok: false, detail: `${url} is not a local address, not checked`, fix: 'Point Ollama at 127.0.0.1.' };
  try {
    const names = ((await getTags(url)).models ?? []).map((m) => m.name);
    if (names.some((n) => n === model || n === `${model}:latest`)) return { ...base, ok: true, detail: 'running, model pulled' };
    return { ...base, ok: false, detail: 'running, model not pulled', fix: `ollama pull ${model}` };
  } catch {
    return { ...base, ok: false, detail: `not reachable at ${url}`, fix: 'Install Ollama from https://ollama.com and start it (only needed to run local employees).' };
  }
}

export function fetchOllamaTags(url: string): Promise<{ models?: { name: string }[] }> {
  return fetch(new URL('/api/tags', url), { signal: AbortSignal.timeout(2500) }).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json() as Promise<{ models?: { name: string }[] }>;
  });
}

export function checkClaudeCli(run: RunCommand): CheckResult {
  const out = run();
  return {
    id: 'claude-cli', label: 'Claude Code CLI', required: false, ok: out !== null, detail: out ?? 'not found',
    fix: out === null ? 'Optional. Simployees does not need it: Claude employees use the bundled SDK and an API key.' : undefined,
  };
}

/** Answers yes or no. The key itself is never returned, logged or echoed. */
export function checkAnthropicKey(dataDir: string, env: Record<string, string | undefined>): CheckResult {
  let configured = Boolean(env.ANTHROPIC_API_KEY);
  if (!configured) {
    try {
      const store = JSON.parse(readFileSync(join(dataDir, 'secrets.json'), 'utf8')) as { anthropic?: { apiKey?: unknown } };
      configured = typeof store.anthropic?.apiKey === 'string' && store.anthropic.apiKey.length > 0;
    } catch { /* missing or unreadable file: not configured */ }
  }
  return {
    id: 'anthropic-key', label: 'Anthropic API key configured', required: false, ok: configured, detail: configured ? 'yes' : 'no',
    fix: configured ? undefined : 'Optional. To use Claude employees, paste a key in Settings after you start Simployees.',
  };
}

export const exitCode = (results: CheckResult[]): 0 | 1 => (results.some((r) => r.required && !r.ok) ? 1 : 0);

export function formatReport(results: CheckResult[]): string {
  const lines: string[] = [];
  for (const r of results) {
    const tag = r.ok ? ' OK ' : r.required ? 'FAIL' : 'NOTE';
    lines.push(`[${tag}] ${r.label}: ${r.detail}`);
    if (!r.ok && r.fix) lines.push(`       Fix: ${r.fix}`);
  }
  const failed = results.filter((r) => r.required && !r.ok).length;
  lines.push('', failed ? `${failed} required item(s) failed.` : 'All required checks passed.');
  return lines.join('\n');
}
