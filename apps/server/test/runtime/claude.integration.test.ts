import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NewEmployee } from '@simployees/shared';
import { createEmployee } from '../../src/org/repo';
import { ClaudeSdkAdapter, DbUsageTotals } from '../../src/runtime/claude-sdk/claude';
import { readAnthropicKey } from '../../src/runtime/claude-sdk/secrets';
import { createMcp, setEmployeeMcp } from '../../src/skills/mcp';
import { makeTestApp } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';
import { makeFakeClaude, type FakeClaude, type FakeStep } from './fakeClaude';

let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { vi.restoreAllMocks(); await t?.close(); t = undefined as any; });

const KEY = 'sk-ant-api03-INTEGRATION-never-logged-0123456789';

async function setup(script: FakeStep[] | ((o: Options, n: number) => FakeStep[])) {
  let dataDir = '';
  const fake: FakeClaude = makeFakeClaude(script);
  const claude = new ClaudeSdkAdapter({
    query: fake.query, getApiKey: () => readAnthropicKey(dataDir), baseEnv: {}, configDir: 'unused-in-fake', findExecutable: () => 'claude.exe',
  });
  t = await makeTestApp({ adapters: [claude], orchestrator: { backoffMs: [10, 20] } });
  dataDir = t.ctx.dataDir;
  (claude as unknown as { totals: unknown }).totals = new DbUsageTotals(t.ctx.db);
  expect((await t.inject('PUT', '/api/secrets/anthropic', { apiKey: KEY })).statusCode).toBe(200);
  const hire = (name: string, extra: Partial<NewEmployee> = {}) =>
    createEmployee(t.ctx.db, { name, role: `${name} role`, provider: 'claude-sdk', model: 'claude-sonnet-5-5', ...extra });
  const run = async (employeeId: string, input = 'go') => {
    t.ctx.orchestrator.enqueue({ employeeId, reason: 'manual', input });
    await t.ctx.orchestrator.onIdle();
  };
  const events = (type: string) => t.ctx.bus.since(0, 100000).filter((e) => e.type === type);
  return { fake, hire, run, events };
}

describe('Claude adapter inside Simployees', () => {
  it('the API key never reaches the model, events, audit, the database or the console', async () => {
    const logs: string[] = [];
    for (const m of ['log', 'error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')); });
    const { hire, run, fake, events } = await setup((_o, n) => (n === 1
      ? [{ text: 'hello' }, { tool: 'mcp__simployees__send_message', args: { to: 'ceo', body: 'status' } }, { text: 'done' }]
      : n === 2 ? [{ throw: `API Error: 401 ${KEY} invalid` }]
        : [{ text: `the key is ${KEY}` }]));
    const ada = hire('Ada');
    await run(ada.id);
    await run(ada.id, 'again');
    expect(events('turn.ended').map((e) => e.payload.status)).toEqual(['ok', 'error']);
    // Claude Code gets the key only through the env option, never in what the model reads
    for (const o of fake.calls) expect(JSON.stringify({ ...o, env: undefined, abortController: undefined, mcpServers: undefined })).not.toContain(KEY);
    expect(fake.prompts.join('\n')).not.toContain(KEY);
    await t.ctx.orchestrator.onIdle();
    t.ctx.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    for (const f of readdirSync(t.ctx.dataDir).filter((f) => f.startsWith('live.db'))) {
      expect(readFileSync(join(t.ctx.dataDir, f)).includes(Buffer.from(KEY)), f).toBe(false);
    }
    // even text a model writes is masked in events and the audit log
    await run(ada.id, 'third');
    const audit = t.ctx.db.raw.prepare('SELECT * FROM audit_log').all();
    expect(JSON.stringify(audit)).not.toContain(KEY);
    expect(JSON.stringify(t.ctx.bus.since(0, 100000))).not.toContain(KEY);
    expect(JSON.stringify(events('turn.text'))).toContain('the key is ***');
    expect(logs.join('\n')).not.toContain(KEY);
  });

  it('a claude-sdk employee gets its assigned, enabled, valid MCP servers; a refused one is reported, never passed', async () => {
    const { hire, run, fake, events } = await setup([{ text: 'ok' }]);
    const ada = hire('Ada');
    const ok = createMcp(t.ctx.db, { name: 'Files', transport: 'stdio', command: 'npx', args: ['-y', 'server-files'], notes: '', enabled: true, allowInterpreter: false });
    const shell = createMcp(t.ctx.db, { name: 'Shell', transport: 'stdio', command: 'powershell', args: [], notes: '', enabled: true, allowInterpreter: false });
    const off = createMcp(t.ctx.db, { name: 'Off', transport: 'http', url: 'https://x.example/mcp', notes: '', enabled: false, allowPrivate: false });
    const local = createMcp(t.ctx.db, { name: 'Local', transport: 'http', url: 'http://127.0.0.1:9/mcp', notes: '', enabled: true, allowPrivate: false });
    setEmployeeMcp(t.ctx.db, ada.id, [ok.id, shell.id, off.id, local.id]);
    await run(ada.id);
    expect(Object.keys(fake.calls[0]!.mcpServers!)).toEqual(['simployees', 'ext_files']);
    const notices = events('system.notice').map((e) => String(e.payload.message));
    expect(notices.some((m) => m.includes('Shell') && m.includes('interpreter'))).toBe(true);
    expect(notices.some((m) => m.includes('Local') && m.includes('private'))).toBe(true);
    expect(notices.some((m) => m.includes('Off'))).toBe(false);
  });

  it('a mock (non-MCP) employee never receives MCP servers', async () => {
    await setup([{ text: 'ok' }]);
    const bob = createEmployee(t.ctx.db, { name: 'Bob', role: 'r', provider: 'mock' });
    const m = createMcp(t.ctx.db, { name: 'Files', transport: 'stdio', command: 'npx', args: [], notes: '', enabled: true, allowInterpreter: false });
    setEmployeeMcp(t.ctx.db, bob.id, [m.id]);
    const spy = vi.spyOn(t.mock, 'runTurn');
    t.ctx.orchestrator.enqueue({ employeeId: bob.id, reason: 'manual', input: 'x' });
    await t.ctx.orchestrator.onIdle();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0].mcpServers).toBeUndefined();
  });

  describe('external MCP tools are mapped to the employee policy as exec', () => {
    const script: FakeStep[] = [{ tool: 'mcp__ext_files__read', args: { path: 'a' } }, { text: 'ok' }];
    const resultOf = (fake: FakeClaude) => (fake.messages.find((m) => m.type === 'user') as any).message.content[0];

    it('standard profile: asks the CEO; approved runs it', async () => {
      const { hire, run, fake } = await setup(script);
      const ada = hire('Ada');
      const m = createMcp(t.ctx.db, { name: 'Files', transport: 'stdio', command: 'npx', args: [], notes: '', enabled: true, allowInterpreter: false });
      setEmployeeMcp(t.ctx.db, ada.id, [m.id]);
      const done = run(ada.id);
      await waitFor(() => t.ctx.approvals.list('pending').length === 1);
      const a = t.ctx.approvals.list('pending')[0]!;
      expect(a.detail).toMatchObject({ tool: 'mcp__ext_files__read', risk: 'exec' });
      expect(a.summary).toMatch(/MCP server "Files".*outside Simployees approval control/);
      t.ctx.approvals.resolve(a.id, 'approve');
      await done;
      expect(resultOf(fake)).toMatchObject({ is_error: false, content: 'external mcp__ext_files__read ran' });
    });

    it('standard profile: denied by the CEO is refused', async () => {
      const { hire, run, fake } = await setup(script);
      const ada = hire('Ada');
      const m = createMcp(t.ctx.db, { name: 'Files', transport: 'stdio', command: 'npx', args: [], notes: '', enabled: true, allowInterpreter: false });
      setEmployeeMcp(t.ctx.db, ada.id, [m.id]);
      const done = run(ada.id);
      await waitFor(() => t.ctx.approvals.list('pending').length === 1);
      t.ctx.approvals.resolve(t.ctx.approvals.list('pending')[0]!.id, 'deny', 'not now');
      await done;
      expect(resultOf(fake)).toMatchObject({ is_error: true, content: expect.stringContaining('not now') });
    });

    it('readonly profile: denied without asking, and audited', async () => {
      const { hire, run, fake } = await setup(script);
      const ada = hire('Ada', { permissionProfile: 'readonly' });
      const m = createMcp(t.ctx.db, { name: 'Files', transport: 'stdio', command: 'npx', args: [], notes: '', enabled: true, allowInterpreter: false });
      setEmployeeMcp(t.ctx.db, ada.id, [m.id]);
      await run(ada.id);
      expect(t.ctx.approvals.list('pending')).toHaveLength(0);
      expect(resultOf(fake)).toMatchObject({ is_error: true, content: expect.stringContaining('Permission denied') });
      expect(t.ctx.db.raw.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'tool.denied'").get()).toEqual({ n: 1 });
    });

    it('custom profile with exec allow: runs without asking (and is audited)', async () => {
      const { hire, run, fake } = await setup(script);
      const ada = hire('Ada', { permissionProfile: 'custom', permissions: { safe: 'allow', message: 'allow', exec: 'allow' }, autonomy: 'autonomous' });
      const m = createMcp(t.ctx.db, { name: 'Files', transport: 'stdio', command: 'npx', args: [], notes: '', enabled: true, allowInterpreter: false });
      setEmployeeMcp(t.ctx.db, ada.id, [m.id]);
      await run(ada.id);
      expect(t.ctx.approvals.list()).toHaveLength(0);
      expect(resultOf(fake)).toMatchObject({ is_error: false });
      expect(t.ctx.db.raw.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'mcp.tool'").get()).toEqual({ n: 1 });
    });

    it('a server unassigned since the turn started is refused', async () => {
      let ada: { id: string };
      const { hire, run, fake } = await setup((o) => {
        setEmployeeMcp(t.ctx.db, ada.id, []); // the CEO removes it while Claude Code starts
        return script;
      });
      ada = hire('Ada', { permissionProfile: 'custom', permissions: { exec: 'allow' }, autonomy: 'autonomous' });
      const m = createMcp(t.ctx.db, { name: 'Files', transport: 'stdio', command: 'npx', args: [], notes: '', enabled: true, allowInterpreter: false });
      setEmployeeMcp(t.ctx.db, ada.id, [m.id]);
      await run(ada.id);
      expect(resultOf(fake)).toMatchObject({ is_error: true, content: expect.stringContaining('no longer assigned') });
    });
  });

  describe('session continuity', () => {
    it('resumes with the provider session id and the cwd of the first turn; usage is per turn', async () => {
      const { hire, run, fake } = await setup([{ text: 'ok' }]);
      const ada = hire('Ada');
      await run(ada.id);
      const s1 = t.ctx.db.raw.prepare('SELECT provider_session_id, cwd FROM sessions WHERE employee_id = ?').get(ada.id) as { provider_session_id: string; cwd: string };
      expect(s1.provider_session_id).toBeTruthy();
      expect(s1.cwd).toBe(fake.calls[0]!.cwd);
      await run(ada.id, 'next');
      expect(fake.calls[1]).toMatchObject({ resume: s1.provider_session_id, cwd: s1.cwd });
      const costs = (t.ctx.db.raw.prepare('SELECT kind, cost_usd FROM usage WHERE employee_id = ? ORDER BY rowid').all(ada.id) as { kind: string; cost_usd: number }[]);
      expect(costs).toEqual([{ kind: 'measured', cost_usd: 0.01 }, { kind: 'measured', cost_usd: 0.01 }]);
    });

    it('a stored folder that no longer exists: starts a new Claude session and says so', async () => {
      const { hire, run, fake, events } = await setup([{ text: 'ok' }]);
      const ada = hire('Ada');
      await run(ada.id);
      const gone = join(t.ctx.dataDir, 'workspaces', 'gone-worktree');
      mkdirSync(gone, { recursive: true });
      t.ctx.db.raw.prepare('UPDATE sessions SET cwd = ? WHERE employee_id = ?').run(gone, ada.id);
      rmSync(gone, { recursive: true });
      await run(ada.id, 'next');
      expect(fake.calls[1]!.resume).toBeUndefined();
      expect(fake.calls[1]!.cwd).not.toBe(gone);
      expect(events('system.notice').some((e) => /new Claude session/.test(String(e.payload.message)))).toBe(true);
    });

    it('switching an employee to another provider forgets the Claude session and its folder', async () => {
      const { hire, run } = await setup([{ text: 'ok' }]);
      const ada = hire('Ada');
      await run(ada.id);
      t.ctx.db.raw.prepare("UPDATE employees SET provider = 'mock' WHERE id = ?").run(ada.id);
      await run(ada.id, 'next');
      expect(t.ctx.db.raw.prepare('SELECT provider, provider_session_id, cwd FROM sessions WHERE employee_id = ?').get(ada.id))
        .toMatchObject({ provider: 'mock', provider_session_id: expect.stringMatching(/^mock_/), cwd: null });
    });
  });
});
