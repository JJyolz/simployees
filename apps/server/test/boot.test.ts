import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { bootErrorMessage } from '../src/boot';
import { acquireDataDirLock, DataDirLockedError, inspectProcess, LEGACY_LOCK_FILE, LOCK_FILE, processStartedAt } from '../src/dataLock';

/** Task 25 wave A: R1 / ARCH-8 (one server per data folder) and R10 (one-line startup errors). */

const server = resolve(fileURLToPath(new URL('..', import.meta.url)));
const tsx = resolve(server, '../../node_modules/tsx/dist/cli.mjs');
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'simployees-boot-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Runs the real server entry point; every case here exits before it would listen. */
function boot(env: Record<string, string>) {
  const r = spawnSync(process.execPath, [tsx, 'src/main.ts'], {
    cwd: server, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, SIMPLOYEES_PORT: '4599', SIMPLOYEES_TEST_PROVIDER: '', ...env },
  });
  const out = `${r.stdout}${r.stderr}`.split(/\r?\n/).filter((l) => l.trim() && !/ExperimentalWarning|--trace-warnings/.test(l));
  return { code: r.status, out };
}

describe('data folder lock', () => {
  const lockMsg = (dir: string, pid: number) =>
    `Simployees is already running on this data folder (pid ${pid}). If Simployees is not running, delete ${join(dir, LOCK_FILE)} and start again.`;

  it('an older build (from before the rename) running on the folder still blocks it; its stale lock is cleared', () => {
    const dir = tmp();
    writeFileSync(join(dir, LEGACY_LOCK_FILE), JSON.stringify({ pid: 111, startedAt: 1000 }));
    const old111 = (pid: number) => (pid === 111 ? { name: 'node', startedAt: 1000 } : null);
    expect(() => acquireDataDirLock(dir, { pid: 222, startedAt: 2000, inspect: old111 })).toThrow(new DataDirLockedError(111, join(dir, LEGACY_LOCK_FILE)));
    expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
    const release = acquireDataDirLock(dir, { pid: 222, startedAt: 2000, inspect: () => null }); // the old build is gone
    expect(existsSync(join(dir, LEGACY_LOCK_FILE))).toBe(false);
    release();
  });

  it('takes the lock, refuses a live Simployees holder, takes over a stale one, and releases', () => {
    const dir = tmp();
    const simployees111 = (pid: number) => (pid === 111 ? { name: 'node', startedAt: 1000 } : null);
    const release = acquireDataDirLock(dir, { pid: 111, startedAt: 1000, inspect: () => null });
    expect(JSON.parse(readFileSync(join(dir, LOCK_FILE), 'utf8'))).toEqual({ pid: 111, startedAt: 1000 });
    expect(() => acquireDataDirLock(dir, { pid: 222, startedAt: 2000, inspect: simployees111 })).toThrow(new DataDirLockedError(111, join(dir, LOCK_FILE)));
    expect(() => acquireDataDirLock(dir, { pid: 222, startedAt: 2000, inspect: simployees111 })).toThrow(lockMsg(dir, 111));
    const release2 = acquireDataDirLock(dir, { pid: 333, startedAt: 3000, inspect: () => null }); // 111 is gone: stale
    expect(JSON.parse(readFileSync(join(dir, LOCK_FILE), 'utf8')).pid).toBe(333);
    release(); // not ours any more: leaves it
    expect(existsSync(join(dir, LOCK_FILE))).toBe(true);
    release2();
    expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
  });

  it('I-2: a reused pid is not mistaken for Simployees (another program, or node started at another time)', () => {
    const dir = tmp();
    acquireDataDirLock(dir, { pid: 111, startedAt: 1000, inspect: () => null });
    // Windows reused pid 111 for another program
    expect(() => acquireDataDirLock(dir, { pid: 222, startedAt: 2000, inspect: () => ({ name: 'svchost', startedAt: 1000 }) })).not.toThrow();
    // or for a node process that started at a different time
    acquireDataDirLock(dir, { pid: 111, startedAt: 1000, inspect: () => null });
    expect(() => acquireDataDirLock(dir, { pid: 222, startedAt: 2000, inspect: () => ({ name: 'node', startedAt: 999_999 }) })).not.toThrow();
    // an old plain-pid lock held by node is still respected
    writeFileSync(join(dir, LOCK_FILE), '111');
    expect(() => acquireDataDirLock(dir, { pid: 222, startedAt: 2000, inspect: () => ({ name: 'node.exe', startedAt: 5 }) })).toThrow(DataDirLockedError);
  });

  it('the real process probe sees this test process as node with its start time', () => {
    const me = inspectProcess(process.pid);
    expect(me?.name?.toLowerCase()).toMatch(/^node(\.exe)?$/);
    expect(Math.abs(me!.startedAt! - processStartedAt())).toBeLessThan(3000);
    expect(inspectProcess(2 ** 30)).toBeNull();
  });

  it('a second server on the same data folder exits with one line and changes nothing', () => {
    const dir = tmp();
    const held = JSON.stringify({ pid: process.pid, startedAt: processStartedAt() }); // this test process "is" the first server
    writeFileSync(join(dir, LOCK_FILE), held);
    const r = boot({ SIMPLOYEES_DATA_DIR: dir });
    expect(r.code).toBe(1);
    expect(r.out).toEqual([lockMsg(dir, process.pid)]);
    expect(existsSync(join(dir, 'live.db'))).toBe(false); // nothing was opened, let alone reconciled
    expect(readFileSync(join(dir, LOCK_FILE), 'utf8')).toBe(held);
  });

  it('a port in use is found before the company opens', async () => {
    const dir = tmp();
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
    const port = (blocker.address() as net.AddressInfo).port;
    try {
      const r = boot({ SIMPLOYEES_DATA_DIR: dir, SIMPLOYEES_PORT: String(port) });
      expect(r.code).toBe(1);
      expect(r.out).toHaveLength(1);
      expect(r.out[0]).toContain(`Port ${port} is already in use`);
      expect(existsSync(join(dir, 'live.db'))).toBe(false);
      expect(existsSync(join(dir, LOCK_FILE))).toBe(false); // released on the way out
    } finally {
      blocker.close();
    }
  });
});

describe('R10: bad startup configuration prints one line, no stack', () => {
  it('SIMPLOYEES_PORT=abc', () => {
    const r = boot({ SIMPLOYEES_DATA_DIR: tmp(), SIMPLOYEES_PORT: 'abc' });
    expect(r.code).toBe(1);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatch(/SIMPLOYEES_PORT/);
  });

  it('a data folder under a file', () => {
    const file = join(tmp(), 'afile');
    writeFileSync(file, 'x');
    const r = boot({ SIMPLOYEES_DATA_DIR: join(file, 'data') });
    expect(r.code).toBe(1);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toContain(join(file, 'data'));
  });

  it('known failures get a plain sentence with the fix', () => {
    const cfg = { host: '127.0.0.1', port: 4317, dataDir: 'D:/simployees', allowRemote: false };
    const err = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});
    expect(bootErrorMessage(err('listen EADDRINUSE', 'EADDRINUSE'), cfg)).toMatch(/Port 4317 is already in use.*SIMPLOYEES_PORT/);
    expect(bootErrorMessage(err("ENOENT: no such file or directory, mkdir 'Q:\\x'", 'ENOENT'), cfg)).toMatch(/D:\/simployees.*SIMPLOYEES_DATA_DIR/);
    expect(bootErrorMessage(err('file is not a database'), cfg)).toMatch(/D:\/simployees.*not a Simployees database/);
    expect(bootErrorMessage(err('database is locked'), cfg)).toMatch(/locked/);
    expect(bootErrorMessage(new DataDirLockedError(42, 'D:/simployees/simployees.lock'), cfg)).toBe('Simployees is already running on this data folder (pid 42). If Simployees is not running, delete D:/simployees/simployees.lock and start again.');
    for (const m of [bootErrorMessage(err('a\n    at x'), cfg), bootErrorMessage(err('x'), undefined)]) expect(m).not.toContain('\n');
  });
});
