import cp from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TASK_STATUSES } from '@simployees/shared';
import { switchMode } from '../../src/demo/mode';
import { DEMO_COMPANY } from '../../src/demo/seed';
import { makeTestApp } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  await t?.close();
});

/** Tables that carry a `simulated` column: in demo.db every row must have it set. */
const SIMULATED_TABLES = ['employees', 'events', 'messages', 'tasks', 'meetings', 'knowledge', 'workflows', 'workflow_runs', 'approvals'];
const COUNTED = ['employees', 'departments', 'events', 'messages', 'tasks', 'meetings', 'knowledge', 'workflows', 'workflow_runs', 'approvals', 'sessions', 'activations'];

function counts(file: string): Record<string, number> {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Object.fromEntries(COUNTED.map((tb) => [tb, (db.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get() as { n: number }).n]));
  } finally {
    db.close();
  }
}
const fileStat = (file: string) => {
  const s = statSync(file);
  return { size: s.size, mtimeMs: s.mtimeMs };
};

async function liveWithWork() {
  t = await makeTestApp();
  const hire = await t.inject('POST', '/api/employees', { name: 'Real Rita', role: 'Backend engineer', provider: 'mock' });
  expect(hire.statusCode).toBe(201);
  const emp = hire.json() as { id: string };
  expect((await t.inject('POST', '/api/tasks', { title: 'Real task' })).statusCode).toBe(201);
  expect((await t.inject('PATCH', '/api/company', { name: 'Rita Works' })).statusCode).toBe(200);
  return emp;
}

describe('mode switch', () => {
  it('live mode never lists the demo adapter and reports the live mode', async () => {
    t = await makeTestApp();
    const providers = (await t.inject('GET', '/api/providers')).json() as { id: string }[];
    expect(providers.map((p) => p.id)).not.toContain('demo');
    expect((await t.inject('GET', '/api/mode')).json()).toMatchObject({ mode: 'live', switching: false });
    expect((await t.inject('GET', '/api/bootstrap')).json()).toMatchObject({ mode: 'live' });
  });

  it('switching to demo opens a seeded, labelled company where every row is simulated', async () => {
    t = await makeTestApp();
    const res = await t.inject('POST', '/api/mode', { mode: 'demo' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ mode: 'demo' });
    expect(JSON.parse(readFileSync(join(t.ctx.dataDir, 'mode.json'), 'utf8'))).toEqual({ mode: 'demo' });
    expect(existsSync(join(t.ctx.dataDir, 'demo.db'))).toBe(true);

    const boot = (await t.inject('GET', '/api/bootstrap')).json() as {
      mode: string; company: { name: string }; employees: { provider: string; simulated: boolean; avatar: Record<string, unknown> }[];
      departments: unknown[];
    };
    expect(boot.mode).toBe('demo');
    expect(boot.company.name).toBe(DEMO_COMPANY);
    expect(boot.employees).toHaveLength(9);
    expect(boot.departments).toHaveLength(5);
    expect(boot.employees.every((e) => e.provider === 'demo' && e.simulated && Object.keys(e.avatar).length > 0)).toBe(true);
    const providers = (await t.inject('GET', '/api/providers')).json() as { id: string; label: string; available: boolean }[];
    expect(providers).toEqual([expect.objectContaining({ id: 'demo', label: 'Demo (simulated)', available: true })]);

    const raw = t.ctx.db.raw;
    for (const tb of SIMULATED_TABLES) {
      const { n, sim } = raw.prepare(`SELECT COUNT(*) AS n, SUM(simulated) AS sim FROM ${tb}`).get() as { n: number; sim: number };
      expect(n, tb).toBeGreaterThan(0);
      expect(sim, tb).toBe(n);
    }
    const statuses = new Set((raw.prepare('SELECT status FROM tasks').all() as { status: string }[]).map((r) => r.status));
    for (const s of TASK_STATUSES) expect(statuses, s).toContain(s);
    const meeting = raw.prepare("SELECT summary FROM meetings WHERE status = 'ended'").get() as { summary: string };
    expect(JSON.parse(meeting.summary).actionItems.length).toBeGreaterThan(0);
    expect((raw.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'").get() as { n: number }).n).toBeGreaterThan(0);
    expect((raw.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n).toBeGreaterThan(3);

    // the API marks the rows as simulated too
    const tasks = (await t.inject('GET', '/api/tasks')).json() as { simulated?: boolean }[];
    expect(tasks.every((x) => x.simulated === true)).toBe(true);
    const approvals = (await t.inject('GET', '/api/approvals?status=pending')).json() as { simulated?: boolean }[];
    expect(approvals.length).toBeGreaterThan(0);
    expect(approvals.every((x) => x.simulated === true)).toBe(true);

    // seeding is idempotent: switching away and back does not add a second company
    await switchMode(t.ctx, 'live');
    await switchMode(t.ctx, 'demo');
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM employees').get() as { n: number }).n).toBe(9);
  });

  it('demo activity leaves live.db untouched, never uses the network or a process, and switching back restores live data', async () => {
    const rita = await liveWithWork();
    const liveFile = join(t.ctx.dataDir, 'live.db');
    await switchMode(t.ctx, 'demo');
    const before = { stat: fileStat(liveFile), rows: counts(liveFile) };

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const procSpies = (['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const)
      .map((k) => vi.spyOn(cp, k));
    syncBuiltinESMExports();

    // simulated cycles, plus everything the CEO can do in demo mode
    for (let i = 0; i < 24; i++) t.ctx.demo!.tick();
    const pending = (await t.inject('GET', '/api/approvals?status=pending')).json() as { id: string }[];
    expect((await t.inject('POST', `/api/approvals/${pending[0]!.id}`, { decision: 'approve' })).statusCode).toBe(200);
    const hired = await t.inject('POST', '/api/employees', { name: 'Demo Dana', role: 'QA tester', provider: 'demo' });
    expect(hired.statusCode).toBe(201);
    expect(hired.json()).toMatchObject({ provider: 'demo', simulated: true });
    const refused = await t.inject('POST', '/api/employees', { name: 'Real Ray', role: 'QA tester', provider: 'mock' });
    expect(refused.statusCode).toBe(400);
    const task = await t.inject('POST', '/api/tasks', { title: 'Try the demo', assigneeId: (hired.json() as { id: string }).id });
    expect(task.statusCode).toBe(201);
    await t.ctx.orchestrator.onIdle();

    expect(fetchSpy).not.toHaveBeenCalled();
    for (const s of procSpies) expect(s).not.toHaveBeenCalled();
    const raw = t.ctx.db.raw;
    for (const tb of SIMULATED_TABLES) {
      const { n, sim } = raw.prepare(`SELECT COUNT(*) AS n, SUM(simulated) AS sim FROM ${tb}`).get() as { n: number; sim: number };
      expect(sim, tb).toBe(n);
    }
    const kinds = new Set((raw.prepare('SELECT type FROM events').all() as { type: string }[]).map((r) => r.type));
    for (const k of ['activity.changed', 'turn.tool_call', 'message.created', 'task.updated']) expect(kinds, k).toContain(k);
    expect(fileStat(liveFile)).toEqual(before.stat);
    expect(counts(liveFile)).toEqual(before.rows);

    vi.restoreAllMocks();
    syncBuiltinESMExports();
    await switchMode(t.ctx, 'live');
    const boot = (await t.inject('GET', '/api/bootstrap')).json() as { mode: string; company: { name: string }; employees: { id: string; name: string }[] };
    expect(boot.mode).toBe('live');
    expect(boot.company.name).toBe('Rita Works');
    expect(boot.employees.map((e) => e.id)).toEqual([rita.id]);
    expect(counts(liveFile)).toMatchObject({ employees: 1, tasks: 1 });
    expect((t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM events WHERE simulated = 1').get() as { n: number }).n).toBe(0);
    const providers = (await t.inject('GET', '/api/providers')).json() as { id: string }[];
    expect(providers.map((p) => p.id)).toEqual(['mock']);
  });

  it('refuses a second switch while one is running and answers 503 to requests during the swap', async () => {
    t = await makeTestApp();
    let release!: () => void;
    t.ctx.modeHost.prepare = () => new Promise<void>((r) => { release = r; }); // holds the swap open
    const first = switchMode(t.ctx, 'demo');
    await expect(switchMode(t.ctx, 'live')).rejects.toMatchObject({ status: 409 });
    const during = await t.inject('GET', '/api/employees');
    expect(during.statusCode).toBe(503);
    expect(during.json()).toMatchObject({ error: { code: 'switching_mode' } });
    expect((await t.inject('POST', '/api/mode', { mode: 'live' })).statusCode).toBe(409);
    expect((await t.inject('GET', '/api/health')).statusCode).toBe(200);
    await waitFor(() => release !== undefined);
    release();
    await first;
    expect((await t.inject('GET', '/api/employees')).statusCode).toBe(200);
  });

  it('stops running live work before switching', async () => {
    t = await makeTestApp();
    const emp = (await t.inject('POST', '/api/employees', { name: 'Slow Sam', role: 'Engineer', provider: 'mock' })).json() as { id: string };
    t.mock.script(emp.id, [{ delayMs: 60_000 }, { text: 'never' }]);
    t.ctx.orchestrator.enqueue({ employeeId: emp.id, reason: 'test', input: 'go' });
    await waitFor(() => (t.ctx.db.raw.prepare("SELECT COUNT(*) AS n FROM activations WHERE status = 'running'").get() as { n: number }).n === 1);
    await switchMode(t.ctx, 'demo');
    await switchMode(t.ctx, 'live');
    const running = t.ctx.db.raw.prepare("SELECT COUNT(*) AS n FROM activations WHERE status IN ('running', 'queued')").get() as { n: number };
    expect(running.n).toBe(0);
  });

  it('a message being handled when the mode switches is kept for later, not cancelled and not re-run on its own', async () => {
    t = await makeTestApp();
    const emp = (await t.inject('POST', '/api/employees', { name: 'Slow Sam', role: 'Engineer', provider: 'mock' })).json() as { id: string };
    t.mock.script(emp.id, [{ delayMs: 60_000 }]);
    await t.inject('POST', '/api/messages', { recipientId: emp.id, type: 'chat', body: 'keep me' });
    await waitFor(() => (t.ctx.db.raw.prepare("SELECT COUNT(*) AS n FROM activations WHERE status = 'running'").get() as { n: number }).n === 1);
    await switchMode(t.ctx, 'demo');
    await switchMode(t.ctx, 'live');
    expect(t.ctx.db.raw.prepare('SELECT delivery_status AS s FROM messages WHERE recipient_id = ?').all(emp.id)).toEqual([{ s: 'queued' }]);
    expect((t.ctx.db.raw.prepare("SELECT COUNT(*) AS n FROM activations WHERE status IN ('running', 'queued')").get() as { n: number }).n).toBe(0);
  });

  it('runs the demo timer only while a client is connected, and stops it on a switch', async () => {
    t = await makeTestApp();
    t.ctx.modeHost.demoIntervalMs = 10;
    await switchMode(t.ctx, 'demo');
    const demo = t.ctx.demo!;
    expect(demo.running).toBe(false);
    const ws = await t.app.injectWS(`/ws?token=${t.token}`, { headers: { host: '127.0.0.1:4317' } });
    await waitFor(() => demo.running);
    const seq = t.ctx.bus.latestSeq();
    await waitFor(() => t.ctx.bus.latestSeq() > seq + 2);
    ws.terminate();
    await waitFor(() => !demo.running);

    const ws2 = await t.app.injectWS(`/ws?token=${t.token}`, { headers: { host: '127.0.0.1:4317' } });
    await waitFor(() => demo.running);
    const closed = new Promise<{ code: number; frames: string[] }>((resolve) => {
      const frames: string[] = [];
      ws2.on('message', (d: unknown) => frames.push(String(d)));
      ws2.on('close', (code: number) => resolve({ code, frames }));
    });
    await switchMode(t.ctx, 'live');
    expect(demo.running).toBe(false);
    expect(t.ctx.demo).toBeUndefined();
    const { code, frames } = await closed;
    expect(code).toBe(4000);
    expect(frames.map((f) => JSON.parse(f))).toContainEqual({ type: 'mode.changed', mode: 'live' });
  });
});
