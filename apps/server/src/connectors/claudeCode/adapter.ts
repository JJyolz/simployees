import type { Settings } from '@simployees/shared';
import type { ChatMessage, ProviderHealth, RuntimeAdapter, RuntimeError, TurnRequest, TurnResult, TurnSink, Usage } from '../../runtime/types';
import { scrub, type CallResult } from './cli';
import { decisionSchema, type ClaudeCodeConnector } from './service';

/**
 * Employees on the user's own Claude Code CLI. The CLI only decides: each step sends the employee's instructions,
 * the conversation so far and the allowed actions, and gets back a reply plus at most one proposed action. Simployees
 * then runs that action through its own tool host (permissions, approvals, sandbox, journal, limits), never the
 * CLI. A turn is a short loop of such steps, bounded by the turn's step limit.
 */
const MAX_PROMPT_CHARS = 30_000;
const MAX_RESULT_CHARS = 4_000;

export class ClaudeCodeCliAdapter implements RuntimeAdapter {
  id = 'claude-cli' as const;
  label = 'Claude Code CLI (your Claude plan)';
  capabilities = { resume: false, interrupt: true, usage: 'measured' as const };

  constructor(private connector: ClaudeCodeConnector) {}

  async probe(_cfg: Settings): Promise<ProviderHealth> {
    const why = this.connector.refusal();
    const s = this.connector.status();
    return why ? { available: false, detail: why } : { available: true, detail: `Connected · calls left ${s.remaining.calls}`, models: s.lastModel ? [s.lastModel] : [] };
  }

  async runTurn(req: TurnRequest, sink: TurnSink, signal: AbortSignal): Promise<TurnResult> {
    const history: ChatMessage[] = [...req.history, { role: 'user', content: req.input }];
    const usage: Usage = { kind: 'measured', inputTokens: 0, outputTokens: 0 };
    const names = req.tools.map((t) => t.name);
    const schema = decisionSchema(names);
    const done = (status: TurnResult['status'], finalText: string, error?: RuntimeError): TurnResult => ({ status, finalText, history, usage, ...(error ? { error } : {}) });
    for (let step = 0; ; step++) {
      if (signal.aborted) return done('aborted', '');
      if (step >= req.maxSteps) return done('max_steps', '');
      const r = await this.connector.call({ prompt: render(req, history), schema, model: claudeModel(req.model) }, signal);
      usage.inputTokens! += r.usage.inputTokens ?? 0; usage.outputTokens! += r.usage.outputTokens ?? 0;
      if (!r.ok) {
        if (r.failure === 'aborted') return done('aborted', '');
        return done('error', '', toError(r));
      }
      const out = r.output as { reply?: unknown; action?: { name?: unknown; args?: unknown } | null };
      const reply = typeof out?.reply === 'string' ? out.reply.slice(0, 4000) : '';
      const action = out?.action && typeof out.action === 'object' ? out.action : null;
      if (!action) {
        if (reply) sink.text(reply);
        history.push({ role: 'assistant', content: reply });
        return done('ok', reply);
      }
      // a proposal outside the list is not run: the model is told, as for any invalid call
      const name = typeof action.name === 'string' ? action.name : '';
      const call = { id: `cli_${req.sessionId.slice(-8)}_${step}`, name, args: action.args ?? {} };
      history.push({ role: 'assistant', content: reply, toolCalls: [call] });
      sink.toolCall(call);
      const outcome = names.includes(name)
        ? await sink.executeTool(call)
        : { ok: false, content: `There is no action named "${scrub(name)}". Choose one from the list, or none.` };
      sink.toolResult(call, outcome);
      history.push({ role: 'tool', content: outcome.content.slice(0, MAX_RESULT_CHARS), toolCallId: call.id, name });
    }
  }
}

function toError(r: CallResult): RuntimeError {
  const m = r.message ?? 'The Claude Code CLI call failed.';
  switch (r.failure) {
    case 'quota': return { kind: 'fatal', message: 'Your Claude plan usage limit was reached. The connector is paused and the work is kept; resume it in Settings › Providers when the limit resets.' };
    case 'auth': return { kind: 'config', message: m };
    case 'offline': return { kind: 'transient', message: `Claude Code could not reach Anthropic (${m}). Check the internet connection.` };
    case 'refusal': return { kind: 'fatal', message: 'The model declined this request. Rephrase the task or give it to another employee.' };
    case 'timeout': return { kind: 'transient', message: m };
    default: return { kind: 'fatal', message: `The Claude Code CLI gave no usable answer: ${m}` };
  }
}

/** The text sent on stdin: instructions, the allowed actions, and the conversation, newest kept when it is too long. */
export function render(req: TurnRequest, history: ChatMessage[]): string {
  const actions = req.tools.map((t) => `- ${t.name}: ${t.description}\n  args JSON schema: ${JSON.stringify(t.parameters)}`).join('\n');
  const line = (m: ChatMessage) => {
    if (m.role === 'tool') return `[result of ${m.name}] ${m.content}`;
    if (m.role === 'assistant') return `[you] ${m.content}${m.toolCalls?.length ? ` [proposed ${m.toolCalls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join('; ')}]` : ''}`;
    return `[${m.role}] ${m.content}`;
  };
  const head = `# Your instructions\n${req.system}\n\n# Actions you may propose (Simployees checks and runs them; one at a time)\n${actions || '(none: reply only)'}\n\n# Conversation (oldest first)\n`;
  const tail = '\n\n# Now\nAnswer with the JSON object only: "reply" (what you say) and "action" (one proposed action, or null when you are done).';
  const lines = history.map(line);
  let body = lines.join('\n');
  while (head.length + body.length + tail.length > MAX_PROMPT_CHARS && lines.length > 1) {
    lines.shift();
    body = `[earlier conversation omitted]\n${lines.join('\n')}`;
  }
  return `${head}${body}${tail}`.slice(0, MAX_PROMPT_CHARS);
}

/** Only a Claude model name or alias goes to the CLI; anything else (a local model name) leaves the CLI's default. */
export const claudeModel = (m: string | undefined) => (m && /^(opus|sonnet|haiku|fable|claude-[a-z0-9.-]+)$/i.test(m) ? m : undefined);
