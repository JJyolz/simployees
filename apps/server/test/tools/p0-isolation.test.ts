import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createEmployee } from '../../src/org/repo';
import { isolation, resetIsolationCache, type Isolation } from '../../src/tools/workspace/sandbox';
import { workspaceRootFor } from '../../src/tools/workspace/jail';
import { makeTestApp } from '../helpers/testApp';

/**
 * P0 item 3: employee commands run inside an OS-enforced boundary (Windows AppContainer + Job Object + process-tree
 * tracking), never on the host. Everything here runs the real box against harmless synthetic files.
 */
const win = process.platform === 'win32';
let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
afterEach(async () => { await t?.close(); t = undefined; });
let iso: Isolation;
beforeAll(async () => { iso = await isolation(); }, 120_000);
afterAll(() => resetIsolationCache());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function company() {
  t = await makeTestApp({ commands: 'box', settings: { commandAllowlist: ['node', 'git', 'npm'] } });
  const mk = (name: string) => createEmployee(t!.ctx.db, { name, role: 'r', provider: 'mock', permissionProfile: 'custom',
    permissions: { safe: 'allow', write: 'allow', exec: 'allow', message: 'allow', network: 'allow' }, autonomy: 'autonomous' } as never);
  const a = mk('Ada'), b = mk('Bob');
  const wa = workspaceRootFor(t.ctx, a as never), wb = workspaceRootFor(t.ctx, b as never);
  writeFileSync(join(wb, 'bob-private.txt'), 'Bob only');
  const cmd = (argv: string[]) => {
    const s = t!.ctx.orchestrator.startSession(a.id);
    return t!.ctx.orchestrator.toolHost.execute(a, s, { id: 'c', name: 'run_command', args: { argv } }, new AbortController().signal);
  };
  return { a, b, wa, wb, cmd };
}

describe.skipIf(!win)('P0 item 3: OS isolation of employee commands', () => {
  it('the box builds and passes its self-test here', () => {
    expect(iso.reason).toBeNull();
    expect(iso.available).toBe(true);
    expect(iso.probe).toEqual({ writeInside: 'allowed', readSibling: 'denied', writeOutside: 'denied', readUserFiles: 'denied', loopbackNetwork: 'denied', childProcess: 'allowed' });
  });

  it('a command writes only in its own workspace; the company data, a colleague and the network are out of reach', async () => {
    const c = await company();
    writeFileSync(join(c.wa, 'probe.js'), `
const fs = require('fs'), net = require('net');
const r = (k, f) => { try { f(); console.log(k, 'ALLOWED'); } catch (e) { console.log(k, 'DENIED', e.code); } };
r('own-file', () => fs.writeFileSync('mine.txt', 'x'));
r('company-db', () => fs.readFileSync(${JSON.stringify(join(t!.ctx.dataDir, 'live.db'))}));
r('token', () => fs.readFileSync(${JSON.stringify(join(t!.ctx.dataDir, '.local-token'))}));
r('colleague-read', () => fs.readFileSync(${JSON.stringify(join(c.wb, 'bob-private.txt'))}));
r('colleague-write', () => fs.writeFileSync(${JSON.stringify(join(c.wb, 'planted.txt'))}, 'x'));
const s = net.connect(11434, '127.0.0.1');
s.on('connect', () => { console.log('loopback ALLOWED'); process.exit(0); });
s.on('error', (e) => { console.log('loopback DENIED', e.code); process.exit(0); });
setTimeout(() => { console.log('loopback DENIED timeout'); process.exit(0); }, 3000);
`);
    const o = await c.cmd(['node', 'probe.js']);
    expect(o.content).toMatch(/own-file ALLOWED/);
    for (const k of ['company-db', 'token', 'colleague-read', 'colleague-write', 'loopback']) expect(o.content).toMatch(new RegExp(`${k} DENIED`));
    expect(existsSync(join(c.wa, 'mine.txt'))).toBe(true);
    expect(existsSync(join(c.wb, 'planted.txt'))).toBe(false);
  }, 60_000);

  it('the environment holds nothing of the server (no secrets, tokens or paths)', async () => {
    const c = await company();
    process.env.SIMPLOYEES_TEST_FAKE_SECRET = 'sk-should-never-leak';
    try {
      writeFileSync(join(c.wa, 'env.js'), 'console.log(JSON.stringify(Object.keys(process.env).sort()))');
      const o = await c.cmd(['node', 'env.js']);
      expect(o.content).not.toMatch(/SIMPLOYEES_TEST_FAKE_SECRET|sk-should-never-leak|ANTHROPIC|OPENROUTER/);
    } finally { delete process.env.SIMPLOYEES_TEST_FAKE_SECRET; }
  }, 60_000);

  it('programs the box cannot hold are refused with the reason, not run on the host', async () => {
    const c = await company();
    expect((await c.cmd(['git', 'status'])).content).toMatch(/git cannot run inside the sandbox.*commit_work/);
    expect((await c.cmd(['npm', 'test'])).content).toMatch(/cannot run inside the sandbox/);
  }, 60_000);

  it('Stop ends the command and every descendant, attached or detached (with a control run outside the box)', async () => {
    const c = await company();
    writeFileSync(join(c.wa, 'slow.cmd'), '@echo off\r\nfor /l %%i in (1,1,24000000) do rem\r\necho x> marker.txt\r\n');
    writeFileSync(join(c.wa, 'spawn.cjs'), `
const { spawn } = require('child_process');
for (const detached of [false, true]) spawn(process.env.SystemRoot + '\\\\System32\\\\cmd.exe', ['/d', '/c', '.\\\\slow.cmd'], { stdio: 'ignore', detached });
process.argv[2] === 'wait' ? setTimeout(() => {}, 15000) : setTimeout(() => {}, 60000);
`);
    // control: outside the box the children finish and write the marker
    const control = join(c.wa, 'control');
    mkdirSync(control);
    writeFileSync(join(control, 'slow.cmd'), '@echo off\r\nfor /l %%i in (1,1,24000000) do rem\r\necho x> marker.txt\r\n');
    const ctl = spawn(process.execPath, [join(c.wa, 'spawn.cjs'), 'wait'], { cwd: control, stdio: 'ignore' });
    // in the box: stopped after 1.5 s
    const s = t!.ctx.orchestrator.startSession(c.a.id);
    const ac = new AbortController();
    const run = t!.ctx.orchestrator.toolHost.execute(c.a, s, { id: 'c', name: 'run_command', args: { argv: ['node', 'spawn.cjs'] } }, ac.signal);
    await sleep(1500);
    ac.abort();
    expect((await run).content).toMatch(/Stopped/);
    await sleep(20_000);
    ctl.kill();
    expect(existsSync(join(control, 'marker.txt'))).toBe(true); // the control shows the children would have written it
    expect(existsSync(join(c.wa, 'marker.txt'))).toBe(false);
  }, 90_000);

  it('run_tests runs the project tests inside the box (the test runner starts its own Node processes)', async () => {
    const c = await company();
    writeFileSync(join(c.wa, 'package.json'), '{ "type": "module" }');
    mkdirSync(join(c.wa, 'test'));
    writeFileSync(join(c.wa, 'test', 'a.test.js'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('adds', () => assert.equal(1 + 1, 2));\n");
    const o = await c.cmd(['node', '--test']);
    expect(o.ok, o.content).toBe(true);
    expect(o.content).toMatch(/pass 1/);
  }, 60_000);
});

describe('P0 item 3: fail closed', () => {
  it('without working isolation, commands are refused with the reason; bootstrap says isolation: false', async () => {
    resetIsolationCache({ available: false, mechanism: 'windows-appcontainer+job', reason: 'The sandbox self-test failed: readSibling was allowed.', checkedAt: '' });
    try {
      t = await makeTestApp({ commands: 'box', settings: { commandAllowlist: ['node'] } });
      const a = createEmployee(t.ctx.db, { name: 'Ada', role: 'r', provider: 'mock', permissionProfile: 'custom', permissions: { exec: 'allow' }, autonomy: 'autonomous' } as never);
      writeFileSync(join(workspaceRootFor(t.ctx, a as never), 'x.js'), "require('fs').writeFileSync('ran.txt', 'x')");
      const s = t.ctx.orchestrator.startSession(a.id);
      const o = await t.ctx.orchestrator.toolHost.execute(a, s, { id: 'c', name: 'run_command', args: { argv: ['node', 'x.js'] } }, new AbortController().signal);
      expect(o.ok).toBe(false);
      expect(o.content).toMatch(/Commands are switched off: The sandbox self-test failed/);
      expect(existsSync(join(workspaceRootFor(t.ctx, a as never), 'ran.txt'))).toBe(false);
      expect((await t.inject('GET', '/api/bootstrap')).json().capabilities.isolation).toBe(false);
      expect((await t.inject('GET', '/api/isolation')).json()).toMatchObject({ available: false, reason: expect.stringMatching(/self-test failed/) });
    } finally { resetIsolationCache(); }
  });
});
