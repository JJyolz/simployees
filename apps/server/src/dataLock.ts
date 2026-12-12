import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/** `<dataDir>/simployees.lock` holds `{ pid, startedAt }` of the one server that owns the data folder. */
export const LOCK_FILE = 'simployees.lock';
/** The lock an older build (from before the product was renamed) writes: a running older build still owns the folder. */
export const LEGACY_LOCK_FILE = 'nexus.lock';
/** How far the start time the OS reports may differ from the one the server wrote (clock rounding, startup). */
const START_TOLERANCE_MS = 5000;

export class DataDirLockedError extends Error {
  constructor(public pid: number, public file: string) {
    super(`Simployees is already running on this data folder (pid ${pid}). If Simployees is not running, delete ${file} and start again.`);
  }
}

/** What the OS says about a pid: null when no such process runs; `name: null` when it runs but cannot be inspected. */
export interface ProcessInfo { name: string | null; startedAt?: number }

/** When this process started (ms since epoch). */
export function processStartedAt(): number {
  return Math.round(Date.now() - process.uptime() * 1000);
}

/**
 * Looks a pid up: its image name and start time. One cheap OS call (PowerShell Get-Process on Windows, ps elsewhere),
 * made only when a lock file exists and its pid is alive.
 */
export function inspectProcess(pid: number): ProcessInfo | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return null; // EPERM: it exists, owned by someone else
  }
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.ProcessName + '|' + ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() }`,
      ], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
      const [name, started] = (r.stdout ?? '').trim().split('|');
      if (r.status !== 0 || r.error) return { name: null };
      if (!name) return null;
      return { name, ...(Number(started) ? { startedAt: Number(started) } : {}) };
    }
    const r = spawnSync('ps', ['-p', String(pid), '-o', 'etimes=,comm='], { encoding: 'utf8', timeout: 15_000 });
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(r.stdout ?? '');
    if (!m) return r.status === 1 ? null : { name: null };
    return { name: m[2]!.split('/').pop()!, startedAt: Date.now() - Number(m[1]) * 1000 };
  } catch {
    return { name: null };
  }
}

/**
 * The holder is a running Simployees only if its pid runs a node process that started when the lock says. A reused pid
 * (another program, or node started at another time) is stale. If the process cannot be inspected, it counts as live.
 */
function holderIsLive(lock: { pid: number; startedAt?: number }, inspect: (pid: number) => ProcessInfo | null): boolean {
  const p = inspect(lock.pid);
  if (!p) return false;
  if (p.name === null) return true;
  if (!/^node(\.exe)?$/i.test(p.name)) return false;
  if (lock.startedAt === undefined || p.startedAt === undefined) return true;
  return Math.abs(p.startedAt - lock.startedAt) <= START_TOLERANCE_MS;
}

/**
 * Takes the data folder for this process before anything reads or changes it. Throws DataDirLockedError when a live
 * Simployees holds it; a lock left by a process that is gone (or whose pid now belongs to something else) is taken over.
 * Returns the release function.
 */
export function acquireDataDirLock(
  dataDir: string,
  opts: { pid?: number; startedAt?: number; inspect?: (pid: number) => ProcessInfo | null } = {},
): () => void {
  const pid = opts.pid ?? process.pid;
  const startedAt = opts.startedAt ?? processStartedAt();
  const inspect = opts.inspect ?? inspectProcess;
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, LOCK_FILE);
  const legacy = join(dataDir, LEGACY_LOCK_FILE);
  const old = parseLock(readText(legacy));
  if (old && old.pid !== pid && holderIsLive(old, inspect)) throw new DataDirLockedError(old.pid, legacy);
  if (old) rmSync(legacy, { force: true }); // left by an older build that is gone
  for (let tries = 0; tries < 3; tries++) {
    let fd: number;
    try {
      fd = openSync(file, 'wx'); // exclusive: fails when the file exists
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const holder = parseLock(readText(file));
      if (holder && holder.pid !== pid && holderIsLive(holder, inspect)) throw new DataDirLockedError(holder.pid, file);
      rmSync(file, { force: true }); // stale (or ours): take it over
      continue;
    }
    writeSync(fd, JSON.stringify({ pid, startedAt }));
    closeSync(fd);
    return () => {
      if (parseLock(readText(file))?.pid === pid) rmSync(file, { force: true });
    };
  }
  throw new Error(`Could not take the lock file ${file}`);
}

/** `{ pid, startedAt }`, or a bare pid (older locks). */
function parseLock(text: string): { pid: number; startedAt?: number } | null {
  try {
    const v = JSON.parse(text) as unknown;
    if (typeof v === 'number') return Number.isInteger(v) ? { pid: v } : null;
    const o = v as { pid?: unknown; startedAt?: unknown };
    if (!Number.isInteger(o?.pid)) return null;
    return { pid: o.pid as number, ...(typeof o.startedAt === 'number' ? { startedAt: o.startedAt } : {}) };
  } catch {
    return null;
  }
}

function readText(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}
