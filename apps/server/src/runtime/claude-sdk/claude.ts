import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
  createSdkMcpServer, query as sdkQuery, tool, type CanUseTool, type McpServerConfig, type Options, type SDKMessage,
  type SDKResultMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { Settings } from '@simployees/shared';
import type { Db } from '../../db/db';
import { redact } from '../../events/redact';
import { safeEnv } from '../../tools/workspace/command';
import type {
  ChatMessage, ExternalMcpServer, ProviderHealth, RuntimeAdapter, RuntimeError, ToolCall, TurnRequest, TurnResult, TurnSink, Usage,
} from '../types';
import { zodShapeFromJsonSchema } from './zodFromJsonSchema';
import { quoteUntrusted } from '../../security/untrusted';

/** Running totals a Claude session has reported; a resumed session's result carries them, so a turn's usage is the difference. */
export interface Totals { costUsd: number; inputTokens: number; outputTokens: number }
export interface UsageTotals { get(providerSessionId: string): Totals | undefined; set(providerSessionId: string, t: Totals): void }

export interface ClaudeSdkDeps {
  /** The SDK's `query`; tests pass a fake. */
  query?: typeof sdkQuery;
  /** The Anthropic API key (Settings, else the ANTHROPIC_API_KEY variable). Read per turn. */
  getApiKey(): string | undefined;
  /** The environment the Claude Code process starts from (default process.env); credentials in it are stripped. */
  baseEnv?: NodeJS.ProcessEnv;
  /** CLAUDE_CONFIG_DIR for Claude Code: keeps it away from ~/.claude, so a claude.ai login there is never used. */
  configDir: string;
  findExecutable?: () => string | null;
  usageTotals?: UsageTotals;
  /** When the gated live test last passed on this machine, if ever. */
  liveVerifiedAt?: () => string | null;
}

/** Offered in the model pickers; any other claude-* id or alias typed by the CEO works too. */
export const CLAUDE_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
// the in-process MCP server's name: Claude sees the tools as mcp__simployees__<tool>
const TOOL_SERVER = 'simployees';
/** Approvals can wait long; Simployees' own approval and turn timeouts bound a call, not the MCP layer. */
const TOOL_CALL_TIMEOUT_MS = 6 * 60 * 60 * 1000;
/**
 * Inherited variables Claude Code must not see: Anthropic settings (ANTHROPIC_BASE_URL, ANTHROPIC_CUSTOM_HEADERS, other
 * keys and tokens) and Claude Code's own (CLAUDE_CODE_OAUTH_TOKEN, CLAUDECODE when Simployees was started from Claude Code).
 * Simployees sets the ones it needs itself. Names that look secret are removed first by `safeEnv`, like for agent commands.
 */
const PROVIDER_ENV = /^(ANTHROPIC_|CLAUDE)/i;
/** Cloud provider variables passed through, only when that provider's flag is set in the server's environment. */
const BEDROCK_ENV = /^(CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_SKIP_BEDROCK_AUTH|ANTHROPIC_BEDROCK_BASE_URL|AWS_[A-Z0-9_]+)$/;
const VERTEX_ENV = /^(CLAUDE_CODE_USE_VERTEX|CLAUDE_CODE_SKIP_VERTEX_AUTH|ANTHROPIC_VERTEX_[A-Z0-9_]+|CLOUD_ML_REGION|VERTEX_REGION_[A-Z0-9_]+|GOOGLE_APPLICATION_CREDENTIALS|GOOGLE_CLOUD_PROJECT|GCLOUD_PROJECT)$/;
/** Always blanked for external MCP server processes (with every cloud variable Claude Code was given). */
const MCP_BLANKED = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];
const HISTORY_CONTEXT_MESSAGES = 30;
const HISTORY_CONTEXT_CHARS = 2000;

/** The native Claude Code binary the SDK ships in a per-platform optional package. */
export function findClaudeExecutable(): string | null {
  const req = createRequire(import.meta.url);
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  for (const pkg of [`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`, `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}-musl`]) {
    try {
      const file = join(dirname(req.resolve(`${pkg}/package.json`)), exe);
      if (existsSync(file)) return file;
    } catch {
      // not installed for this platform
    }
  }
  return null;
}

export class MemoryUsageTotals implements UsageTotals {
  private m = new Map<string, Totals>();
  get(id: string) { return this.m.get(id); }
  set(id: string, t: Totals) { this.m.set(id, t); }
}

/** Survives restarts, so the first turn after one still counts only its own usage. */
export class DbUsageTotals implements UsageTotals {
  constructor(private db: Db) {}
  get(id: string): Totals | undefined {
    const r = this.db.raw.prepare('SELECT cost_usd, input_tokens, output_tokens FROM claude_usage_totals WHERE provider_session_id = ?').get(id) as
      { cost_usd: number; input_tokens: number; output_tokens: number } | undefined;
    return r && { costUsd: r.cost_usd, inputTokens: r.input_tokens, outputTokens: r.output_tokens };
  }
  set(id: string, t: Totals): void {
    this.db.raw.prepare(
      `INSERT INTO claude_usage_totals (provider_session_id, cost_usd, input_tokens, output_tokens, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(provider_session_id) DO UPDATE SET cost_usd = excluded.cost_usd, input_tokens = excluded.input_tokens,
         output_tokens = excluded.output_tokens, updated_at = excluded.updated_at`,
    ).run(id, t.costUsd, t.inputTokens, t.outputTokens, new Date().toISOString());
  }
}

/** `<dataDir>/claude-live.json`, written only by the gated live test when a real call succeeded on this computer. */
export function readLiveVerifiedAt(dataDir: string): string | null {
  try {
    const v = JSON.parse(readFileSync(join(dataDir, 'claude-live.json'), 'utf8')) as { liveVerifiedAt?: unknown };
    return typeof v.liveVerifiedAt === 'string' ? v.liveVerifiedAt : null;
  } catch {
    return null;
  }
}

export function markLiveVerified(dataDir: string): void {
  writeFileSync(join(dataDir, 'claude-live.json'), `${JSON.stringify({ liveVerifiedAt: new Date().toISOString() })}\n`);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const text = (v: unknown) => redact(String(v)) as string;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'server';

/**
 * Claude through the Claude Agent SDK, authenticated with an Anthropic API key (or Bedrock/Vertex env flags) only.
 * Every capability goes through the Simployees tool host: Claude Code's built-in tools are switched off (`tools: []`), the
 * Simployees tools are offered by an in-process MCP server named "simployees" whose handlers call `sink.executeTool`, and
 * `canUseTool` refuses everything else except external MCP tools the Simployees gate (`sink.authorizeExternal`) allows.
 */
export class ClaudeSdkAdapter implements RuntimeAdapter {
  id = 'claude-sdk' as const;
  capabilities = { resume: true, interrupt: true, usage: 'measured' as const, billing: 'per_turn_cap' as const };
  private query: typeof sdkQuery;
  private totals: UsageTotals;

  constructor(private deps: ClaudeSdkDeps) {
    this.query = deps.query ?? sdkQuery;
    this.totals = deps.usageTotals ?? new MemoryUsageTotals();
  }

  get label(): string {
    return this.deps.liveVerifiedAt?.() ? 'Claude' : 'Claude (not live-verified)';
  }

  /** Never calls the API: checks for credentials and the Claude Code executable only. */
  async probe(_cfg: Settings): Promise<ProviderHealth> {
    const c = this.credentials();
    if (!c.ok) return { available: false, detail: c.why };
    if (!(this.deps.findExecutable ?? findClaudeExecutable)()) {
      return { available: false, detail: 'The Claude Code program that ships with the Agent SDK is missing. Run npm install again (without --omit=optional).' };
    }
    const how = c.cloud ? `${c.cloud} credentials from the environment` : 'API key saved';
    return { available: true, detail: `${how}. Usage is billed by Anthropic.${this.deps.liveVerifiedAt?.() ? '' : ' Not yet verified with a live call on this computer.'}`, models: CLAUDE_MODELS };
  }

  private credentials(): { ok: true; env: Record<string, string | undefined>; cloud: string | null } | { ok: false; why: string } {
    const base = this.deps.baseEnv ?? process.env;
    const cloud = base.CLAUDE_CODE_USE_BEDROCK === '1' ? 'Amazon Bedrock' : base.CLAUDE_CODE_USE_VERTEX === '1' ? 'Google Vertex AI' : null;
    const key = this.deps.getApiKey();
    if (!key && !cloud) return { ok: false, why: 'No Anthropic API key. Add an Anthropic API key in Settings.' };
    const env: Record<string, string | undefined> = scrubbedEnv(base);
    const cloudVars = cloud ? (cloud === 'Amazon Bedrock' ? BEDROCK_ENV : VERTEX_ENV) : null;
    if (cloudVars) for (const [k, v] of Object.entries(base)) if (cloudVars.test(k) && v !== undefined) env[k] = v;
    if (key) env.ANTHROPIC_API_KEY = key;
    env.CLAUDE_CONFIG_DIR = this.deps.configDir;
    env.CLAUDE_AGENT_SDK_CLIENT_APP = 'simployees/0.1';
    // Claude Code strips Anthropic and cloud credentials from the processes it starts (and keeps the default mode)
    env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB = '1';
    return { ok: true, env, cloud };
  }

  async runTurn(req: TurnRequest, sink: TurnSink, signal: AbortSignal): Promise<TurnResult> {
    const history: ChatMessage[] = [...req.history, { role: 'user', content: req.input }];
    const fail = (error: RuntimeError): TurnResult => ({ status: 'error', finalText: '', history, usage: { kind: 'unavailable' }, error });
    const c = this.credentials();
    if (!c.ok) return fail({ kind: 'config', message: c.why });
    if (signal.aborted) return { status: 'aborted', finalText: '', history, usage: { kind: 'unavailable' } };
    const first = await this.attempt(req, sink, signal, c.env, c.cloud, req.providerSessionId, history);
    if (first !== 'resume_failed') return first;
    sink.notice?.('Could not resume the earlier Claude session (Claude Code no longer has it). Started a new Claude session; the earlier conversation is included as context.');
    const second = await this.attempt(req, sink, signal, c.env, c.cloud, undefined, history);
    return second === 'resume_failed' ? fail({ kind: 'fatal', message: 'Claude Code could not start a session.' }) : second;
  }

  private async attempt(
    req: TurnRequest, sink: TurnSink, signal: AbortSignal, env: Record<string, string | undefined>, cloud: string | null,
    resume: string | undefined, history: ChatMessage[],
  ): Promise<TurnResult | 'resume_failed'> {
    const turn: ChatMessage[] = [];
    let pendingText = '';
    const takeText = () => { const t = pendingText; pendingText = ''; return t; };
    // the model's raw arguments per tool, in order; the MCP handler takes them so the Simployees host sees exactly what was sent
    const pending = new Map<string, { id: string; input: unknown }[]>();
    const simployeesNames = new Set(req.tools.map((t) => `mcp__${TOOL_SERVER}__${t.name}`));
    const external = externalServers(req.mcpServers ?? [], mcpChildEnv(env));
    const externalCalls = new Map<string, ToolCall>();
    const isExternal = (name: string) => [...external.keys()].find((k) => name.startsWith(`mcp__${k}__`));

    const simployees = createSdkMcpServer({
      name: TOOL_SERVER, version: '1.0.0', alwaysLoad: true, timeout: TOOL_CALL_TIMEOUT_MS,
      tools: req.tools.map((spec) => tool(spec.name, spec.description, zodShapeFromJsonSchema(spec.parameters), async (parsed) => {
        const p = pending.get(`mcp__${TOOL_SERVER}__${spec.name}`)?.shift();
        const call: ToolCall = { id: p?.id ?? `call_${randomUUID()}`, name: spec.name, args: p?.input ?? parsed };
        sink.toolCall(call);
        const o = await sink.executeTool(call);
        sink.toolResult(call, o);
        turn.push({ role: 'assistant', content: takeText(), toolCalls: [call] }, { role: 'tool', content: o.content, toolCallId: call.id, name: spec.name });
        return { content: [{ type: 'text' as const, text: o.content }], isError: !o.ok };
      })),
    });
    const canUseTool: CanUseTool = async (name, input, { toolUseID }) => {
      if (simployeesNames.has(name)) return { behavior: 'allow', updatedInput: input }; // the Simployees tool host decides
      const key = isExternal(name);
      if (!key) return { behavior: 'deny', message: `${name} is not available here. Use the Simployees tools you were given.` };
      if (!sink.authorizeExternal) return { behavior: 'deny', message: 'Tools from external MCP servers are not enabled in this session.' };
      const o = await sink.authorizeExternal({ id: toolUseID, name, args: input }, external.get(key)!.name);
      return o.ok ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: o.content };
    };

    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    let stderr = '';
    const exe = (this.deps.findExecutable ?? findClaudeExecutable)();
    const model = pickModel(req.model);
    const options: Options = {
      cwd: req.cwd, systemPrompt: req.system, ...(model ? { model } : {}),
      tools: [], allowedTools: [...simployeesNames], canUseTool, permissionMode: 'default',
      mcpServers: { ...(req.tools.length ? { [TOOL_SERVER]: simployees } : {}), ...Object.fromEntries([...external].map(([k, v]) => [k, v.config])) },
      strictMcpConfig: true, settingSources: [], verbatimPrompts: true, maxTurns: req.maxSteps,
      ...(req.budgetUsd !== undefined ? { maxBudgetUsd: req.budgetUsd } : {}),
      ...(req.responseSchema ? { outputFormat: { type: 'json_schema', schema: req.responseSchema } } : {}),
      ...(resume ? { resume } : {}),
      abortController: ac, env,
      ...(exe ? { pathToClaudeCodeExecutable: exe } : {}),
      stderr: (d) => { stderr = (stderr + d).slice(-2000); },
    };
    const input = /^\s*\//.test(req.input) ? `Message:\n${req.input}` : req.input; // never a Claude Code slash command
    const prompt = !resume && req.history.length ? withEarlierConversation(req.history, input) : input;

    let providerSessionId: string | undefined;
    let result: SDKResultMessage | undefined;
    let assistantError: { code: string; text: string } | undefined;
    let guard: RuntimeError | undefined;
    let thrown: unknown;
    let streamed = false;
    const q = this.query({ prompt, options });
    const it = q[Symbol.asyncIterator]();
    const stopped = new Promise<'stop'>((r) => {
      if (signal.aborted) r('stop');
      signal.addEventListener('abort', () => r('stop'), { once: true });
    });
    try {
      loop: for (;;) {
        const n = await Promise.race([it.next(), stopped]);
        if (n === 'stop' || n.done) break;
        const m = n.value as SDKMessage;
        switch (m.type) {
          case 'system':
            if (m.subtype !== 'init') break;
            providerSessionId = m.session_id;
            guard = checkInit(m.tools, m.apiKeySource, cloud);
            if (guard) break loop;
            break;
          case 'assistant': {
            if (m.parent_tool_use_id) break;
            if (m.error) {
              assistantError = { code: m.error, text: blocksText(m.message.content) };
              break;
            }
            for (const b of m.message.content as { type: string; text?: string; id?: string; name?: string; input?: unknown }[]) {
              if (b.type === 'text' && b.text) {
                streamed = true;
                pendingText += b.text;
                sink.text(b.text);
              } else if (b.type === 'tool_use' && b.name && b.id) {
                streamed = true;
                if (simployeesNames.has(b.name)) {
                  pending.set(b.name, [...(pending.get(b.name) ?? []), { id: b.id, input: b.input }]);
                } else if (isExternal(b.name)) {
                  const call: ToolCall = { id: b.id, name: b.name, args: b.input };
                  externalCalls.set(b.id, call);
                  sink.toolCall(call);
                  turn.push({ role: 'assistant', content: takeText(), toolCalls: [call] });
                }
              }
            }
            break;
          }
          case 'user': {
            if (m.parent_tool_use_id || typeof m.message.content === 'string') break;
            for (const b of m.message.content as { type: string; tool_use_id?: string; content?: unknown; is_error?: boolean }[]) {
              const call = b.type === 'tool_result' && b.tool_use_id ? externalCalls.get(b.tool_use_id) : undefined;
              if (!call) continue;
              const o = { ok: !b.is_error, content: text(typeof b.content === 'string' ? b.content : blocksText(b.content)) };
              sink.toolResult(call, o);
              turn.push({ role: 'tool', content: o.content, toolCallId: call.id, name: call.name });
            }
            break;
          }
          case 'auth_status':
            if (m.error) assistantError = { code: 'authentication_failed', text: m.error };
            break;
          case 'result':
            result = m;
            providerSessionId ??= m.session_id;
            break;
        }
      }
    } catch (e) {
      thrown = e;
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted || guard || !result) {
        ac.abort();
        try { q.close(); } catch { /* already closed */ }
      }
    }

    const usage = this.usage(result, resume);
    const done = (status: TurnResult['status'], finalText: string): TurnResult => ({
      status, finalText, history: [...history, ...turn, { role: 'assistant', content: finalText }], providerSessionId, usage,
    });
    const error = (e: RuntimeError): TurnResult => ({ status: 'error', finalText: '', history: [...history, ...turn], providerSessionId, usage, error: e });

    if (signal.aborted) return done('aborted', takeText());
    if (guard) return error(guard);
    if (resume && !streamed && result?.subtype === 'error_during_execution'
      && (result.startup_failure_reason === 'resume_target_not_found' || /no conversation found/i.test(result.errors.join(' ')))) {
      return 'resume_failed';
    }
    if (assistantError) return error(fromAssistantError(assistantError.code, assistantError.text));
    if (thrown) return error(classify(thrown instanceof Error ? thrown.message : String(thrown)));
    if (!result) return error({ kind: 'fatal', message: `Claude Code ended without a result.${stderr ? ` ${text(clip(stderr.trim(), 500))}` : ''}` });
    switch (result.subtype) {
      case 'success': {
        const final = result.structured_output !== undefined ? JSON.stringify(result.structured_output) : (result.result || pendingText);
        pendingText = '';
        return done('ok', final);
      }
      case 'error_max_turns': return done('max_steps', takeText());
      case 'error_max_budget_usd':
        return error({ kind: 'fatal', message: `Stopped: this turn reached its Claude budget of $${req.budgetUsd ?? '?'} (by the SDK's own cost estimate).` });
      case 'error_max_structured_output_retries':
        return error({ kind: 'fatal', message: 'Claude could not produce a reply that matches the required JSON schema.' });
      default:
        return error(classify(result.errors.join('; ') || 'Claude Code reported an error without details.'));
    }
  }

  /** This turn's share of the session's running totals. */
  private usage(result: SDKResultMessage | undefined, resumed: string | undefined): Usage {
    if (!result) return { kind: 'unavailable' };
    const models = Object.values(result.modelUsage ?? {});
    const cur: Totals = models.length
      ? {
        costUsd: result.total_cost_usd,
        inputTokens: models.reduce((s, m) => s + m.inputTokens + (m.cacheReadInputTokens ?? 0) + (m.cacheCreationInputTokens ?? 0), 0),
        outputTokens: models.reduce((s, m) => s + m.outputTokens, 0),
      }
      : { costUsd: result.total_cost_usd, inputTokens: result.usage?.input_tokens ?? 0, outputTokens: result.usage?.output_tokens ?? 0 };
    const prev = resumed ? this.totals.get(result.session_id) : undefined;
    this.totals.set(result.session_id, cur);
    const less = (a: number, b: number | undefined) => (b !== undefined && a >= b ? a - b : a); // a reset (e.g. /clear) restarts the totals
    return {
      kind: 'measured',
      inputTokens: less(cur.inputTokens, prev?.inputTokens),
      outputTokens: less(cur.outputTokens, prev?.outputTokens),
      costUsd: Math.round(less(cur.costUsd, prev?.costUsd) * 1e6) / 1e6,
    };
  }
}

/** The inherited environment without secret-looking names (the agent-command rule) and without Anthropic/Claude settings. */
function scrubbedEnv(base: NodeJS.ProcessEnv): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(safeEnv(base)).filter(([k]) => !PROVIDER_ENV.test(k)));
}

/**
 * The environment for an external stdio MCP server: the scrubbed base, with the API key, other Anthropic tokens and
 * every cloud credential Claude Code was given set to empty, so the child cannot read them whatever Claude Code merges in.
 */
function mcpChildEnv(claudeEnv: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(scrubbedEnv(claudeEnv))) if (v !== undefined && !BEDROCK_ENV.test(k) && !VERTEX_ENV.test(k)) out[k] = v;
  for (const k of MCP_BLANKED) out[k] = '';
  for (const k of Object.keys(claudeEnv)) if (BEDROCK_ENV.test(k) || VERTEX_ENV.test(k)) out[k] = '';
  return out;
}

/** A claude-* id or a Claude Code alias; anything else (e.g. the Ollama default model) leaves the CLI default. */
function pickModel(model: string): string | undefined {
  return /^claude-|^(opus|sonnet|haiku|fable)(\[1m\])?$/.test(model) ? model : undefined;
}

/** External servers keyed `ext_<name>` (unique, never "simployees"), mapped to the SDK's config shapes. */
function externalServers(list: ExternalMcpServer[], childEnv: Record<string, string>): Map<string, { name: string; config: McpServerConfig }> {
  const out = new Map<string, { name: string; config: McpServerConfig }>();
  for (const s of list) {
    let key = `ext_${slug(s.name)}`;
    for (let i = 2; out.has(key); i++) key = `ext_${slug(s.name)}_${i}`;
    out.set(key, { name: s.name, config: s.transport === 'stdio' ? { type: 'stdio', command: s.command, args: s.args, env: childEnv } : { type: 'http', url: s.url } });
  }
  return out;
}

/** The init message proves the session is what Simployees asked for: only MCP tools, and the API key (or a cloud provider) in use. */
function checkInit(tools: string[], apiKeySource: string, cloud: string | null): RuntimeError | undefined {
  const builtIn = tools.filter((t) => !t.startsWith('mcp__'));
  if (builtIn.length) {
    return { kind: 'fatal', message: `Refused: Claude Code offered built-in tools (${builtIn.slice(0, 5).join(', ')}) that bypass Simployees permissions. Update the Agent SDK or report this.` };
  }
  if (!cloud && apiKeySource !== 'ANTHROPIC_API_KEY') {
    return { kind: 'config', message: `Refused: Claude Code is not using the saved Anthropic API key (credential source: ${apiKeySource}). Simployees only uses API keys. Add an Anthropic API key in Settings.` };
  }
  return undefined;
}

function blocksText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b: { type?: string; text?: string }) => (b?.type === 'text' ? b.text ?? '' : '')).join('');
}

function fromAssistantError(code: string, detail: string): RuntimeError {
  const d = text(clip(detail.trim() || code, 500));
  switch (code) {
    case 'authentication_failed': case 'oauth_org_not_allowed': case 'cloud_credential_error':
      return { kind: 'config', message: `Claude could not authenticate (${d}). Add an Anthropic API key in Settings.` };
    case 'billing_error': case 'account_on_hold': case 'verification_required':
      return { kind: 'config', message: `The Anthropic account cannot be used right now (${d}). Check billing in the Anthropic Console, or add another Anthropic API key in Settings.` };
    case 'model_not_found':
      return { kind: 'config', message: `Claude model not found (${d}). Pick another model for this employee.` };
    case 'rate_limit': case 'overloaded':
      return { kind: 'rate_limited', message: `Claude is rate limited or overloaded: ${d}` };
    case 'server_error':
      return { kind: 'transient', message: `Claude had a server error: ${d}` };
    default:
      return classify(detail || code);
  }
}

function classify(raw: string): RuntimeError {
  const d = text(clip(raw.trim(), 500));
  if (/\b401\b|\b403\b|authenticat|x-api-key|invalid api key|unauthori[sz]ed/i.test(raw)) {
    return { kind: 'config', message: `Claude could not authenticate (${d}). Add an Anthropic API key in Settings.` };
  }
  if (/\b429\b|\b529\b|rate.?limit|overloaded/i.test(raw)) return { kind: 'rate_limited', message: `Claude is rate limited or overloaded: ${d}` };
  if (/ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|network|socket|connection error|timed? ?out/i.test(raw)) {
    return { kind: 'transient', message: `Could not reach Claude: ${d}` };
  }
  return { kind: 'fatal', message: `Claude Code failed: ${d}` };
}

/** A fresh Claude session gets the stored conversation as context (after a provider switch or a lost session). */
export function withEarlierConversation(history: ChatMessage[], input: string): string {
  const lines = history.slice(-HISTORY_CONTEXT_MESSAGES).filter((m) => m.role !== 'system').map((m) => {
    const who = m.role === 'tool' ? `tool ${m.name ?? ''}`.trim() : m.role;
    const calls = m.toolCalls?.length ? ` [called ${m.toolCalls.map((c) => c.name).join(', ')}]` : '';
    // a tool result is content written by others (files, web pages, colleagues): quoted, cut first (SEC-2)
    if (m.role === 'tool') return `[${who}]${calls}\n${quoteUntrusted(clip(m.content, HISTORY_CONTEXT_CHARS))}`;
    return `[${who}] ${clip(m.content, HISTORY_CONTEXT_CHARS)}${calls}`;
  });
  return `Earlier conversation in this session, for context:\n${lines.join('\n')}\n\nNew input:\n${input}`;
}
