import type { Settings } from '@simployees/shared';
import type {
  ChatMessage, ProviderHealth, RuntimeAdapter, RuntimeError, ToolCall, TurnRequest, TurnResult, TurnSink, Usage,
} from '../types';

export type MockStep =
  | { text: string }
  /** args may be computed from the turn request (e.g. to answer a message id found in the input) */
  | { tool: string; args: unknown | ((req: TurnRequest) => unknown) }
  | { error: RuntimeError }
  | { delayMs: number };

/** Deterministic, scriptable adapter for tests. Each runTurn consumes one script (employeeId, else '*'). */
export class MockAdapter implements RuntimeAdapter {
  id = 'mock' as const;
  label = 'Mock (test)';
  capabilities = { resume: true, interrupt: true, usage: 'estimated' as const };
  private scripts = new Map<string, MockStep[][]>();
  private n = 0;

  script(key: string, steps: MockStep[]): void {
    const q = this.scripts.get(key) ?? [];
    q.push(steps);
    this.scripts.set(key, q);
  }

  async probe(_cfg: Settings): Promise<ProviderHealth> {
    return { available: true, detail: 'Mock runtime', models: ['mock'] };
  }

  async runTurn(req: TurnRequest, sink: TurnSink, signal: AbortSignal): Promise<TurnResult> {
    const steps =
      (req.employeeId ? this.scripts.get(req.employeeId)?.shift() : undefined) ??
      this.scripts.get('*')?.shift() ?? [];
    const run = steps.length ? steps : [{ text: 'ok' }];
    const history: ChatMessage[] = [...req.history, { role: 'user', content: req.input }];
    let finalText = '';
    let toolSteps = 0;
    const inChars = req.system.length + history.reduce((n, m) => n + m.content.length, 0);
    const done = (status: TurnResult['status'], error?: RuntimeError): TurnResult => {
      const usage: Usage = { kind: 'estimated', inputTokens: Math.ceil(inChars / 4), outputTokens: Math.ceil(finalText.length / 4) };
      return { status, finalText, history, providerSessionId: req.providerSessionId ?? `mock_${req.sessionId}`, usage, ...(error ? { error } : {}) };
    };

    for (const step of run) {
      if (signal.aborted) return done('aborted');
      if ('text' in step) {
        sink.text(step.text);
        finalText += step.text;
        history.push({ role: 'assistant', content: step.text });
      } else if ('tool' in step) {
        if (toolSteps >= req.maxSteps) return done('max_steps');
        toolSteps++;
        const args = typeof step.args === 'function' ? (step.args as (r: TurnRequest) => unknown)(req) : step.args;
        const call: ToolCall = { id: `call_${++this.n}`, name: step.tool, args };
        history.push({ role: 'assistant', content: '', toolCalls: [call] });
        sink.toolCall(call);
        const outcome = await sink.executeTool(call);
        sink.toolResult(call, outcome);
        history.push({ role: 'tool', content: outcome.content, toolCallId: call.id, name: call.name });
      } else if ('error' in step) {
        return done('error', step.error);
      } else if (!(await sleep(step.delayMs, signal))) {
        return done('aborted');
      }
    }
    return done(signal.aborted ? 'aborted' : 'ok');
  }
}

/** Resolves true after ms, or false immediately when the signal aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const onAbort = () => { clearTimeout(t); resolve(false); };
    const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(true); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
