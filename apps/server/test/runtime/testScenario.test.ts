import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_DATA } from '../../src/config';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { loadTestScenario } from '../../src/runtime/mock/testScenario';
import { getSettings, updateSettings } from '../../src/settings';
import { makeTestApp } from '../helpers/testApp';

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
});

async function app() {
  const t = await makeTestApp({ settings: { defaultProvider: 'ollama' } });
  cleanup.push(() => t.close());
  return t;
}

function scenarioFile(content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'simployees-scn-'));
  cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify(content));
  return file;
}

const testEnv = (ctx: AppContext, extra: Record<string, string> = {}) => ({ SIMPLOYEES_TEST_PROVIDER: 'mock', SIMPLOYEES_DATA_DIR: ctx.dataDir, ...extra });

describe('test scenario loading (SIMPLOYEES_TEST_PROVIDER=mock)', () => {
  it('does nothing unless SIMPLOYEES_TEST_PROVIDER=mock', async () => {
    const { ctx } = await app();
    expect(loadTestScenario(ctx, {})).toBeNull();
    expect(getSettings(ctx.db).defaultProvider).toBe('ollama');
  });

  it('refuses to start when NODE_ENV=production', async () => {
    const { ctx } = await app();
    expect(() => loadTestScenario(ctx, testEnv(ctx, { NODE_ENV: 'production' }))).toThrow(/production/);
  });

  it('refuses without an explicit SIMPLOYEES_DATA_DIR, or when it is <repo>/data', async () => {
    const { ctx } = await app();
    expect(() => loadTestScenario(ctx, { SIMPLOYEES_TEST_PROVIDER: 'mock' })).toThrow(/SIMPLOYEES_DATA_DIR/);
    const real = { dataDir: DEFAULT_DATA } as AppContext;
    expect(() => loadTestScenario(real, { SIMPLOYEES_TEST_PROVIDER: 'mock', SIMPLOYEES_DATA_DIR: `${DEFAULT_DATA}/` })).toThrow(/SIMPLOYEES_DATA_DIR/);
    expect(getSettings(ctx.db).defaultProvider).toBe('ollama');
  });

  it('keeps the mock defaults in memory: the settings table is untouched and a normal boot is unaffected', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'simployees-scn-db-'));
    cleanup.push(async () => rmSync(dataDir, { recursive: true, force: true }));
    const cfg = { host: '127.0.0.1', port: 4317, dataDir, allowRemote: false };
    const stored = (c: AppContext) => (c.db.raw.prepare("SELECT value FROM settings WHERE key = 'defaultProvider'").get() as { value: string } | undefined)?.value;

    const first = await openContext(cfg);
    updateSettings(first.db, { defaultProvider: 'ollama', defaultModel: 'qwen2.5:7b' });
    loadTestScenario(first, { SIMPLOYEES_TEST_PROVIDER: 'mock', SIMPLOYEES_DATA_DIR: dataDir });
    expect(getSettings(first.db)).toMatchObject({ defaultProvider: 'mock', defaultModel: 'mock' });
    expect(first.testMode).toBe(true);
    expect(stored(first)).toBe('"ollama"');
    await closeContext(first);

    const second = await openContext(cfg);
    expect(getSettings(second.db)).toMatchObject({ defaultProvider: 'ollama', defaultModel: 'qwen2.5:7b' });
    expect(second.testMode).toBeFalsy();
    await closeContext(second);
  });

  it('saving the settings form in test mode never persists the overrides; a real change does', async () => {
    const stored = (t: { ctx: AppContext }, key: string) =>
      (t.ctx.db.raw.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;

    const first = await makeTestApp({ settings: { defaultProvider: 'ollama', defaultModel: 'qwen2.5:7b' } });
    cleanup.push(() => first.close());
    const dataDir = first.ctx.dataDir;
    loadTestScenario(first.ctx, { SIMPLOYEES_TEST_PROVIDER: 'mock', SIMPLOYEES_DATA_DIR: dataDir });
    const got = (await first.inject('GET', '/api/settings')).json();
    expect(got).toMatchObject({ defaultProvider: 'mock', defaultModel: 'mock', overridden: ['defaultProvider', 'defaultModel'] });
    const { overridden: _o, damagedKeys: _d, ...form } = got; // read-only view fields, as the web form strips them
    const saved = await first.inject('PATCH', '/api/settings', { ...form, maxStepsPerTurn: 20 });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ defaultProvider: 'mock', maxStepsPerTurn: 20, overridden: ['defaultProvider', 'defaultModel'] });
    expect(stored(first, 'defaultProvider')).toBe('"ollama"');
    expect(stored(first, 'defaultModel')).toBe('"qwen2.5:7b"');
    expect(stored(first, 'maxStepsPerTurn')).toBe('20');
    // a value different from the override is a deliberate change: it is stored
    await first.inject('PATCH', '/api/settings', { defaultModel: 'llama3.2:3b' });
    expect(stored(first, 'defaultModel')).toBe('"llama3.2:3b"');

    // the next boot of the same data dir, without test mode
    const second = await openContext({ host: '127.0.0.1', port: 4317, dataDir, allowRemote: false });
    expect(getSettings(second.db)).toMatchObject({ defaultProvider: 'ollama', defaultModel: 'llama3.2:3b', maxStepsPerTurn: 20 });
    await closeContext(second);
  });

  it('rejects a malformed scenario file', async () => {
    const { ctx } = await app();
    const file = scenarioFile({ Ada: [{ text: 'not a list of turns' }] });
    expect(() => loadTestScenario(ctx, testEnv(ctx, { SIMPLOYEES_MOCK_SCRIPT: file }))).toThrow(/scenario/i);
    const bad = join(file, '..', 'broken.json');
    writeFileSync(bad, '{ not json');
    expect(() => loadTestScenario(ctx, testEnv(ctx, { SIMPLOYEES_MOCK_SCRIPT: bad }))).toThrow(/broken\.json/);
  });

  it('ignores keys starting with "_" (notes such as which spec owns which names)', async () => {
    const { ctx } = await app();
    const file = scenarioFile({ _owners: { 'm4-comms.spec.ts': ['Mina'] }, Ada: [[{ text: 'hi' }]] });
    expect(loadTestScenario(ctx, testEnv(ctx, { SIMPLOYEES_MOCK_SCRIPT: file }))).not.toBeNull();
  });

  it('makes mock the default provider and runs scripts keyed by name, with id placeholders resolved at turn time', async () => {
    const { ctx, inject } = await app();
    const file = scenarioFile({
      Ada: [
        [{ tool: 'send_message', args: { to: '{{employee:Ben}}', body: 'Ben, write the notes please.' } }, { text: 'asked Ben' }],
        [{ tool: 'report_completion', args: { taskId: '{{task:latest}}', summary: 'Ben wrote the notes.' } }],
      ],
      Ben: [
        [{ tool: 'send_message', args: { to: '{{employee:Ada}}', threadId: '{{thread:latest}}', body: 'Done.' } }],
      ],
    });
    expect(loadTestScenario(ctx, testEnv(ctx, { SIMPLOYEES_MOCK_SCRIPT: file }))).not.toBeNull();
    expect(getSettings(ctx.db)).toMatchObject({ defaultProvider: 'mock', defaultModel: 'mock' });
    expect((await inject('GET', '/api/bootstrap')).json().testMode).toBe(true);

    const hire = async (name: string) =>
      (await inject('POST', '/api/employees', { name, role: 'Writer', provider: 'mock', model: 'mock' })).json().id as string;
    const ada = await hire('Ada');
    const ben = await hire('Ben');
    const task = (await inject('POST', '/api/tasks', { title: 'Notes', assigneeId: ada })).json();
    await ctx.orchestrator.onIdle();

    const msgs = ctx.db.raw.prepare('SELECT sender_id, recipient_id, thread_id, body FROM messages ORDER BY rowid').all() as
      { sender_id: string; recipient_id: string; thread_id: string; body: string }[];
    const a2b = msgs.find((m) => m.sender_id === ada && m.recipient_id === ben);
    const b2a = msgs.find((m) => m.sender_id === ben && m.recipient_id === ada);
    expect(a2b?.body).toBe('Ben, write the notes please.');
    expect(b2a?.body).toBe('Done.');
    expect(b2a?.thread_id).toBe(a2b?.thread_id);
    expect((await inject('GET', `/api/tasks/${task.id}`)).json().task.status).toBe('awaiting_approval');
  });
});
