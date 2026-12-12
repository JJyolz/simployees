import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkAnthropicKey, checkClaudeCli, checkDataDir, checkDeps, checkGit, checkNode, checkOllama, checkPort,
  exitCode, formatReport, isPortFree, type CheckResult,
} from '../../../../scripts/doctor-lib';

const temps: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'simployees-doctor-')); temps.push(d); return d; };
afterEach(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const result = (over: Partial<CheckResult>): CheckResult => ({ id: 'x', label: 'x', required: true, ok: true, detail: '', ...over });

describe('doctor checks', () => {
  it('node: passes on 24 and later, fails below with a fix', () => {
    expect(checkNode('v24.18.0').ok).toBe(true);
    expect(checkNode('v26.0.1').ok).toBe(true);
    const old = checkNode('v22.12.0');
    expect(old).toMatchObject({ ok: false, required: true });
    expect(old.fix).toMatch(/Node 24/);
  });

  it('git: ok with a version, fail with a fix when the command is missing', () => {
    expect(checkGit(() => 'git version 2.50.0.windows.1')).toMatchObject({ ok: true, required: true });
    expect(checkGit(() => null)).toMatchObject({ ok: false, required: true, fix: expect.stringMatching(/git-scm/i) });
  });

  it('npm deps: fail with the npm ci fix when node_modules is incomplete', () => {
    const root = tmp();
    expect(checkDeps(root)).toMatchObject({ ok: false, fix: expect.stringContaining('npm ci') });
    mkdirSync(join(root, 'node_modules/fastify'), { recursive: true });
    mkdirSync(join(root, 'node_modules/tsx'), { recursive: true });
    expect(checkDeps(root).ok).toBe(true);
  });

  it('npm deps: before an install they are only a note, so setup can run npm ci', () => {
    const r = checkDeps(tmp(), { required: false });
    expect(r).toMatchObject({ ok: false, required: false });
    expect(exitCode([r])).toBe(0);
  });

  it('ollama: an exact name match only, not a longer tag like qwen2.5:7b-instruct', async () => {
    const r = await checkOllama('http://127.0.0.1:11434', 'qwen2.5:7b', async () => ({ models: [{ name: 'qwen2.5:7b-instruct' }] }));
    expect(r.ok).toBe(false);
  });

  it('port: free is ok, in use by something else is a failure, in use by Simployees is ok and says so', async () => {
    expect(await checkPort(4317, { isFree: async () => true, isSimployees: async () => false })).toMatchObject({ ok: true });
    const busy = await checkPort(4317, { isFree: async () => false, isSimployees: async () => false });
    expect(busy).toMatchObject({ ok: false, required: true });
    expect(busy.fix).toMatch(/SIMPLOYEES_PORT/);
    const mine = await checkPort(4317, { isFree: async () => false, isSimployees: async () => true });
    expect(mine.ok).toBe(true);
    expect(mine.detail).toContain('Simployees is already running');
  });

  it('port: the real probe sees a busy port and does not keep a free one', async () => {
    const holder = net.createServer();
    await new Promise<void>((r) => holder.listen(0, '127.0.0.1', r));
    const port = (holder.address() as net.AddressInfo).port;
    expect(await isPortFree(port)).toBe(false);
    await new Promise((r) => holder.close(r));
    expect(await isPortFree(port)).toBe(true);
    // not held afterwards: we can listen on it straight away
    const again = net.createServer();
    await new Promise<void>((r, j) => { again.once('error', j); again.listen(port, '127.0.0.1', r); });
    await new Promise((r) => again.close(r));
  });

  it('data dir: writable (created if missing, probe file removed) or a failure with the folder in the fix', () => {
    const root = tmp();
    const dir = join(root, 'data');
    expect(checkDataDir(dir)).toMatchObject({ ok: true, required: true });
    writeFileSync(join(root, 'a-file'), 'x');
    const bad = checkDataDir(join(root, 'a-file'));
    expect(bad.ok).toBe(false);
    expect(bad.fix).toContain('SIMPLOYEES_DATA_DIR');
  });

  it('ollama: informational; reports unreachable, missing model, and ready', async () => {
    const down = await checkOllama('http://127.0.0.1:11434', 'qwen2.5:7b', async () => { throw new Error('ECONNREFUSED'); });
    expect(down).toMatchObject({ ok: false, required: false });
    expect(down.fix).toMatch(/ollama/i);
    const noModel = await checkOllama('http://127.0.0.1:11434', 'qwen2.5:7b', async () => ({ models: [{ name: 'llama3:8b' }] }));
    expect(noModel).toMatchObject({ ok: false, required: false, fix: 'ollama pull qwen2.5:7b' });
    const ready = await checkOllama('http://127.0.0.1:11434', 'qwen2.5:7b', async () => ({ models: [{ name: 'qwen2.5:7b' }] }));
    expect(ready.ok).toBe(true);
  });

  it('ollama: refuses to contact a non-loopback address', async () => {
    let called = false;
    const r = await checkOllama('http://example.com:11434', 'qwen2.5:7b', async () => { called = true; return { models: [] }; });
    expect(called).toBe(false);
    expect(r.ok).toBe(false);
  });

  it('claude cli: informational', () => {
    expect(checkClaudeCli(() => '2.1.0 (Claude Code)')).toMatchObject({ ok: true, required: false });
    expect(checkClaudeCli(() => null)).toMatchObject({ ok: false, required: false });
  });

  it('anthropic key: yes or no only, never the value', () => {
    const dir = tmp();
    const secret = 'sk-ant-SECRETSECRETSECRET1234567890';
    expect(checkAnthropicKey(dir, {})).toMatchObject({ ok: false, required: false, detail: 'no' });
    writeFileSync(join(dir, 'secrets.json'), JSON.stringify({ anthropic: { apiKey: secret, savedAt: 'x' } }));
    const fromFile = checkAnthropicKey(dir, {});
    expect(fromFile).toMatchObject({ ok: true, detail: 'yes' });
    const fromEnv = checkAnthropicKey(tmp(), { ANTHROPIC_API_KEY: secret });
    expect(fromEnv).toMatchObject({ ok: true, detail: 'yes' });
    const text = JSON.stringify([fromFile, fromEnv, checkAnthropicKey(dir, {})]) + formatReport([fromFile, fromEnv]);
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('sk-ant');
  });

  it('anthropic key: a broken secrets file counts as no, without throwing', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'secrets.json'), '{ not json');
    expect(checkAnthropicKey(dir, {})).toMatchObject({ ok: false, detail: 'no' });
  });
});

describe('doctor report', () => {
  it('exits 1 only when a required item fails', () => {
    expect(exitCode([result({}), result({ required: false, ok: false, fix: 'x' })])).toBe(0);
    expect(exitCode([result({}), result({ ok: false, fix: 'x' })])).toBe(1);
  });

  it('prints a fix line under each failing item and none under passing ones', () => {
    const text = formatReport([
      result({ label: 'Node', ok: true, detail: 'v24' }),
      result({ label: 'Git', ok: false, detail: 'not found', fix: 'Install Git' }),
      result({ label: 'Ollama', required: false, ok: false, detail: 'down', fix: 'Start Ollama' }),
    ]);
    expect(text).toContain('Fix: Install Git');
    expect(text).toContain('Fix: Start Ollama');
    expect(text.match(/Fix:/g)).toHaveLength(2);
    expect(text).toMatch(/FAIL.*Git/);
    expect(text).toMatch(/NOTE.*Ollama/);
  });
});

describe('doctor.mjs on an old Node', () => {
  it('prints a clear Node 24 failure and exits 1 instead of crashing on the import', () => {
    const script = resolve(fileURLToPath(new URL('../../../../scripts/doctor.mjs', import.meta.url)));
    const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, SIMPLOYEES_DOCTOR_NODE_VERSION: 'v20.11.0' } });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/FAIL.*Node/);
    expect(r.stdout).toMatch(/Install Node 24/);
    expect(r.stderr).not.toMatch(/ERR_UNKNOWN_FILE_EXTENSION/);
  });
});
