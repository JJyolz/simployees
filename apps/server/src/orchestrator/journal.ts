import { createHash, randomUUID } from 'node:crypto';
import type { AppContext } from '../context';
import { redact } from '../events/redact';
import type { ChatMessage, ToolCall, ToolOutcome } from '../runtime/types';
import { now } from './sessions';

/**
 * The tool-call journal (table `tool_ops`). Every call a turn hands to the tool host is written before it runs and
 * updated when it returns, so after a crash Simployees knows which effects happened ('done'), which did not ('failed'),
 * and which it cannot know ('uncertain': the process died while the call ran). The identity of an operation is the
 * employee, the tool name and the canonical arguments.
 */

const RESULT_CHARS = 8000;

export const REPLAYED = 'This exact call already ran before the server restarted, so Simployees did not run it again. Its result then was:\n';
export const UNKNOWN = 'Outcome UNKNOWN: the server stopped while this call was running. Simployees did not run it again. '
  + 'It may or may not have taken effect. Do not repeat it unless the CEO approves.';

/** JSON with object keys sorted, so the same arguments always hash the same. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export const argsHash = (args: unknown) => createHash('sha256').update(canonical(args ?? {})).digest('hex');

export interface OpRow {
  id: string; activation_id: string | null; attempt: number; session_id: string | null; employee_id: string;
  call_id: string; name: string; args: string; args_hash: string; status: string; result: string | null;
  recovered: number; started_at: string; ended_at: string | null;
}

/** Writes the row before the effect: a crash after this point leaves it 'started' (uncertain at boot). */
export function beginOp(
  ctx: AppContext, o: { activationId: string; attempt: number; sessionId: string; employeeId: string; call: ToolCall; workspace: string },
  status: 'started' | 'replayed' | 'done' | 'failed' = 'started', result?: string,
): string {
  const id = `op_${randomUUID()}`;
  ctx.db.raw.prepare(
    `INSERT INTO tool_ops (id, activation_id, attempt, session_id, employee_id, call_id, name, args, args_hash, status, result, started_at, ended_at, workspace)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, o.activationId, o.attempt, o.sessionId, o.employeeId, o.call.id, o.call.name, JSON.stringify(redact(o.call.args ?? {})),
    argsHash(o.call.args), status, result === undefined ? null : clip(result), now(), status === 'started' ? null : now(), o.workspace);
  return id;
}

export function endOp(ctx: AppContext, id: string, outcome: ToolOutcome): void {
  ctx.db.raw.prepare("UPDATE tool_ops SET status = ?, result = ?, ended_at = ? WHERE id = ? AND status = 'started'")
    .run(outcome.ok ? 'done' : 'failed', clip(outcome.content), now(), id);
}

const clip = (s: string) => {
  const r = String(redact(s));
  return r.length > RESULT_CHARS ? `${r.slice(0, RESULT_CHARS)}…` : r;
};

/**
 * The activations a recovery activation continues: the one the crash interrupted, and, after a restart during recovery,
 * every earlier link of the chain. Empty for an ordinary activation.
 */
export function recoveryLineage(ctx: AppContext, activationId: string): string[] {
  const out: string[] = [];
  const up = ctx.db.raw.prepare('SELECT recovers_activation_id AS r FROM activations WHERE id = ?');
  for (let id: string | null = activationId; id && out.length < 50;) {
    id = (up.get(id) as { r: string | null } | undefined)?.r ?? null;
    if (id) out.push(id);
  }
  return out;
}

/**
 * A finished call with the same identity, made by a turn this recovery activation continues, in the same workspace,
 * not answered from the journal yet. Nothing outside that lineage and workspace is ever replayed.
 */
export function recoveredDone(ctx: AppContext, employeeId: string, call: ToolCall, scope: { lineage: string[]; workspace: string }): OpRow | undefined {
  if (!scope.lineage.length) return undefined;
  return ctx.db.raw.prepare(
    `SELECT * FROM tool_ops WHERE employee_id = ? AND name = ? AND args_hash = ? AND status = 'done' AND recovered = 1
       AND workspace = ? AND activation_id IN (SELECT value FROM json_each(?)) ORDER BY rowid LIMIT 1`,
  ).get(employeeId, call.name, argsHash(call.args), scope.workspace, JSON.stringify(scope.lineage)) as OpRow | undefined;
}

/**
 * An earlier call with the same identity in the same workspace whose outcome is unknown. A row from before workspaces
 * were recorded matches any workspace: when in doubt, it holds.
 */
export function uncertainOp(ctx: AppContext, employeeId: string, call: ToolCall, workspace: string): OpRow | undefined {
  return ctx.db.raw.prepare(
    `SELECT * FROM tool_ops WHERE employee_id = ? AND name = ? AND args_hash = ? AND status = 'uncertain'
       AND (workspace IS NULL OR workspace = ?) ORDER BY rowid LIMIT 1`,
  ).get(employeeId, call.name, argsHash(call.args), workspace) as OpRow | undefined;
}

/** Whether an attempt journaled a call with an effect (done or uncertain) that is not a read. */
export function attemptHasEffects(ctx: AppContext, activationId: string, attempt: number, isRead: (name: string) => boolean): boolean {
  const ops = ctx.db.raw.prepare("SELECT name FROM tool_ops WHERE activation_id = ? AND attempt = ? AND status IN ('started', 'done', 'uncertain')")
    .all(activationId, attempt) as { name: string }[];
  return ops.some((o) => !isRead(o.name));
}

export function markReplayed(ctx: AppContext, id: string): void {
  ctx.db.raw.prepare('UPDATE tool_ops SET recovered = 0 WHERE id = ?').run(id);
}

/** Only a CEO approval resolves an uncertain call; a denial, a timeout or a Stop leaves it holding. */
export function markResolved(ctx: AppContext, id: string, note: string): void {
  ctx.db.raw.prepare("UPDATE tool_ops SET status = 'resolved', result = COALESCE(result, '') || ?, ended_at = ? WHERE id = ? AND status = 'uncertain'")
    .run(`\n[resolved: ${note}]`, now(), id);
}

/**
 * Boot: the calls an interrupted attempt made, as history (each call and its result, in order). 'started' rows become
 * 'uncertain' and every row of the attempt is marked recovered.
 */
export function recoverAttempt(ctx: AppContext, activationId: string, attempt: number): { history: ChatMessage[]; ops: OpRow[] } {
  const { db } = ctx;
  db.raw.prepare("UPDATE tool_ops SET status = 'uncertain' WHERE activation_id = ? AND attempt = ? AND status = 'started'").run(activationId, attempt);
  db.raw.prepare('UPDATE tool_ops SET recovered = 1 WHERE activation_id = ? AND attempt = ?').run(activationId, attempt);
  const ops = db.raw.prepare('SELECT * FROM tool_ops WHERE activation_id = ? AND attempt = ? ORDER BY rowid').all(activationId, attempt) as unknown as OpRow[];
  const history: ChatMessage[] = [];
  for (const o of ops) {
    history.push({ role: 'assistant', content: '', toolCalls: [{ id: o.call_id, name: o.name, args: JSON.parse(o.args) }] });
    history.push({ role: 'tool', toolCallId: o.call_id, name: o.name, content: o.status === 'uncertain' ? UNKNOWN : (o.result ?? '') });
  }
  return { history, ops };
}
