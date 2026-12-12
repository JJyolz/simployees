import { afterEach, describe, expect, it } from 'vitest';
import { SettingsSchema } from '@simployees/shared';
import { OllamaAdapter } from '../../src/runtime/ollama/ollama';
import type { TurnRequest, TurnSink } from '../../src/runtime/types';
import { runAdapterContract, type Scenario } from './contract';
import { startFakeOllama, textReply, toolReply, type FakeHandler } from './fakeOllama';

const open: { close(): Promise<void> }[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((s) => s.close())); });

function handlerFor(s: Scenario): FakeHandler {
  return (body) => {
    const hasToolResult = body.messages.some((m: { role: string }) => m.role === 'tool');
    switch (s.kind) {
      case 'text': return textReply(s.text);
      case 'tool_then_text': return hasToolResult ? textReply(s.text) : toolReply(s.tool, s.args);
      case 'endless_tools': return toolReply(s.tool, s.args);
      case 'slow': return 'hang';
      case 'error':
        if (s.error.kind === 'transient') return { status: 503, json: { error: s.error.message } };
        if (s.error.kind === 'rate_limited') return { status: 429, json: { error: s.error.message } };
        if (s.error.kind === 'config') return { status: 404, json: { error: s.error.message } };
        return { raw: `${s.error.message} {not json` };
    }
  };
}

runAdapterContract('ollama (fake server)', async (scenario) => {
  const fake = await startFakeOllama(handlerFor(scenario));
  open.push(fake);
  return new OllamaAdapter(() => fake.url);
}, { model: 'qwen2.5:7b' });

const req = (over: Partial<TurnRequest> = {}): TurnRequest => ({
  sessionId: 's', model: 'qwen2.5:7b', system: 'sys', history: [], input: 'hi',
  tools: [{ name: 'send_message', description: 'send', parameters: { type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } }, required: ['to', 'body'] } }],
  cwd: '.', maxSteps: 6, ...over,
});
const sink: TurnSink = { text() {}, toolCall() {}, executeTool: async () => ({ ok: true, content: 'sent' }), toolResult() {} };
const sig = () => new AbortController().signal;

describe('OllamaAdapter', () => {
  it('ollama adapter maps ECONNREFUSED to transient error', async () => {
    const fake = await startFakeOllama(() => textReply('x'));
    const url = fake.url;
    await fake.close();
    const r = await new OllamaAdapter(() => url).runTurn(req(), sink, sig());
    expect(r.status).toBe('error');
    expect(r.error?.kind).toBe('transient');
    expect(r.error?.message).toContain(`Ollama not reachable at ${url} — start Ollama`);
  });

  it('model call timeout is a transient error', async () => {
    const fake = await startFakeOllama(() => 'hang');
    open.push(fake);
    const r = await new OllamaAdapter(() => fake.url, 100).runTurn(req(), sink, sig());
    expect(r.error?.kind).toBe('transient');
    expect(r.error?.message).toContain('timed out');
  });

  it('404 maps to config with the pull hint', async () => {
    const fake = await startFakeOllama(() => ({ status: 404, json: { error: "model 'qwen2.5:7b' not found" } }));
    open.push(fake);
    const r = await new OllamaAdapter(() => fake.url).runTurn(req(), sink, sig());
    expect(r.error?.kind).toBe('config');
    expect(r.error?.message).toContain('model qwen2.5:7b not pulled — run: ollama pull qwen2.5:7b');
  });

  it('200 body error "model not found" is config too', async () => {
    const fake = await startFakeOllama(() => ({ json: { error: 'model "x" not found, try pulling it first' } }));
    open.push(fake);
    const r = await new OllamaAdapter(() => fake.url).runTurn(req(), sink, sig());
    expect(r.error?.kind).toBe('config');
  });

  it('sums measured usage across steps and sends tools, tool_name and num_ctx', async () => {
    const fake = await startFakeOllama((body) =>
      body.messages.some((m: { role: string }) => m.role === 'tool') ? textReply('ok', { prompt_eval_count: 7, eval_count: 3 })
        : toolReply('send_message', { to: 'Bea', body: 'hi' }));
    open.push(fake);
    const r = await new OllamaAdapter(() => fake.url).runTurn(req(), sink, sig());
    expect(r.status).toBe('ok');
    expect(r.usage).toEqual({ kind: 'measured', inputTokens: 17, outputTokens: 8 });
    const second = fake.requests[1]!.body;
    expect(second.stream).toBe(false);
    expect(second.options.num_ctx).toBe(16384);
    expect(second.tools[0]).toMatchObject({ type: 'function', function: { name: 'send_message' } });
    expect(second.messages.at(-1)).toMatchObject({ role: 'tool', content: 'sent', tool_name: 'send_message' });
    expect(second.messages[0]).toEqual({ role: 'system', content: 'sys' });
  });

  it('a responseSchema is sent as the Ollama format option (structured output)', async () => {
    const fake = await startFakeOllama(() => textReply('{"summary":"ok"}'));
    open.push(fake);
    const schema = { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] };
    const r = await new OllamaAdapter(() => fake.url).runTurn(req({ tools: [], responseSchema: schema }), sink, sig());
    expect(r.finalText).toBe('{"summary":"ok"}');
    expect(fake.requests[0]!.body.format).toEqual(schema);
    expect(fake.requests[0]!.body.tools).toBeUndefined();
    await new OllamaAdapter(() => fake.url).runTurn(req(), sink, sig());
    expect(fake.requests[1]!.body.format).toBeUndefined();
  });

  it('string tool args are re-sent to Ollama as objects', async () => {
    const fake = await startFakeOllama((body) =>
      body.messages.some((m: { role: string }) => m.role === 'tool') ? textReply('ok')
        : toolReply('send_message', '{"to":"x","body":"y"}'));
    open.push(fake);
    const r = await new OllamaAdapter(() => fake.url).runTurn(req(), sink, sig());
    expect(r.status).toBe('ok');
    const sent = fake.requests[1]!.body.messages.find((m: { tool_calls?: unknown }) => m.tool_calls);
    expect(sent.tool_calls[0].function.arguments).toEqual({ to: 'x', body: 'y' });
  });

  it('probe: reachable with model, missing model, unreachable', async () => {
    const fake = await startFakeOllama(() => ({ json: { models: [{ name: 'qwen2.5:7b' }] } }));
    open.push(fake);
    const a = new OllamaAdapter(() => fake.url);
    const cfg = SettingsSchema.parse({ ollamaUrl: fake.url });
    expect(await a.probe(cfg)).toMatchObject({ available: true, models: ['qwen2.5:7b'] });
    const missing = await a.probe({ ...cfg, defaultModel: 'llama3:8b' });
    expect(missing).toMatchObject({ available: false, detail: 'model llama3:8b not pulled — run: ollama pull llama3:8b', models: ['qwen2.5:7b'] });
    await fake.close();
    const down = await a.probe(cfg);
    expect(down.available).toBe(false);
    expect(down.detail).toBe(`Ollama not reachable at ${fake.url} — start Ollama`);
  });
});
