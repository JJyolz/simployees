import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { closeContext, openContext, type AppContext } from '../../src/context';
import { recoverOnBoot } from '../../src/orchestrator/reconcile';
import { createEmployee } from '../../src/org/repo';
import { OllamaAdapter } from '../../src/runtime/ollama/ollama';
import type { ToolCall } from '../../src/runtime/types';
import { updateSettings } from '../../src/settings';
import { TEST_PORT } from '../helpers/testApp';
import { waitFor } from '../helpers/waitFor';

/**
 * P0 item 10 (LOCAL edition), LIVE: the real Ollama adapter against the locally installed model, through a loopback
 * proxy this test controls (up, refusing connections, or frozen mid-call), so outages and hangs are real network
 * events. Opt-in: SIMPLOYEES_LIVE_OLLAMA=1. No cloud, no keys. The model is whatever SIMPLOYEES_LIVE_MODEL names (default
 * qwen2.5:7b); it must already be installed.
 */
const live = process.env.SIMPLOYEES_LIVE_OLLAMA === '1';
const MODEL = process.env.SIMPLOYEES_LIVE_MODEL ?? 'qwen2.5:7b';
const OLLAMA_PORT = 11434;

type Mode = 'up' | 'refuse' | 'freeze';
async function proxy() {
  let mode: Mode = 'up';
  const open = new Set<Socket>();
  const server: Server = createServer((client) => {
    open.add(client); client.on('close', () => open.delete(client));
    if (mode === 'refuse') { client.destroy(); return; }
    if (mode === 'freeze') return; // accept and never answer
    const up = connect(OLLAMA_PORT, '127.0.0.1');
    open.add(up); up.on('close', () => open.delete(up));
    client.pipe(up).pipe(client);
    up.on('error', () => client.destroy()); client.on('error', () => up.destroy());
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    set(m: Mode) { mode = m; if (m !== 'up') for (const s of open) s.destroy(); },
    freezeAfterCurrent() { mode = 'freeze'; },
    close: () => new Promise<void>((r) => { for (const s of open) s.destroy(); server.close(() => r()); }),
  };
}

const dirs: string[] = []; const opened: AppContext[] = []; const proxies: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const c of opened.splice(0)) await closeContext(c).catch(() => {});
  for (const p of proxies.splice(0)) await p.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function company(url: string, dir?: string) {
  const d = dir ?? mkdtempSync(join(tmpdir(), 'simployees-live-ollama-'));
  if (!dir) dirs.push(d);
  const adapter = new OllamaAdapter(() => url, 60_000);
  const ctx = await openContext({ host: '127.0.0.1', port: TEST_PORT, dataDir: d, allowRemote: false },
    { adapters: [adapter], orchestrator: { backoffMs: [1500], abortGraceMs: 500 } });
  opened.push(ctx);
  updateSettings(ctx.db, { defaultProvider: 'ollama', defaultModel: MODEL, ollamaUrl: url, maxStepsPerTurn: 6, activationMaxAttempts: 3 });
  return { ctx, dir: d };
}
const q = (ctx: AppContext, sql: string, ...p: unknown[]) => ctx.db.raw.prepare(sql).all(...(p as never[])) as any[];
const sink = (calls: ToolCall[] = []) => ({ text() {}, toolCall: (c: ToolCall) => calls.push(c), executeTool: async () => ({ ok: true, content: 'Recorded.' }), toolResult() {} });

describe.skipIf(!live)(`LIVE local inference (${MODEL})`, () => {
  it('a real tool call comes back with correctly typed structured arguments', async () => {
    const p = await proxy(); proxies.push(p);
    const calls: ToolCall[] = [];
    const r = await new OllamaAdapter(() => p.url).runTurn({
      sessionId: 's', model: MODEL, cwd: '.', maxSteps: 3, history: [],
      system: 'You record stock with the record_stock tool. After it succeeds, answer in one short sentence.',
      input: 'Record that we have 3 apples.',
      tools: [{ name: 'record_stock', description: 'Record how many of an item we have',
        parameters: { type: 'object', properties: { item: { type: 'string' }, quantity: { type: 'integer' } }, required: ['item', 'quantity'] } }],
    }, sink(calls), new AbortController().signal);
    console.log('LIVE tool call:', JSON.stringify({ status: r.status, calls, usage: r.usage }));
    expect(r.status).toBe('ok');
    const c = calls.find((x) => x.name === 'record_stock')!;
    expect(c).toBeDefined();
    expect(c.args).toMatchObject({ item: expect.stringMatching(/apple/i), quantity: 3 });
    expect(r.usage.kind).toBe('measured');
  }, 180_000);

  it('cancellation stops a long generation within seconds', async () => {
    const p = await proxy(); proxies.push(p);
    const ac = new AbortController();
    const started = Date.now();
    const run = new OllamaAdapter(() => p.url).runTurn({
      sessionId: 's', model: MODEL, cwd: '.', maxSteps: 1, history: [], tools: [],
      system: 'You are a writer.', input: 'Write a 3000-word story about a lighthouse. Do not stop early.',
    }, sink(), ac.signal);
    setTimeout(() => ac.abort(), 1500);
    const r = await run;
    const took = Date.now() - started;
    console.log('LIVE cancel:', JSON.stringify({ status: r.status, took }));
    expect(r.status).toBe('aborted');
    expect(took).toBeLessThan(6000);
  }, 60_000);

  it('an outage is retried with backoff and the turn completes once the server is back; nothing else is tried', async () => {
    const p = await proxy(); proxies.push(p);
    const { ctx } = await company(p.url);
    const a = createEmployee(ctx.db, { name: 'Ada', role: 'Assistant', provider: 'ollama', model: MODEL } as never);
    p.set('refuse');
    ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'Reply with the single word: ready.' });
    await waitFor(() => q(ctx, "SELECT 1 FROM activations WHERE status = 'queued' AND not_before IS NOT NULL").length === 1, 30_000);
    expect(q(ctx, 'SELECT activity FROM sessions')[0].activity).toBe('provider_unreachable');
    p.set('up'); // the server comes back before the retry
    await ctx.orchestrator.onIdle();
    const act = q(ctx, 'SELECT status, attempts, error FROM activations')[0];
    console.log('LIVE outage recovery:', JSON.stringify(act));
    expect(act).toMatchObject({ status: 'done', attempts: 2 });
    expect(ctx.adapters.list().map((x) => x.id)).toEqual(['ollama']); // no fallback provider exists to be tried
  }, 240_000);

  it('a lasting outage fails the work with a clear reason after the bounded retries, and nothing else runs it', async () => {
    const p = await proxy(); proxies.push(p);
    const { ctx } = await company(p.url);
    const a = createEmployee(ctx.db, { name: 'Ada', role: 'Assistant', provider: 'ollama', model: MODEL } as never);
    p.set('refuse');
    ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', input: 'Reply with: ready.' });
    await ctx.orchestrator.onIdle();
    const act = q(ctx, 'SELECT status, attempts, error FROM activations')[0];
    console.log('LIVE lasting outage:', JSON.stringify(act));
    expect(act).toMatchObject({ status: 'failed', attempts: 3 });
    expect(act.error).toMatch(/Ollama not reachable/);
  }, 120_000);

  it('a server restart mid-turn: the real model continues the turn and the effect is not repeated', async () => {
    const p = await proxy(); proxies.push(p);
    const c1 = await company(p.url);
    const ada = createEmployee(c1.ctx.db, { name: 'Ada', role: 'Assistant', provider: 'ollama', model: MODEL, autonomy: 'autonomous' } as never);
    const bob = createEmployee(c1.ctx.db, { name: 'Bob', role: 'Colleague', provider: 'ollama', model: MODEL, autonomy: 'manual' } as never);
    // the moment the message has been sent, the next model call hangs (the server "dies" mid-turn)
    const send = c1.ctx.orchestrator.toolHost.execute.bind(c1.ctx.orchestrator.toolHost);
    (c1.ctx.orchestrator.toolHost as any).execute = async (...args: Parameters<typeof send>) => {
      const out = await send(...args);
      if (args[2].name === 'send_message' && out.ok) p.freezeAfterCurrent();
      return out;
    };
    c1.ctx.messaging.send({ senderId: 'ceo', recipientId: ada.id, type: 'chat', body: 'Send Bob a message with send_message saying exactly: The report is ready. Then reply "done".' });
    await waitFor(() => q(c1.ctx, "SELECT 1 FROM tool_ops WHERE name = 'send_message' AND status = 'done'").length === 1, 150_000).catch((e) => {
      console.log('LIVE restart DUMP', JSON.stringify({ acts: q(c1.ctx, 'SELECT reason, status, attempts, error FROM activations'), ops: q(c1.ctx, 'SELECT name, status, args, result FROM tool_ops'),
        events: q(c1.ctx, "SELECT type, substr(payload, 1, 200) AS p FROM events WHERE type IN ('turn.tool_call', 'turn.tool_result', 'turn.ended', 'turn.text')") }).slice(0, 3000));
      throw e;
    });
    await closeContext(c1.ctx); opened.splice(opened.indexOf(c1.ctx), 1);
    p.set('up');
    const c2 = await company(p.url, c1.dir);
    const rec = recoverOnBoot(c2.ctx);
    expect(rec.continued).toBe(1);
    await c2.ctx.orchestrator.onIdle();
    const msgs = q(c2.ctx, 'SELECT body FROM messages WHERE recipient_id = ?', bob.id);
    const ops = q(c2.ctx, "SELECT status FROM tool_ops WHERE name = 'send_message' ORDER BY rowid").map((o: { status: string }) => o.status);
    console.log('LIVE restart:', JSON.stringify({ msgs, ops, acts: q(c2.ctx, 'SELECT reason, status FROM activations ORDER BY rowid') }));
    expect(msgs).toHaveLength(1); // sent once, whatever the model did after the restart
    expect(ops[0]).toBe('done');
    expect(ops.slice(1).every((s: string) => s === 'replayed')).toBe(true);
    expect(q(c2.ctx, "SELECT status FROM activations WHERE reason = 'recovery'")).toEqual([{ status: 'done' }]);
  }, 400_000);
});
