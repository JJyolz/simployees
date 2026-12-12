import { describe, expect, it } from 'vitest';
import type { RuntimeAdapter, RuntimeError, TurnRequest, TurnSink, ToolCall, ToolOutcome } from '../../src/runtime/types';

/** Model behaviour a contract case needs; each adapter's factory makes its backend produce it. */
export type Scenario =
  | { kind: 'text'; text: string }
  | { kind: 'tool_then_text'; tool: string; args: unknown; text: string }
  | { kind: 'endless_tools'; tool: string; args: unknown }
  | { kind: 'slow' } // never finishes on its own; only an abort ends it
  | { kind: 'error'; error: RuntimeError };

export type AdapterFactory = (scenario: Scenario) => RuntimeAdapter | Promise<RuntimeAdapter>;

function req(over: Partial<TurnRequest> = {}, model = 'mock'): TurnRequest {
  return {
    sessionId: 'ses_test', model, system: 'You are a test agent.', history: [], input: 'hello',
    tools: [{ name: 'echo', description: 'echo', parameters: { type: 'object', properties: {} } }],
    cwd: process.cwd(), maxSteps: 12, ...over,
  };
}

function makeSink() {
  const texts: string[] = [];
  const calls: ToolCall[] = [];
  const results: ToolOutcome[] = [];
  const sink: TurnSink = {
    text: (d) => { texts.push(d); },
    toolCall: (c) => { calls.push(c); },
    executeTool: async (c) => ({ ok: true, content: `result:${JSON.stringify(c.args)}` }),
    toolResult: (_c, o) => { results.push(o); },
  };
  return { sink, texts, calls, results };
}

export function runAdapterContract(name: string, make: AdapterFactory, opts: { model?: string } = {}): void {
  const model = opts.model ?? 'mock';
  describe(`RuntimeAdapter contract: ${name}`, () => {
    it('text-only turn returns ok with finalText and streams it', async () => {
      const a = await make({ kind: 'text', text: 'all good' });
      const s = makeSink();
      const r = await a.runTurn(req({}, model), s.sink, new AbortController().signal);
      expect(r.status).toBe('ok');
      expect(r.finalText).toBe('all good');
      expect(s.texts.join('')).toBe('all good');
      expect(r.history.at(-1)).toMatchObject({ role: 'assistant', content: 'all good' });
      expect(['measured', 'estimated', 'unavailable']).toContain(r.usage.kind);
    });

    it('executes a tool via the sink and feeds the outcome back into history', async () => {
      const a = await make({ kind: 'tool_then_text', tool: 'echo', args: { x: 1 }, text: 'done' });
      const s = makeSink();
      const r = await a.runTurn(req({}, model), s.sink, new AbortController().signal);
      expect(r.status).toBe('ok');
      expect(s.calls).toHaveLength(1);
      expect(s.calls[0]).toMatchObject({ name: 'echo', args: { x: 1 } });
      expect(s.results).toEqual([{ ok: true, content: 'result:{"x":1}' }]);
      expect(r.history.some((m) => m.role === 'tool' && m.content === 'result:{"x":1}')).toBe(true);
      expect(r.finalText).toBe('done');
    });

    it('stops with max_steps when the model keeps calling tools', async () => {
      const a = await make({ kind: 'endless_tools', tool: 'echo', args: {} });
      const s = makeSink();
      const r = await a.runTurn(req({ maxSteps: 3 }, model), s.sink, new AbortController().signal);
      expect(r.status).toBe('max_steps');
      expect(s.calls.length).toBeLessThanOrEqual(3);
    });

    it('abort signal ends the turn with aborted within 1 s', async () => {
      const a = await make({ kind: 'slow' });
      const ac = new AbortController();
      const t0 = Date.now();
      const p = a.runTurn(req({}, model), makeSink().sink, ac.signal);
      setTimeout(() => ac.abort(), 50);
      const r = await p;
      expect(r.status).toBe('aborted');
      expect(Date.now() - t0).toBeLessThan(1000);
    });

    for (const kind of ['transient', 'rate_limited', 'config', 'fatal'] as const) {
      it(`preserves error kind ${kind}`, async () => {
        const a = await make({ kind: 'error', error: { kind, message: `boom ${kind}` } });
        const r = await a.runTurn(req({}, model), makeSink().sink, new AbortController().signal);
        expect(r.status).toBe('error');
        expect(r.error?.kind).toBe(kind);
        expect(r.error?.message).toContain(`boom ${kind}`);
      });
    }
  });
}
