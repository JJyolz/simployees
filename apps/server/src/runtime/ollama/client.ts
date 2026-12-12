import type { ChatMessage, JSONSchema, ToolCall, ToolSpec, Usage } from '../types';
import { ProviderError, type ModelReply } from '../../agent-loop/loop';

export const DEFAULT_CALL_TIMEOUT_MS = 180_000;

/**
 * P0 item 10, LOCAL edition: inference stays on this computer. Only a loopback address counts (127.0.0.0/8,
 * localhost, ::1); anything else, a LAN address included, is refused before any connection is made.
 */
export function isLoopbackUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(h);
}
export const NOT_LOCAL = 'Local edition: the inference server must run on this computer (127.0.0.1 or localhost). Simployees does not send work to other computers or online services.';
const trim = (u: string) => u.replace(/\/+$/, '');
const snippet = (s: string) => s.replace(/\s+/g, ' ').slice(0, 300);

function toWire(m: ChatMessage): Record<string, unknown> {
  if (m.role === 'assistant' && m.toolCalls?.length) {
    return { role: 'assistant', content: m.content, tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: typeof c.args === 'object' && c.args !== null && !Array.isArray(c.args) ? c.args : {} } })) };
  }
  if (m.role === 'tool') return { role: 'tool', content: m.content, ...(m.name ? { tool_name: m.name } : {}) };
  return { role: m.role, content: m.content };
}

/** Run fetch with the caller's signal plus a timeout; classify failures. */
async function request(url: string, init: RequestInit, signal: AbortSignal, timeoutMs: number, base: string): Promise<Response> {
  if (!isLoopbackUrl(base)) throw new ProviderError('config', NOT_LOCAL);
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    return await fetch(url, { ...init, signal: AbortSignal.any([signal, timeout]) });
  } catch (e) {
    if (signal.aborted) throw e;
    const why = timeout.aborted ? `timed out after ${Math.round(timeoutMs / 1000)} s` : 'connection failed';
    throw new ProviderError('transient', `Ollama not reachable at ${base} — start Ollama (${why})`);
  }
}

export async function ollamaChat(
  baseUrl: string, model: string, messages: ChatMessage[], tools: ToolSpec[], signal: AbortSignal,
  timeoutMs = DEFAULT_CALL_TIMEOUT_MS, format?: JSONSchema,
): Promise<ModelReply> {
  const base = trim(baseUrl);
  const body = {
    model, stream: false, messages: messages.map(toWire), options: { num_ctx: 16384 },
    ...(format ? { format } : {}),
    ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
  };
  const res = await request(`${base}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }, signal, timeoutMs, base);
  let text: string;
  try { text = await res.text(); }
  catch (e) {
    if (signal.aborted) throw e;
    throw new ProviderError('transient', `Ollama not reachable at ${base} — start Ollama (connection dropped)`);
  }
  if (!res.ok) {
    let detail = snippet(text);
    try { const j = JSON.parse(text) as { error?: string }; if (j.error) detail = String(j.error); } catch { /* keep raw */ }
    if (res.status === 429) throw new ProviderError('rate_limited', `Ollama rate limited (429): ${detail}`);
    if (res.status === 404 || /model.*not found/i.test(detail)) {
      throw new ProviderError('config', `model ${model} not pulled — run: ollama pull ${model} (${detail})`);
    }
    throw new ProviderError(res.status >= 500 ? 'transient' : 'fatal', `Ollama error ${res.status}: ${detail}`);
  }
  let json: { message?: { content?: string; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] };
    prompt_eval_count?: number; eval_count?: number; error?: string };
  try { json = JSON.parse(text); }
  catch { throw new ProviderError('fatal', `Ollama returned malformed JSON: ${snippet(text)}`); }
  if (json.error) {
    if (/model.*not found/i.test(json.error)) throw new ProviderError('config', `model ${model} not pulled — run: ollama pull ${model} (${json.error})`);
    throw new ProviderError('transient', `Ollama error: ${json.error}`);
  }
  if (!json.message) throw new ProviderError('fatal', `Ollama returned malformed JSON: ${snippet(text)}`);
  const toolCalls: ToolCall[] = (json.message.tool_calls ?? []).map((c, i) => ({
    id: c.id ?? `call_${Date.now().toString(36)}_${i}`, name: c.function?.name ?? '', args: c.function?.arguments ?? {},
  }));
  const usage: Usage = { kind: 'measured', inputTokens: json.prompt_eval_count ?? 0, outputTokens: json.eval_count ?? 0 };
  return { text: json.message.content ?? '', toolCalls, usage };
}

export async function ollamaTags(baseUrl: string, timeoutMs = 3000): Promise<string[]> {
  const base = trim(baseUrl);
  const res = await request(`${base}/api/tags`, {}, new AbortController().signal, timeoutMs, base);
  if (!res.ok) throw new ProviderError('transient', `Ollama error ${res.status} listing models`);
  const j = (await res.json()) as { models?: { name: string }[] };
  return (j.models ?? []).map((m) => m.name);
}
