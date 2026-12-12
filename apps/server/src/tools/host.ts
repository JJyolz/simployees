import type { Employee } from '@simployees/shared';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { redact } from '../events/redact';
import type { Session } from '../orchestrator/sessions';
import { getEmployee } from '../org/repo';
import type { ToolCall, ToolOutcome, ToolSpec } from '../runtime/types';
import { askCeo } from '../security/approvals';
import { employeeMcp } from '../skills/mcp';
import { requestApprovalTool } from './company/approval';
import { publishFindingTool, queryKnowledgeTool, rememberTool } from './company/knowledge';
import { messagingTools } from './company/messaging';
import { taskTools } from './company/tasks';
import { evaluate, evaluateAll } from './policy';
import { ToolDenied, toolSpec, type Tool } from './registry';
import { commitWorkTool, runCommandTool, runTestsTool } from './workspace/command';
import { fetchUrlTool } from './workspace/fetch';
import { editFileTool, listDirTool, readFileTool, searchFilesTool, writeFileTool } from './workspace/files';
import type { ToolHost } from './types';

export const ALL_TOOLS: Tool[] = [
  ...messagingTools, ...taskTools, queryKnowledgeTool, rememberTool, publishFindingTool, requestApprovalTool,
  listDirTool, readFileTool, searchFilesTool, writeFileTool, editFileTool, runCommandTool, runTestsTool, commitWorkTool, fetchUrlTool,
];
export const TOOL_NAMES: ReadonlySet<string> = new Set(ALL_TOOLS.map((t) => t.name));
/** A Simployees tool's risk; undefined for names Simployees does not know. */
export const toolRisk = (name: string) => ALL_TOOLS.find((t) => t.name === name)?.risk;

/** Tools the CEO switched off for this employee in the Studio; memory off also switches off `remember`. */
export function disabledTools(e: Employee): Set<string> {
  const off = new Set(e.toolsDisabled ?? []);
  if (e.memoryEnabled === false) off.add('remember');
  return off;
}

const AUDITED = new Set(['write', 'exec', 'network']);
const AUDIT_ARGS_CHARS = 2000;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const clip = (v: unknown) => {
  const s = JSON.stringify(v) ?? '';
  return s.length > AUDIT_ARGS_CHARS ? `${s.slice(0, AUDIT_ARGS_CHARS)}…` : s;
};
const clean = (o: ToolOutcome): ToolOutcome => ({ ok: o.ok, content: redact(o.content) as string });

/**
 * Executes agent tool calls. Arguments are untrusted: the caller is the session's employee (never an
 * argument), arguments are schema-checked, the permission policy is read fresh from the database on every
 * call, `ask` waits for the CEO, and security refusals are audited. Content returned to the model is redacted.
 */
export class ToolHostImpl implements ToolHost {
  private tools = new Map(ALL_TOOLS.map((t) => [t.name, t]));
  private specs = new Map(ALL_TOOLS.map((t) => [t.name, toolSpec(t)]));

  constructor(private ctx: AppContext) {}

  /** Tools the policy would not outright deny and the CEO has not switched off. */
  toolsFor(employee: Employee, _session: Session): ToolSpec[] {
    const emp = getEmployee(this.ctx.db, employee.id) ?? employee;
    const off = disabledTools(emp);
    return ALL_TOOLS.filter((t) => !off.has(t.name) && evaluate(emp, t, undefined) !== 'deny').map((t) => this.specs.get(t.name)!);
  }

  async execute(employee: Employee, session: Session, call: ToolCall, signal: AbortSignal, hooks?: { beforeRun?: () => void }): Promise<ToolOutcome> {
    const { ctx } = this;
    const tool = this.tools.get(call.name);
    if (!tool) return { ok: false, content: `Unknown tool "${call.name}". Use one of the tools you were given.` };
    const caller = getEmployee(ctx.db, session.employeeId);
    if (!caller || caller.id !== employee.id) return { ok: false, content: 'This session does not belong to you.' };
    if (disabledTools(caller).has(tool.name)) return { ok: false, content: `The tool ${tool.name} is disabled for you. Use one of the tools you were given.` };

    const parsed = tool.schema.safeParse(call.args);
    if (!parsed.success) {
      const why = parsed.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; ');
      return { ok: false, content: `Invalid arguments for ${tool.name}: ${why}` };
    }
    const args = parsed.data;
    const risks = [tool.risk, ...(tool.extraRisks?.(args) ?? [])];
    const denied = (who: Employee) => {
      audit(ctx.db, who.id, 'tool.denied', tool.name, { risks, profile: who.permissionProfile, args: clip(args) });
      return {
        ok: false,
        content: `Permission denied: your permission profile (${who.permissionProfile}) does not allow ${risks.join('+')} tools like ${tool.name}.`,
      };
    };
    let started = false;
    try {
      const decision = evaluateAll(caller, risks, args);
      if (decision === 'deny') return denied(caller);
      if (decision === 'ask') {
        const summary = (await tool.describe?.(ctx, caller, args)) ?? `use ${tool.name}`;
        const r = await askCeo(ctx, caller, session, { tool: tool.name, risk: risks.join('+'), summary, args }, signal);
        if (r.status !== 'approved') return { ok: false, content: `Denied by CEO: ${r.note ?? r.status}` };
        // permissions may have been lowered while the approval was pending
        const now = getEmployee(ctx.db, caller.id);
        if (!now || evaluateAll(now, risks, args) === 'deny') return denied(now ?? caller);
      }
      if (signal.aborted) return { ok: false, content: 'Stopped.' };
      started = true;
      hooks?.beforeRun?.();
      const out = await tool.handler(ctx, caller, session, args, signal);
      const outcome = typeof out === 'string' ? { ok: true, content: out } : out;
      if (AUDITED.has(tool.risk)) audit(ctx.db, caller.id, 'tool.run', tool.name, { ok: outcome.ok, args: clip(args) });
      return clean(outcome);
    } catch (e) {
      if (e instanceof ToolDenied) {
        audit(ctx.db, caller.id, 'tool.blocked', tool.name, { reason: e.message, args: clip(args) });
      } else if (started && AUDITED.has(tool.risk)) {
        audit(ctx.db, caller.id, 'tool.failed', tool.name, { error: errMsg(e), args: clip(args) });
      }
      if (signal.aborted) return { ok: false, content: 'Stopped.' };
      return clean({ ok: false, content: errMsg(e) });
    }
  }

  /**
   * A tool of an external MCP server runs in the provider (Claude Code), outside this host, so Simployees cannot check
   * what it does: it counts as risk `exec`. The policy decides as for any exec tool (readonly denies, standard and
   * builder ask the CEO, a custom exec `allow` runs it), and the server must still be assigned and enabled.
   */
  async authorizeExternal(employee: Employee, session: Session, call: ToolCall, server: string, signal: AbortSignal): Promise<ToolOutcome> {
    const { ctx } = this;
    const caller = getEmployee(ctx.db, session.employeeId);
    if (!caller || caller.id !== employee.id) return { ok: false, content: 'This session does not belong to you.' };
    const assigned = () => employeeMcp(ctx.db, caller.id).some((m) => m.enabled && m.name === server);
    if (!assigned()) return { ok: false, content: `MCP server ${server} is no longer assigned to you (or is disabled).` };
    const args = clip(call.args);
    const denied = (who: Employee) => {
      audit(ctx.db, who.id, 'tool.denied', call.name, { risks: ['exec'], profile: who.permissionProfile, mcpServer: server, args });
      return { ok: false, content: `Permission denied: your permission profile (${who.permissionProfile}) does not allow exec tools like ${call.name} (MCP server ${server}).` };
    };
    let decision = evaluate(caller, { risk: 'exec' }, call.args);
    if (decision === 'deny') return denied(caller);
    if (decision === 'ask') {
      const summary = `use ${call.name} from MCP server "${server}" (a tool outside Simployees approval control: Simployees cannot check what it does) with ${args}`;
      const r = await askCeo(ctx, caller, session, { tool: call.name, risk: 'exec', summary, args: call.args }, signal);
      if (r.status !== 'approved') return { ok: false, content: `Denied by CEO: ${r.note ?? r.status}` };
      const now = getEmployee(ctx.db, caller.id);
      decision = now ? evaluate(now, { risk: 'exec' }, call.args) : 'deny';
      if (decision === 'deny' || !now) return denied(now ?? caller);
      if (!assigned()) return { ok: false, content: `MCP server ${server} is no longer assigned to you (or is disabled).` };
    }
    if (signal.aborted) return { ok: false, content: 'Stopped.' };
    audit(ctx.db, caller.id, 'mcp.tool', call.name, { mcpServer: server, args });
    return { ok: true, content: '' };
  }
}
