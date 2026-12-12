import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareCompany } from '../../src/boot';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { OllamaAdapter } from '../../src/runtime/ollama/ollama';
import { isLoopbackUrl } from '../../src/runtime/ollama/client';
import { getSettings } from '../../src/settings';
import { makeTestApp, TEST_PORT } from '../helpers/testApp';

/** P0 item 10, LOCAL edition: inference stays on this computer; nothing falls back to a remote or paid provider. */
let t: Awaited<ReturnType<typeof makeTestApp>> | undefined;
const opened: AppContext[] = []; const dirs: string[] = [];
afterEach(async () => {
  await t?.close(); t = undefined;
  for (const c of opened.splice(0)) await closeContext(c).catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  delete process.env.SIMPLOYEES_ENABLE_CLAUDE;
});

describe('P0 item 10: local inference only', () => {
  it('only loopback addresses count as local', () => {
    for (const u of ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://[::1]:11434', 'http://127.0.0.2:8080']) expect(isLoopbackUrl(u), u).toBe(true);
    for (const u of ['http://192.168.1.5:11434', 'https://ollama.example.com', 'http://0.0.0.0:11434', 'http://127.0.0.1.evil.com', 'not a url', 'file:///x'])
      expect(isLoopbackUrl(u), u).toBe(false);
  });

  it('the Ollama URL cannot be set to another computer; the setting is unchanged', async () => {
    t = await makeTestApp();
    const r = await t.inject('PATCH', '/api/settings', { ollamaUrl: 'https://ollama.example.com' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toMatch(/this computer/i);
    expect(getSettings(t.ctx.db).ollamaUrl).toBe('http://127.0.0.1:11434');
    expect((await t.inject('PATCH', '/api/settings', { ollamaUrl: 'http://localhost:11500' })).statusCode).toBe(200);
  });

  it('the adapter refuses a non-local URL without making any connection', async () => {
    let connections = 0;
    const s = createServer((c) => { connections++; c.destroy(); });
    await new Promise<void>((r) => s.listen(0, '0.0.0.0', () => r()));
    const port = (s.address() as { port: number }).port;
    try {
      // a LAN address of this machine is still "another computer" as far as the rule goes; it is never contacted
      const a = new OllamaAdapter(() => `http://10.255.255.1:${port}`);
      const r = await a.runTurn({ sessionId: 's', model: 'qwen2.5:7b', cwd: '.', maxSteps: 1, history: [], system: 's', input: 'hi', tools: [] },
        { text() {}, toolCall() {}, executeTool: async () => ({ ok: true, content: '' }), toolResult() {} }, new AbortController().signal);
      expect(r.status).toBe('error');
      expect(r.error).toMatchObject({ kind: 'config', message: expect.stringMatching(/this computer/i) });
      expect(connections).toBe(0);
    } finally { s.close(); }
  });

  it('the Claude adapter is not registered in the local edition (it stays deferred until the owner enables it)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'simployees-local-')); dirs.push(dir);
    const ctx = await openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: dir, allowRemote: false });
    opened.push(ctx);
    prepareCompany(ctx, { dataDir: dir, log: () => {} });
    expect(ctx.adapters.list().map((a) => a.id)).not.toContain('claude-sdk');
    expect(ctx.adapters.list().map((a) => a.id)).toContain('ollama');
  });
});
