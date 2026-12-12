import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * P0 item 3: OS-enforced isolation for every command an employee runs. On Windows each command runs inside an
 * AppContainer (no capabilities: no network at all, not even loopback; no access to the user's files) inside a Job
 * Object (memory and process limits); the box also tracks the process tree, so every descendant ends with the command.
 * Only the employee's own workspace is writable, and only a private copy of the Node runtime is readable besides the
 * system. The box is built from apps/server/sandbox/SimployeesBox.cs with the csc.exe that ships with Windows (no
 * installation) and must pass a self-test before any command runs. If it is unavailable, commands are refused.
 */
export interface Isolation {
  available: boolean;
  mechanism: 'windows-appcontainer+job';
  reason: string | null;
  box?: string;
  nodeDir?: string;
  /** What the self-test observed, e.g. { writeInside: 'allowed', readSibling: 'denied', ... }. */
  probe?: Record<string, string>;
  checkedAt: string;
}

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'sandbox', 'SimployeesBox.cs');
const CSC = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
export const SYSTEM32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
/** The only environment the launcher itself gets (a .NET program needs SystemRoot); the boxed program gets boxEnv. */
export const LAUNCHER_ENV = { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', SystemDrive: process.env.SystemDrive ?? 'C:' };
const run = (file: string, args: string[], env?: NodeJS.ProcessEnv, timeout = 60_000) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    execFile(file, args, { env, timeout, windowsHide: true, encoding: 'utf8' }, (e, stdout, stderr) =>
      resolve({ code: e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : 1) : 0, out: `${stdout}${stderr}` }));
  });

let cached: Promise<Isolation> | undefined;

/** Built once per process, under the OS temp dir (by source hash and Node version), then self-tested. */
export function isolation(cacheRoot = join(tmpdir(), 'simployees-box')): Promise<Isolation> {
  cached ??= check(cacheRoot);
  return cached;
}

/** Tests only: forget the cached result, or put a given one in its place (to test the fail-closed path). */
export function resetIsolationCache(replacement?: Isolation): void {
  cached = replacement ? Promise.resolve(replacement) : undefined;
}

const no = (reason: string): Isolation => ({ available: false, mechanism: 'windows-appcontainer+job', reason, checkedAt: new Date().toISOString() });

async function check(cacheRoot: string): Promise<Isolation> {
  if (process.platform !== 'win32') return no('OS isolation is only implemented with Windows AppContainers; this server is not on Windows.');
  if (!existsSync(CSC)) return no(`The Windows C# compiler (${CSC}) is missing, so the sandbox launcher cannot be built.`);
  if (!existsSync(SRC)) return no('The sandbox launcher source is missing from this build.');
  const hash = createHash('sha256').update(readFileSync(SRC)).digest('hex').slice(0, 16);
  const dir = join(cacheRoot, `box-${hash}`);
  const box = join(dir, 'simployees-box.exe');
  const nodeDir = join(cacheRoot, `node-${process.version}`);
  try {
    mkdirSync(dir, { recursive: true });
    if (!existsSync(box)) {
      const tmp = join(dir, `build-${randomUUID()}.exe`);
      const c = await run(CSC, ['-nologo', '-optimize', `-out:${tmp}`, SRC]);
      if (c.code !== 0 || !existsSync(tmp)) return no(`The sandbox launcher did not build: ${c.out.trim().slice(0, 300)}`);
      try { copyFileSync(tmp, box); } finally { rmSync(tmp, { force: true }); }
    }
    // the box can read only what it is granted: a private copy of the Node runtime it may run (and start again)
    mkdirSync(nodeDir, { recursive: true });
    if (!existsSync(join(nodeDir, 'node.exe'))) {
      const tmp = join(nodeDir, `node-${randomUUID()}.tmp`);
      copyFileSync(process.execPath, tmp);
      try { copyFileSync(tmp, join(nodeDir, 'node.exe')); } finally { rmSync(tmp, { force: true }); }
    }
  } catch (e) {
    return no(`The sandbox could not be prepared: ${(e as Error).message}`);
  }
  const probe = await selfTest(box, nodeDir, cacheRoot);
  const want = { writeInside: 'allowed', readSibling: 'denied', writeOutside: 'denied', readUserFiles: 'denied', loopbackNetwork: 'denied', childProcess: 'allowed' };
  const wrong = Object.entries(want).filter(([k, v]) => probe[k] !== v);
  if (wrong.length) return { ...no(`The sandbox self-test failed: ${wrong.map(([k]) => `${k} was ${probe[k] ?? 'not reported'}`).join(', ')}.`), probe };
  return { available: true, mechanism: 'windows-appcontainer+job', reason: null, box, nodeDir, probe, checkedAt: new Date().toISOString() };
}

/** The environment a boxed command sees: nothing from the server's own environment. */
export function boxEnv(workspace: string, nodeDir: string, extra: Record<string, string> = {}): string[] {
  const tmp = join(workspace, '.simployees-tmp');
  mkdirSync(tmp, { recursive: true });
  const env: Record<string, string> = {
    SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', SystemDrive: process.env.SystemDrive ?? 'C:',
    PATH: `${nodeDir};${SYSTEM32}`, PATHEXT: '.COM;.EXE;.BAT;.CMD',
    TEMP: tmp, TMP: tmp, USERPROFILE: tmp, LOCALAPPDATA: tmp, APPDATA: tmp, HOME: tmp,
    // the box cannot list drive roots, so Node must not resolve the real path of its entry script; and a child process
    // with piped stdio cannot start in an AppContainer (libuv's named pipes are refused), so the test runner runs the
    // test files in its own process
    NODE_OPTIONS: '--preserve-symlinks --preserve-symlinks-main --test-isolation=none',
    NO_COLOR: '1', ...extra,
  };
  return Object.entries(env).flatMap(([k, v]) => ['--env', `${k}=${v}`]);
}

/** A stable AppContainer name per company folder and employee (AppContainer names are at most 64 characters). */
export const containerName = (dataDir: string, employeeId: string) =>
  `simployees.${createHash('sha256').update(`${dataDir}|${employeeId}`).digest('hex').slice(0, 32)}`;

export interface BoxLimits { timeoutMs: number; memMb: number; procs: number }
export const DEFAULT_LIMITS: BoxLimits = { timeoutMs: 120_000, memMb: 2048, procs: 32 };

export function boxArgs(iso: Isolation, o: { name: string; workspace: string; limits: BoxLimits; env?: Record<string, string> }, program: string, args: string[]): string[] {
  return [
    '--name', o.name, '--grant', o.workspace, '--grant-read', iso.nodeDir!,
    '--timeout-ms', String(o.limits.timeoutMs), '--mem-mb', String(o.limits.memMb), '--procs', String(o.limits.procs),
    ...boxEnv(o.workspace, iso.nodeDir!, o.env), '--', program, ...args,
  ];
}

const PROBE = `
const fs = require('fs'), net = require('net'), cp = require('child_process');
const out = {};
const t = (k, f) => { try { f(); out[k] = 'allowed'; } catch { out[k] = 'denied'; } };
const [secret, outside, userDir, port] = process.argv.slice(2);
t('writeInside', () => fs.writeFileSync('inside.txt', 'ok'));
t('readSibling', () => fs.readFileSync(secret));
t('writeOutside', () => fs.writeFileSync(outside, 'x'));
t('readUserFiles', () => fs.readdirSync(userDir));
const r = cp.spawnSync(process.execPath, ['-e', 'process.exit(7)'], { stdio: 'ignore', timeout: 5000 });
out.childProcess = r.status === 7 ? 'allowed' : 'denied';
const s = net.connect(Number(port), '127.0.0.1');
const done = (v) => { out.loopbackNetwork = v; console.log(JSON.stringify(out)); process.exit(0); };
s.on('connect', () => done('allowed')); s.on('error', () => done('denied')); setTimeout(() => done('denied'), 3000);
`;

async function selfTest(box: string, nodeDir: string, cacheRoot: string): Promise<Record<string, string>> {
  const root = join(cacheRoot, `selftest-${randomUUID()}`);
  const ws = join(root, 'ws');
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(root, 'secret.txt'), 'not for the box');
  writeFileSync(join(ws, 'probe.js'), PROBE);
  const server = createServer((c) => c.end());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  try {
    const iso: Isolation = { available: true, mechanism: 'windows-appcontainer+job', reason: null, box, nodeDir, checkedAt: '' };
    const args = boxArgs(iso, { name: `simployees.selftest.${process.pid}`, workspace: ws, limits: { timeoutMs: 20_000, memMb: 512, procs: 8 } },
      join(nodeDir, 'node.exe'), ['probe.js', join(root, 'secret.txt'), join(root, 'outside.txt'), process.env.USERPROFILE ?? 'C:\\Users', String(port)]);
    const r = await run(box, args, LAUNCHER_ENV, 30_000);
    const line = r.out.split(/\r?\n/).find((l) => l.startsWith('{'));
    const probe = line ? JSON.parse(line) as Record<string, string> : { error: r.out.trim().slice(0, 300) || `exit ${r.code}` };
    if (existsSync(join(root, 'outside.txt'))) probe.writeOutside = 'allowed';
    return probe;
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
}
