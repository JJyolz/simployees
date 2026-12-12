import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SettingsSchema } from '@simployees/shared';
import { DEFAULT_DATA } from '../../src/config';
import { ClaudeSdkAdapter, markLiveVerified } from '../../src/runtime/claude-sdk/claude';
import { readAnthropicKey } from '../../src/runtime/claude-sdk/secrets';
import type { ToolCall } from '../../src/runtime/types';

/**
 * A real, billed call to Claude. Runs only with SIMPLOYEES_LIVE_CLAUDE=1 and a key (the one saved in Settings under
 * SIMPLOYEES_DATA_DIR or <repo>/data, else ANTHROPIC_API_KEY). On success it writes `<dataDir>/claude-live.json`, which
 * turns the "not live-verified" label off. Costs a few cents with the default model.
 */
const dataDir = process.env.SIMPLOYEES_DATA_DIR || DEFAULT_DATA;
const key = (() => { try { return readAnthropicKey(dataDir); } catch { return undefined; } })() ?? process.env.ANTHROPIC_API_KEY;
const live = process.env.SIMPLOYEES_LIVE_CLAUDE === '1' && !!key;

describe.skipIf(!live)('Claude Agent SDK live', () => {
  it('probes, calls a Simployees tool through the in-process MCP server, resumes, and reports measured usage', async () => {
    const configDir = join(dataDir, 'claude');
    mkdirSync(configDir, { recursive: true });
    const a = new ClaudeSdkAdapter({ getApiKey: () => key, configDir });
    const health = await a.probe(SettingsSchema.parse({}));
    expect(health.available, health.detail).toBe(true);

    const cwd = mkdtempSync(join(tmpdir(), 'simployees-claude-live-'));
    const calls: ToolCall[] = [];
    const sink = {
      text() {}, toolCall: (c: ToolCall) => { calls.push(c); },
      executeTool: async () => ({ ok: true, content: 'Message delivered.' }), toolResult() {},
    };
    const tools = [{ name: 'send_message', description: 'Send a message to a colleague',
      parameters: { type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } }, required: ['to', 'body'] } }];
    const r = await a.runTurn({
      sessionId: 'live', model: 'claude-haiku-5-5', cwd, maxSteps: 4, history: [], budgetUsd: 0.5, tools,
      system: 'You are Ava, an employee. Use your tools to act. After the tool succeeds, reply with one short sentence.',
      input: 'Send a message to Bea saying "Hi there!".',
    }, sink, new AbortController().signal);
    console.log('live result:', JSON.stringify({ status: r.status, finalText: r.finalText, calls, usage: r.usage, error: r.error }));
    expect(r.status).toBe('ok');
    expect(calls.some((c) => c.name === 'send_message')).toBe(true);
    expect(r.usage.kind).toBe('measured');
    expect(r.providerSessionId).toBeTruthy();

    const again = await a.runTurn({
      sessionId: 'live', providerSessionId: r.providerSessionId, model: 'claude-haiku-5-5', cwd, maxSteps: 2, history: r.history, budgetUsd: 0.5,
      tools, system: 'You are Ava.', input: 'Who did you just message? Answer with the name only.',
    }, sink, new AbortController().signal);
    expect(again.status).toBe('ok');
    expect(again.finalText).toMatch(/Bea/);
    // Claude Code's own folder (transcripts, settings) must not hold the key
    const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
    for (const f of files(configDir)) expect(readFileSync(f).includes(Buffer.from(key!)), f).toBe(false);
    markLiveVerified(dataDir);
  }, 180_000);
});
