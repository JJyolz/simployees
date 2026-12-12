import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

// Task 24: a crash must not leave anything looking alive. This spec runs its own server on its own port and temp
// data dir (not the shared servers), makes work that is mid-turn and waiting for approval, kills the server process
// tree hard, restarts it on the same data dir, and checks what the boot reconciliation left behind.
// Task 25: boot recovery then gives each active employee with pending work one activation. Both employees are paused
// before the crash (Pause lets the running turn go on), so the reconciled state can be checked; resuming Rhea afterwards
// shows her assigned task picked up again exactly once.
const PORT = 4392;
const BASE = `http://127.0.0.1:${PORT}`;
const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const shot = (name: string) => `tests/e2e/screenshots/${name}.png`;

test.use({ baseURL: BASE, viewport: { width: 1440, height: 900 } });

let dataDir = '';
let server: ChildProcess | undefined;

function start() {
  server = spawn(process.execPath, [join(REPO, 'node_modules/tsx/dist/cli.mjs'), join(REPO, 'apps/server/src/main.ts')], {
    cwd: REPO,
    stdio: 'ignore',
    env: {
      ...process.env, SIMPLOYEES_DATA_DIR: dataDir, SIMPLOYEES_PORT: String(PORT), SIMPLOYEES_TEST_PROVIDER: 'mock',
      SIMPLOYEES_TEST_SKIP_WIZARD: '1', SIMPLOYEES_MOCK_SCRIPT: join(REPO, 'tests/e2e/fixtures/restart.json'),
    },
  });
}

/** A crash, not a clean shutdown: the whole process tree is killed with no chance to run shutdown code. */
async function killHard() {
  const child = server!;
  if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)]);
  else child.kill('SIGKILL');
  await new Promise((r) => (child.exitCode !== null ? r(null) : child.once('exit', r)));
  server = undefined;
}

async function waitHealthy() {
  await expect.poll(async () => {
    try { return (await fetch(`${BASE}/api/health`)).ok; } catch { return false; }
  }, { timeout: 60_000 }).toBe(true);
}

const token = () => readFileSync(join(dataDir, '.local-token'), 'utf8').trim();
async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method, headers: { 'x-simployees-token': token(), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

test.beforeAll(() => { dataDir = mkdtempSync(join(tmpdir(), 'simployees-restart-')); });
test.afterAll(async () => {
  if (server) await killHard();
  rmSync(dataDir, { recursive: true, force: true });
});

test('after a hard kill and restart the data is there and nothing looks alive', async ({ page }) => {
  start();
  await waitHealthy();

  // data: two employees, a department, a task and a message
  const dep = await api<{ id: string; name: string }>('POST', '/api/departments', { name: 'Restart Labs' });
  const rhea = await api<{ id: string }>('POST', '/api/employees', { name: 'Rhea', role: 'Planner who writes plans', provider: 'mock', departmentId: dep.id });
  const soren = await api<{ id: string }>('POST', '/api/employees', { name: 'Soren', role: 'Engineer who builds slowly', provider: 'mock' });
  await api('POST', '/api/tasks', { title: 'Write the plan', assigneeId: rhea.id }); // Rhea asks to write plan.md
  await api('POST', '/api/messages', { recipientId: soren.id, type: 'chat', body: 'Please start on the long job.' }); // Soren is mid-turn

  // before the crash: one turn is waiting for approval, one is running
  await expect.poll(async () => (await api<{ status: string }[]>('GET', '/api/approvals?status=pending')).length).toBe(1);
  const status = async (id: string) => (await api<{ status: string }[]>('GET', `/api/employees/${id}/sessions`))[0]?.status;
  await expect.poll(() => status(rhea.id)).toBe('waiting_approval');
  await expect.poll(() => status(soren.id)).toBe('running');
  for (const id of [rhea.id, soren.id]) await api('POST', `/api/employees/${id}/pause`, {}); // the turns keep running

  await killHard();
  start();
  await waitHealthy();

  // data survived
  expect((await api<{ name: string }[]>('GET', '/api/employees')).map((e) => e.name).sort()).toEqual(['Rhea', 'Soren']);
  expect((await api<{ name: string }[]>('GET', '/api/departments')).map((d) => d.name)).toContain('Restart Labs');
  expect((await api<{ title: string }[]>('GET', '/api/tasks')).map((t) => t.title)).toContain('Write the plan');
  const inbox = await api<{ body: string }[]>('GET', `/api/employees/${soren.id}/inbox`);
  expect(inbox.map((m) => m.body)).toContain('Please start on the long job.');

  // reconciliation: sessions disconnected (never active), activations interrupted, the approval expired
  expect(await status(rhea.id)).toBe('disconnected');
  expect(await status(soren.id)).toBe('disconnected');
  for (const id of [rhea.id, soren.id]) {
    const sessions = await api<{ status: string }[]>('GET', `/api/employees/${id}/sessions`);
    expect(sessions.map((s) => s.status)).not.toContain('running');
    expect(sessions.map((s) => s.status)).not.toContain('waiting_approval');
    expect((await api<{ activations: { interrupted: number } }>('GET', `/api/employees/${id}/metrics`)).activations.interrupted).toBeGreaterThan(0);
  }
  expect((await api<{ status: string }[]>('GET', '/api/approvals')).map((a) => a.status)).toEqual(['expired']);
  expect(await api<{ status: string }[]>('GET', '/api/approvals?status=pending')).toHaveLength(0);

  // the screen agrees
  await page.goto('/employees');
  for (const name of ['Rhea', 'Soren']) {
    const row = page.getByRole('row').filter({ has: page.getByRole('button', { name: `Open ${name}` }) });
    await expect(row).toContainText('Disconnected');
    await expect(row).not.toContainText('Running');
  }
  await page.screenshot({ path: shot('m7-restart'), animations: 'disabled' });

  // un-pausing gives Rhea's unfinished task one new turn: she asks for the approval again, once
  await api('POST', `/api/employees/${rhea.id}/resume`, {});
  await expect.poll(async () => (await api<{ status: string }[]>('GET', '/api/approvals?status=pending')).length).toBe(1);
  await expect.poll(() => status(rhea.id)).toBe('waiting_approval');
  expect(await status(soren.id)).toBe('disconnected'); // still paused: his queued message waits
});
