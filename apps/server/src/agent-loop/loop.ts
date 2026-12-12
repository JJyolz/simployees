import type {
  ChatMessage, JSONSchema, RuntimeError, ToolCall, ToolOutcome, ToolSpec, TurnRequest, TurnResult, TurnSink, Usage,
} from '../runtime/types';

export interface ModelReply { text: string; toolCalls: ToolCall[]; usage: Usage }
export type ChatFn = (msgs: ChatMessage[], tools: ToolSpec[], signal: AbortSignal) => Promise<ModelReply>;

/** Thrown by chat functions to carry a classified error out of the loop. */
export class ProviderError extends Error {
  constructor(public kind: RuntimeError['kind'], message: string) {
    super(message);
  }
}

const isObject = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
const TYPE_OK: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number',
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
  array: (v) => Array.isArray(v),
  object: isObject,
};

/** Minimal JSON-schema check: object type, required keys, primitive types of declared properties. */
export function validateArgs(schema: JSONSchema, args: unknown): string | null {
  if (!isObject(args)) return 'arguments must be a JSON object';
  const a = args as Record<string, unknown>;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const missing = required.filter((k) => a[k] === undefined || a[k] === null);
  if (missing.length) return `missing required: ${missing.join(', ')}`;
  const props = (schema.properties ?? {}) as Record<string, { type?: string }>;
  for (const [k, p] of Object.entries(props)) {
    const ok = typeof p?.type === 'string' ? TYPE_OK[p.type] : undefined;
    if (a[k] === undefined || !ok) continue;
    if (!ok(a[k])) return `"${k}" must be ${p.type} (got ${Array.isArray(a[k]) ? 'array' : typeof a[k]})`;
  }
  return null;
}

function shape(schema: JSONSchema): string {
  const props = (schema.properties ?? {}) as Record<string, { type?: string }>;
  const body = Object.entries(props).map(([k, p]) => `${k}: ${p?.type ?? 'any'}`).join(', ');
  return `{${body}}`;
}

function sumUsage(parts: Usage[]): Usage {
  if (!parts.length) return { kind: 'unavailable' };
  const kind = parts.every((p) => p.kind === 'measured') ? 'measured'
    : parts.some((p) => p.kind !== 'unavailable') ? 'estimated' : 'unavailable';
  const sum = (f: 'inputTokens' | 'outputTokens') => parts.reduce((n, p) => n + (p[f] ?? 0), 0);
  return { kind, inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens') };
}

/** Provider-agnostic tool loop: model call -> validate -> execute via sink -> feed back, until plain text. */
export async function runToolLoop(opts: {
  chat: ChatFn; req: TurnRequest; sink: TurnSink; signal: AbortSignal;
}): Promise<TurnResult> {
  const { chat, req, sink, signal } = opts;
  const history: ChatMessage[] = [...req.history, { role: 'user', content: req.input }];
  const usages: Usage[] = [];
  let finalText = '';
  const done = (status: TurnResult['status'], error?: RuntimeError): TurnResult => ({
    status, finalText, history, usage: sumUsage(usages), ...(req.providerSessionId ? { providerSessionId: req.providerSessionId } : {}),
    ...(error ? { error } : {}),
  });
  const toolNames = req.tools.map((t) => t.name);

  for (let step = 0; step < req.maxSteps; step++) {
    if (signal.aborted) return done('aborted');
    let reply: ModelReply;
    try {
      reply = await chat([{ role: 'system', content: req.system }, ...history], req.tools, signal);
    } catch (e) {
      if (signal.aborted) return done('aborted');
      if (e instanceof ProviderError) return done('error', { kind: e.kind, message: e.message });
      return done('error', { kind: 'fatal', message: e instanceof Error ? e.message : String(e) });
    }
    usages.push(reply.usage);
    if (reply.text) { sink.text(reply.text); finalText = reply.text; }
    // Normalise first: history (re-sent to the provider) must only hold object args.
    const prepared = reply.toolCalls.map((raw) => {
      const spec = req.tools.find((t) => t.name === raw.name);
      const hint = spec ? shape(spec.parameters) : '{}';
      let args: unknown = raw.args ?? {};
      let outcome: ToolOutcome | undefined;
      if (typeof args === 'string') {
        const text = args;
        try { args = text.trim() ? JSON.parse(text) : {}; }
        catch { args = { _raw: text }; outcome = { ok: false, content: `Error: arguments for ${raw.name} are not valid JSON. Send a JSON object like ${hint}.` }; }
      }
      if (!outcome && !isObject(args)) {
        outcome = { ok: false, content: `Error: invalid arguments for ${raw.name}: arguments must be a JSON object. Expected arguments ${hint}.` };
        args = { _raw: JSON.stringify(args) };
      }
      return { call: { ...raw, args } as ToolCall, spec, outcome };
    });
    history.push({ role: 'assistant', content: reply.text, ...(prepared.length ? { toolCalls: prepared.map((p) => p.call) } : {}) });
    if (!prepared.length) return done('ok');

    for (const { call, spec, outcome: pre } of prepared) {
      if (signal.aborted) return done('aborted');
      let outcome = pre;
      if (!outcome && !spec) {
        outcome = { ok: false, content: `Error: unknown tool "${call.name}". Valid tools are: ${toolNames.join(', ') || '(none)'}.` };
      }
      if (!outcome && spec) {
        const bad = validateArgs(spec.parameters, call.args);
        if (bad) outcome = { ok: false, content: `Error: invalid arguments for ${spec.name}: ${bad}. Expected arguments ${shape(spec.parameters)}.` };
      }
      sink.toolCall(call);
      if (!outcome) {
        try { outcome = await sink.executeTool(call); }
        catch (e) { outcome = { ok: false, content: `Error: ${e instanceof Error ? e.message : String(e)}` }; }
      }
      sink.toolResult(call, outcome);
      history.push({ role: 'tool', content: outcome.content, toolCallId: call.id, name: call.name });
    }
  }
  return done('max_steps');
}
