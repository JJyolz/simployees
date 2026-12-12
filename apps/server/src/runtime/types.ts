import type { ProviderId, Settings, UsageKind } from '@simployees/shared';

export type JSONSchema = Record<string, unknown>;

export interface ToolSpec { name: string; description: string; parameters: JSONSchema }
export interface ToolCall { id: string; name: string; args: unknown }
/** content goes back to the model */
export interface ToolOutcome { ok: boolean; content: string }
export type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'; content: string;
  toolCalls?: ToolCall[]; toolCallId?: string; name?: string;
};
export interface TurnRequest {
  sessionId: string;
  /** Owner of the session; lets test adapters key scripts per employee. Set by the orchestrator. */
  employeeId?: string;
  providerSessionId?: string; model: string; system: string;
  history: ChatMessage[]; input: string; tools: ToolSpec[]; cwd: string; maxSteps: number;
  budgetUsd?: number;
  /** Ask for structured output: the final reply must be JSON matching this schema (Ollama `format`, Claude `outputFormat`). */
  responseSchema?: JSONSchema;
  /**
   * The employee's assigned, enabled MCP servers, re-validated by the orchestrator when the turn starts. Only
   * adapters that support MCP (claude-sdk) receive them; their tools are gated through `TurnSink.authorizeExternal`.
   */
  mcpServers?: ExternalMcpServer[];
}
export type ExternalMcpServer =
  | { name: string; transport: 'stdio'; command: string; args: string[] }
  | { name: string; transport: 'http'; url: string };
export interface TurnSink {
  text(delta: string): void;
  toolCall(c: ToolCall): void;
  executeTool(c: ToolCall): Promise<ToolOutcome>;
  toolResult(c: ToolCall, o: ToolOutcome): void;
  /**
   * Decides a call to a tool of an external MCP server (which runs outside the Simployees tool host): `ok` lets the
   * provider run it, otherwise `content` is the refusal for the model. Absent means every such call is refused.
   */
  authorizeExternal?(c: ToolCall, server: string): Promise<ToolOutcome>;
  /** Something the CEO should know about this turn (e.g. a provider session could not be resumed). */
  notice?(message: string): void;
}
export interface Usage { kind: UsageKind; inputTokens?: number; outputTokens?: number; costUsd?: number }
export interface RuntimeError { kind: 'transient' | 'rate_limited' | 'config' | 'fatal'; message: string }
export interface TurnResult {
  status: 'ok' | 'max_steps' | 'aborted' | 'error'; finalText: string;
  history: ChatMessage[]; providerSessionId?: string; usage: Usage; error?: RuntimeError;
}
export interface ProviderHealth { available: boolean; detail: string; models?: string[] }
export interface RuntimeAdapter {
  id: ProviderId; label: string;
  capabilities: {
    resume: boolean; interrupt: boolean; usage: UsageKind;
    /** Set for providers that charge money: whether they can cap what one turn spends (`TurnRequest.budgetUsd`). */
    billing?: 'per_turn_cap' | 'uncapped';
  };
  probe(cfg: Settings): Promise<ProviderHealth>;
  runTurn(req: TurnRequest, sink: TurnSink, signal: AbortSignal): Promise<TurnResult>;
}
