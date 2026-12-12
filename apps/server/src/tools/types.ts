import type { Employee } from '@simployees/shared';
import type { Session } from '../orchestrator/sessions';
import type { ToolCall, ToolOutcome, ToolSpec } from '../runtime/types';

/** Executes agent tools on the server. Implemented in Task 10; the orchestrator only routes calls here. */
export interface ToolHost {
  toolsFor(employee: Employee, session: Session): ToolSpec[];
  /** `hooks.beforeRun` is called once, right before the tool's effect starts (after permission checks and approval). */
  execute(employee: Employee, session: Session, call: ToolCall, signal: AbortSignal, hooks?: { beforeRun?: () => void }): Promise<ToolOutcome>;
  /**
   * Decides a call to a tool of an external MCP server `server` (which the provider runs, outside this host):
   * `ok` lets it run, otherwise `content` is the refusal for the model.
   */
  authorizeExternal?(employee: Employee, session: Session, call: ToolCall, server: string, signal: AbortSignal): Promise<ToolOutcome>;
}

/** No tools: every call is answered with a tool error. Used until the real tool host exists. */
export class NullToolHost implements ToolHost {
  toolsFor(): ToolSpec[] {
    return [];
  }

  async execute(_e: Employee, _s: Session, call: ToolCall): Promise<ToolOutcome> {
    return { ok: false, content: `Unknown tool "${call.name}". No tools are available.` };
  }
}
