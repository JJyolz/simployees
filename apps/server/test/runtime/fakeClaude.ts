import { randomUUID } from 'node:crypto';
import type { Options, Query, SDKMessage, query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

/**
 * A stand-in for the Agent SDK's `query()` that behaves like the real one at the boundary Simployees uses: it reads the
 * same options, lists built-in tools unless `tools: []` removed them, connects to the in-process `simployees` MCP server
 * through a real MCP client (so the zod schemas and handlers really run), asks `canUseTool` for any tool not in
 * `allowedTools`, honours `maxTurns`, `abortController` and `resume`, and ends with a `result` message carrying
 * cumulative usage the way a resumed session does.
 */
export type FakeStep =
  | { text: string }
  | { tool: string; args: unknown } // a full tool name, e.g. mcp__simployees__echo or mcp__ext_files__read
  | { assistantError: string; text: string } // an assistant message with `error` set, then an error result
  | { throw: string }
  | { hang: true }
  | { resultError: 'error_max_budget_usd' | 'error_max_structured_output_retries' | 'error_during_execution'; errors?: string[] }
  | { structured: unknown };

export const BUILT_INS = ['Agent', 'Bash', 'Edit', 'Glob', 'Grep', 'Read', 'ToolSearch', 'WebFetch', 'WebSearch', 'Write'];

export interface FakeClaude {
  query: typeof sdkQuery;
  calls: Options[];
  prompts: string[];
  messages: SDKMessage[];
  /** Sessions the fake knows, with their cumulative spend (a resumed session reports totals that include it). */
  sessions: Map<string, { cost: number; input: number; output: number }>;
}

export function makeFakeClaude(script: FakeStep[] | ((opts: Options, call: number) => FakeStep[]), extra: {
  externalTools?: Record<string, string[]>; endless?: { tool: string; args: unknown }; cost?: number;
} = {}): FakeClaude {
  const fake: FakeClaude = { query: undefined as never, calls: [], prompts: [], messages: [], sessions: new Map() };
  fake.query = (({ prompt, options = {} }: { prompt: string; options?: Options }) => {
    fake.calls.push(options);
    fake.prompts.push(String(prompt));
    const steps = typeof script === 'function' ? script(options, fake.calls.length) : script;
    const gen = run(fake, options, steps, extra);
    const out = gen as unknown as Query;
    (out as unknown as { close(): void }).close = () => { void gen.return(undefined); };
    return out;
  }) as typeof sdkQuery;
  return fake;
}

async function* run(fake: FakeClaude, o: Options, steps: FakeStep[], extra: { externalTools?: Record<string, string[]>; endless?: { tool: string; args: unknown }; cost?: number }): AsyncGenerator<SDKMessage> {
  const emit = (m: Record<string, unknown>) => { fake.messages.push(m as SDKMessage); return m as SDKMessage; };
  const signal = o.abortController?.signal;
  const aborted = () => { const e = new Error('Claude Code process aborted by user'); e.name = 'AbortError'; return e; };
  if (o.resume && !fake.sessions.has(o.resume)) {
    yield emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [`No conversation found with session ID: ${o.resume}`], session_id: randomUUID(), total_cost_usd: 0, usage: {}, modelUsage: {}, num_turns: 0, permission_denials: [] });
    return;
  }
  const sessionId = o.resume ?? randomUUID();
  const prev = fake.sessions.get(sessionId) ?? { cost: 0, input: 0, output: 0 };
  // tools the model sees: built-ins (unless `tools` narrowed them) and every MCP server's tools
  const builtIns = Array.isArray(o.tools) ? o.tools : BUILT_INS;
  const clients = new Map<string, Client>();
  const tools = [...builtIns];
  for (const [key, cfg] of Object.entries(o.mcpServers ?? {})) {
    if (cfg.type === 'sdk' && 'instance' in cfg) {
      const [a, b] = InMemoryTransport.createLinkedPair();
      await (cfg.instance as unknown as { connect(t: unknown): Promise<void> }).connect(a);
      const c = new Client({ name: 'fake-claude', version: '1' });
      await c.connect(b);
      clients.set(key, c);
      for (const t of (await c.listTools()).tools) tools.push(`mcp__${key}__${t.name}`);
    } else {
      for (const t of extra.externalTools?.[key] ?? ['run']) tools.push(`mcp__${key}__${t}`);
    }
  }
  const env = o.env ?? process.env;
  yield emit({
    type: 'system', subtype: 'init', session_id: sessionId, cwd: o.cwd, tools, model: o.model ?? 'claude-default',
    permissionMode: o.permissionMode ?? 'auto', apiKeySource: env.ANTHROPIC_API_KEY ? 'ANTHROPIC_API_KEY' : 'none',
    mcp_servers: Object.keys(o.mcpServers ?? {}).map((name) => ({ name, status: 'connected' })), slash_commands: [], skills: [], plugins: [],
  });
  let turns = 0;
  const finish = (subtype: string, more: Record<string, unknown> = {}) => {
    const input = 10 * (turns + 1);
    const output = 5 * (turns + 1);
    const cost = extra.cost ?? 0.01;
    const total = { cost: prev.cost + cost, input: prev.input + input, output: prev.output + output };
    fake.sessions.set(sessionId, total);
    return emit({
      type: 'result', subtype, is_error: subtype !== 'success', session_id: sessionId, num_turns: turns, total_cost_usd: total.cost,
      usage: { input_tokens: input, output_tokens: output },
      modelUsage: { 'claude-x': { inputTokens: total.input - 4, cacheReadInputTokens: 4, cacheCreationInputTokens: 0, outputTokens: total.output, costUSD: total.cost, webSearchRequests: 0, contextWindow: 1, maxOutputTokens: 1 } },
      permission_denials: [], errors: [], ...more,
    });
  };
  const callTool = async function* (name: string, args: unknown): AsyncGenerator<SDKMessage> {
    const id = `toolu_${randomUUID().slice(0, 8)}`;
    yield emit({ type: 'assistant', session_id: sessionId, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input: args }] } });
    let content: string;
    let isError = false;
    const allowed = (o.allowedTools ?? []).includes(name);
    let decision: { behavior: string; message?: string } = { behavior: 'allow' };
    if (!allowed) {
      const server = name.split('__')[1];
      decision = o.canUseTool
        ? (await o.canUseTool(name, args as Record<string, unknown>, { signal: signal!, toolUseID: id, mcpServer: server ? { name: server, source: clients.has(server) ? 'sdk' : 'dynamic' } : undefined } as never)) ?? { behavior: 'deny', message: 'no answer' }
        : { behavior: 'deny', message: 'no permission handler' };
    }
    if (decision.behavior !== 'allow') {
      content = decision.message ?? 'denied';
      isError = true;
    } else {
      const [, server, tool] = name.split('__');
      const c = server ? clients.get(server) : undefined;
      if (c) {
        const r = await c.callTool({ name: tool!, arguments: args as Record<string, unknown> }) as { content: { text: string }[]; isError?: boolean };
        content = r.content.map((x) => x.text).join('');
        isError = !!r.isError;
      } else {
        content = `external ${name} ran`;
      }
    }
    yield emit({ type: 'user', session_id: sessionId, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
  };
  try {
    for (const step of steps) {
      if (signal?.aborted) throw aborted();
      if ('text' in step && !('assistantError' in step)) {
        yield emit({ type: 'assistant', session_id: sessionId, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: step.text }] } });
      } else if ('tool' in step) {
        if (o.maxTurns !== undefined && turns >= o.maxTurns) { yield finish('error_max_turns'); return; }
        turns++;
        yield* callTool(step.tool, step.args);
      } else if ('assistantError' in step) {
        yield emit({ type: 'assistant', session_id: sessionId, parent_tool_use_id: null, error: step.assistantError, message: { role: 'assistant', content: [{ type: 'text', text: step.text }] } });
        yield finish('error_during_execution', { errors: [] });
        return;
      } else if ('throw' in step) {
        throw new Error(step.throw);
      } else if ('hang' in step) {
        await new Promise<void>((_, reject) => {
          if (signal?.aborted) reject(aborted());
          signal?.addEventListener('abort', () => reject(aborted()), { once: true });
        });
      } else if ('resultError' in step) {
        yield finish(step.resultError, { errors: step.errors ?? [] });
        return;
      } else if ('structured' in step) {
        yield finish('success', { result: '', structured_output: step.structured });
        return;
      }
    }
    if (extra.endless) {
      for (;;) {
        if (signal?.aborted) throw aborted();
        if (o.maxTurns !== undefined && turns >= o.maxTurns) { yield finish('error_max_turns'); return; }
        turns++;
        yield* callTool(extra.endless.tool, extra.endless.args);
      }
    }
    const last = [...steps].reverse().find((s): s is { text: string } => 'text' in s && !('assistantError' in s));
    yield finish('success', { result: last?.text ?? '' });
  } finally {
    for (const c of clients.values()) await c.close().catch(() => undefined);
  }
}
