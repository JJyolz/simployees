import { describe, expect, it } from 'vitest';
import { ProviderError, runToolLoop, validateArgs, type ChatFn, type ModelReply } from '../../src/agent-loop/loop';
import type { ToolCall, ToolOutcome, TurnRequest, TurnSink } from '../../src/runtime/types';

const usage = { kind: 'measured' as const, inputTokens: 10, outputTokens: 2 };
const call = (name: string, args: unknown, id = name): ToolCall => ({ id, name, args });
const tools = [{ name: 'send_message', description: 's', parameters: { type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } }, required: ['to', 'body'] } }];
const req: TurnRequest = { sessionId: 's', model: 'm', system: 'sys', history: [], input: 'go', tools, cwd: '.', maxSteps: 8 };

function scripted(replies: ModelReply[]): ChatFn {
  let i = 0;
  return async () => replies[Math.min(i++, replies.length - 1)]!;
}
function sinkWith(executed: ToolCall[] = [], results: ToolOutcome[] = []): TurnSink {
  return {
    text() {}, toolCall() {},
    executeTool: async (c) => { executed.push(c); return { ok: true, content: 'sent' }; },
    toolResult: (_c, o) => { results.push(o); },
  };
}

describe('agent loop', () => {
  it('agent loop survives malformed tool calls', async () => {
    const executed: ToolCall[] = [];
    const results: ToolOutcome[] = [];
    const chat = scripted([
      { text: '', toolCalls: [call('nope', {})], usage },
      { text: '', toolCalls: [call('send_message', { to: 5, body: 'y' })], usage },
      { text: '', toolCalls: [call('send_message', '{"to":"x","body":"y"}')], usage },
      { text: 'done', toolCalls: [], usage },
    ]);
    const r = await runToolLoop({ chat, req, sink: sinkWith(executed, results), signal: new AbortController().signal });
    expect(r.status).toBe('ok');
    expect(r.finalText).toBe('done');
    expect(results.map((o) => o.ok)).toEqual([false, false, true]);
    expect(results[0]!.content).toContain('Valid tools are: send_message');
    expect(results[1]!.content).toContain('"to" must be string');
    expect(executed).toHaveLength(1);
    expect(executed[0]!.args).toEqual({ to: 'x', body: 'y' });
    expect(r.history.filter((m) => m.role === 'tool')).toHaveLength(3);
    expect(r.usage).toEqual({ kind: 'measured', inputTokens: 40, outputTokens: 8 });
  });

  it('unparseable string args and missing required are tool errors', async () => {
    const results: ToolOutcome[] = [];
    const chat = scripted([
      { text: '', toolCalls: [call('send_message', '{oops')], usage },
      { text: '', toolCalls: [call('send_message', {})], usage },
      { text: 'k', toolCalls: [], usage },
    ]);
    await runToolLoop({ chat, req, sink: sinkWith([], results), signal: new AbortController().signal });
    expect(results[0]!.content).toContain('not valid JSON');
    expect(results[1]!.content).toContain('missing required: to, body');
  });

  it('history and sink only ever see object args; null required counts as missing', async () => {
    const seen: unknown[] = [];
    const sink = { ...sinkWith(), toolCall: (c: ToolCall) => { seen.push(c.args); } };
    const chat = scripted([
      { text: '', toolCalls: [call('send_message', '{oops'), call('send_message', { to: null, body: 'b' })], usage },
      { text: 'k', toolCalls: [], usage },
    ]);
    const r = await runToolLoop({ chat, req, sink, signal: new AbortController().signal });
    expect(seen[0]).toEqual({ _raw: '{oops' });
    expect(r.history.find((m) => m.toolCalls)!.toolCalls!.every((c) => typeof c.args === 'object' && c.args !== null)).toBe(true);
    expect(r.history.filter((m) => m.role === 'tool')[1]!.content).toContain('missing required: to');
  });

  it('keeps calling malformed tools until maxSteps then ends max_steps', async () => {
    const chat = scripted([{ text: '', toolCalls: [call('nope', {})], usage }]);
    const r = await runToolLoop({ chat, req: { ...req, maxSteps: 3 }, sink: sinkWith(), signal: new AbortController().signal });
    expect(r.status).toBe('max_steps');
    expect(r.history.filter((m) => m.role === 'tool')).toHaveLength(3);
  });

  it('ProviderError becomes a classified error result; abort wins', async () => {
    const bad: ChatFn = async () => { throw new ProviderError('rate_limited', 'slow down'); };
    const r = await runToolLoop({ chat: bad, req, sink: sinkWith(), signal: new AbortController().signal });
    expect(r).toMatchObject({ status: 'error', error: { kind: 'rate_limited', message: 'slow down' } });
    const ac = new AbortController();
    const aborty: ChatFn = async () => { ac.abort(); throw new Error('aborted'); };
    expect((await runToolLoop({ chat: aborty, req, sink: sinkWith(), signal: ac.signal })).status).toBe('aborted');
  });

  it('validateArgs checks type, required and primitives only', () => {
    const s = tools[0]!.parameters;
    expect(validateArgs(s, { to: 'a', body: 'b', extra: 1 })).toBeNull();
    expect(validateArgs(s, 'x')).toMatch(/object/);
    expect(validateArgs(s, { to: 'a' })).toMatch(/body/);
  });
});
