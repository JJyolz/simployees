import cp from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { switchMode } from '../../src/demo/mode';
import type { RuntimeAdapter, TurnRequest, TurnResult, TurnSink } from '../../src/runtime/types';
import { getSettings } from '../../src/settings';
import { makeTestApp } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  await t?.close();
});

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((r) => { open = r; });
  return { opened, open };
};

function snapshot(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    const s = statSync(file);
    return {
      size: s.size, mtimeMs: s.mtimeMs, events: n('SELECT COUNT(*) AS n FROM events'), activations: n('SELECT COUNT(*) AS n FROM activations'),
      messages: n('SELECT COUNT(*) AS n FROM messages'), employees: n('SELECT COUNT(*) AS n FROM employees'),
      wizardStep: (db.prepare("SELECT value FROM settings WHERE key = 'wizardStep'").get() as { value: string } | undefined)?.value ?? null,
    };
  } finally {
    db.close();
  }
}

describe('work that outlives a mode switch', () => {
  it('a turn that ignores the stop finishes into neither database and does not crash the server', async () => {
    const hold = gate();
    let started = false;
    // a provider that ignores the abort signal: its turn outlives the 2 s + 2 s stop budget
    const stubborn: RuntimeAdapter = {
      id: 'mock', label: 'Stubborn (test)', capabilities: { resume: false, interrupt: false, usage: 'estimated' },
      probe: async () => ({ available: true, detail: 'ok', models: ['mock'] }),
      async runTurn(req: TurnRequest, sink: TurnSink): Promise<TurnResult> {
        started = true;
        await hold.opened;
        sink.text('late words');
        sink.toolCall({ id: 'late_1', name: 'read_file', args: { path: 'x' } });
        return { status: 'ok', finalText: 'late words', history: [...req.history, { role: 'assistant', content: 'late words' }], usage: { kind: 'estimated' } };
      },
    };
    t = await makeTestApp({ adapters: [stubborn], orchestrator: { heartbeatMs: 20, textFlushMs: 10 } });
    const emp = (await t.inject('POST', '/api/employees', { name: 'Late Lou', role: 'Engineer', provider: 'mock' })).json() as { id: string };
    const act = t.ctx.orchestrator.enqueue({ employeeId: emp.id, reason: 'test', input: 'go' })!;
    await waitFor(() => started);
    const sessionId = (t.ctx.db.raw.prepare('SELECT session_id AS s FROM activations WHERE id = ?').get(act.id) as { s: string }).s;

    await switchMode(t.ctx, 'demo');
    const live = snapshot(join(t.ctx.dataDir, 'live.db'));
    hold.open();
    await new Promise((r) => setTimeout(r, 300)); // heartbeats, text flush and the turn's tail would run now

    const demo = t.ctx.db.raw;
    expect((demo.prepare('SELECT COUNT(*) AS n FROM events WHERE session_id = ?').get(sessionId) as { n: number }).n).toBe(0);
    expect((demo.prepare('SELECT COUNT(*) AS n FROM activations WHERE id = ?').get(act.id) as { n: number }).n).toBe(0);
    expect((demo.prepare('SELECT COUNT(*) AS n FROM sessions WHERE id = ?').get(sessionId) as { n: number }).n).toBe(0);
    expect(snapshot(join(t.ctx.dataDir, 'live.db'))).toEqual(live);
    expect((await t.inject('GET', '/api/employees')).statusCode).toBe(200);
  }, 20_000);

  it('a wizard request in flight during a switch gets 503 and saves its step in neither database', async () => {
    const hold = gate();
    let probing = false;
    const slowProbe: RuntimeAdapter = {
      id: 'ollama', label: 'Slow probe (test)', capabilities: { resume: false, interrupt: true, usage: 'measured' },
      probe: async () => { probing = true; await hold.opened; return { available: true, detail: 'ok', models: ['m'] }; },
      runTurn: async () => { throw new Error('unused'); },
    };
    t = await makeTestApp({ adapters: [slowProbe] });
    t.ctx.modeHost.drainMs = 50;
    const pending = t.inject('POST', '/api/wizard', { step: 3 });
    await waitFor(() => probing);
    await switchMode(t.ctx, 'demo');
    hold.open();
    const res = await pending;
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: { code: 'switching_mode' } });
    expect(getSettings(t.ctx.db).wizardStep).toBe(1); // demo.db
    expect(snapshot(join(t.ctx.dataDir, 'live.db')).wizardStep).toBeNull();
  });

  it('a request that is in flight when the switch starts and finishes during the drain still gets 503', async () => {
    const hold = gate();
    let probing = false;
    const slowProbe: RuntimeAdapter = {
      id: 'ollama', label: 'Slow probe (test)', capabilities: { resume: false, interrupt: true, usage: 'measured' },
      probe: async () => { probing = true; await hold.opened; return { available: false, detail: 'down' }; },
      runTurn: async () => { throw new Error('unused'); },
    };
    t = await makeTestApp({ adapters: [slowProbe] });
    t.ctx.modeHost.drainMs = 5_000;
    const pending = t.inject('GET', '/api/providers');
    await waitFor(() => probing);
    const switching = switchMode(t.ctx, 'demo');
    await new Promise((r) => setTimeout(r, 50));
    hold.open(); // finishes inside the drain window, against its own (live) database
    expect((await pending).statusCode).toBe(503);
    await switching;
    expect(t.ctx.mode).toBe('demo');
  });

  it('Hire with AI in flight is aborted by a switch and answers 503', async () => {
    let signal: AbortSignal | undefined;
    const listening: RuntimeAdapter = {
      id: 'mock', label: 'Mock (test)', capabilities: { resume: false, interrupt: true, usage: 'estimated' },
      probe: async () => ({ available: true, detail: 'ok', models: ['mock'] }),
      runTurn: (_req, _sink, s) => new Promise((_resolve, reject) => {
        signal = s;
        s.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    };
    t = await makeTestApp({ adapters: [listening] });
    const pending = t.inject('POST', '/api/hire/propose', { description: 'a release tester' });
    await waitFor(() => signal !== undefined);
    await switchMode(t.ctx, 'demo');
    expect(signal!.aborted).toBe(true);
    expect((await pending).statusCode).toBe(503);
  });
});

describe('the demo company never touches real repositories or secrets', () => {
  it('refuses connect, merge requests, Prepare PR and the API key, and a demo project turn spawns nothing', async () => {
    t = await makeTestApp();
    await switchMode(t.ctx, 'demo');
    const raw = t.ctx.db.raw;
    const project = raw.prepare("SELECT id FROM projects WHERE name = 'Checkout revamp'").get() as { id: string };
    const theo = raw.prepare("SELECT id FROM employees WHERE name = 'Theo Brandt'").get() as { id: string };
    const repo = mkdtempSync(join(tmpdir(), 'simployees-demo-repo-'));
    try {
      for (const [url, body] of [
        [`/api/projects/${project.id}/connect`, { path: repo }],
        [`/api/projects/${project.id}/worktrees/${theo.id}/merge-request`, {}],
        [`/api/projects/${project.id}/worktrees/${theo.id}/prepare-pr`, {}],
      ] as const) {
        const res = await t.inject('POST', url, body);
        expect(res.statusCode, url).toBe(409);
        expect(res.json().error.message, url).toContain('demo company');
      }
      expect((await t.inject('PUT', '/api/secrets/anthropic', { apiKey: 'sk-ant-test-0000000000' })).statusCode).toBe(409);
      expect((await t.inject('DELETE', '/api/secrets/anthropic')).statusCode).toBe(409);

      // even a code project with a repository path (written straight into demo.db) gets no worktree
      raw.prepare("UPDATE projects SET kind = 'code', repo_path = ?, default_branch = 'main' WHERE id = ?").run(repo, project.id);
      const task = raw.prepare('SELECT id FROM tasks WHERE project_id = ? AND assignee_id = ? LIMIT 1').get(project.id, theo.id) as { id: string };
      const spies = (['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const).map((k) => vi.spyOn(cp, k));
      syncBuiltinESMExports();
      t.ctx.orchestrator.enqueue({ employeeId: theo.id, reason: 'test', refType: 'task', refId: task.id, input: 'go' });
      await t.ctx.orchestrator.onIdle();
      for (const s of spies) expect(s).not.toHaveBeenCalled();
      const act = raw.prepare("SELECT status FROM activations WHERE employee_id = ? ORDER BY rowid DESC LIMIT 1").get(theo.id) as { status: string };
      expect(act.status).toBe('done');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
