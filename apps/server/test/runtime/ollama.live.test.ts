import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '@simployees/shared';
import { OllamaAdapter } from '../../src/runtime/ollama/ollama';
import type { ToolCall } from '../../src/runtime/types';

const live = process.env.SIMPLOYEES_LIVE_OLLAMA === '1';

describe.skipIf(!live)('Ollama live (qwen2.5:7b)', () => {
  it('probes healthy and calls send_message when asked', async () => {
    const cfg = SettingsSchema.parse({});
    const a = new OllamaAdapter(() => cfg.ollamaUrl);
    const health = await a.probe(cfg);
    expect(health.available, health.detail).toBe(true);

    const calls: ToolCall[] = [];
    const r = await a.runTurn({
      sessionId: 'live', model: 'qwen2.5:7b', cwd: '.', maxSteps: 4, history: [],
      system: 'You are Ava, an employee. Use your tools to act. After the tool succeeds, reply with one short sentence.',
      input: 'Send a message to Bea saying "Hi there!".',
      tools: [{ name: 'send_message', description: 'Send a message to a colleague',
        parameters: { type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } }, required: ['to', 'body'] } }],
    }, {
      text() {}, toolCall: (c) => { calls.push(c); },
      executeTool: async () => ({ ok: true, content: 'Message delivered.' }), toolResult() {},
    }, new AbortController().signal);

    console.log('live result:', JSON.stringify({ status: r.status, finalText: r.finalText, calls, usage: r.usage }));
    expect(r.status).toBe('ok');
    expect(calls.some((c) => c.name === 'send_message')).toBe(true);
    expect(r.usage.kind).toBe('measured');
  }, 120_000);
});
