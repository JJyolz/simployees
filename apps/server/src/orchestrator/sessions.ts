import { newId, type Activity, type ActivationStatus, type Priority, type SessionStatus } from '@simployees/shared';
import type { AppContext } from '../context';
import type { ChatMessage } from '../runtime/types';

export interface Session {
  id: string; employeeId: string; provider: string; providerSessionId: string | null; cwd: string | null;
  status: SessionStatus; activity: Activity; startedAt: string; endedAt: string | null;
  heartbeatAt: string | null; lastError: string | null;
}

export type RefType = 'message' | 'task' | 'meeting' | 'manual';

export interface Activation {
  id: string; employeeId: string; sessionId: string | null; reason: string; refType: RefType | null;
  refId: string | null; input: string; status: ActivationStatus; priority: Priority; attempts: number;
  dedupeKey: string | null; notBefore: string | null; createdAt: string; startedAt: string | null;
  endedAt: string | null; error: string | null;
}

type Row = Record<string, any>;
export const now = () => new Date().toISOString();

export function toSession(r: Row): Session {
  return {
    id: r.id, employeeId: r.employee_id, provider: r.provider, providerSessionId: r.provider_session_id,
    cwd: r.cwd, status: r.status, activity: r.activity, startedAt: r.started_at, endedAt: r.ended_at,
    heartbeatAt: r.heartbeat_at, lastError: r.last_error,
  };
}

export function toActivation(r: Row): Activation {
  return {
    id: r.id, employeeId: r.employee_id, sessionId: r.session_id, reason: r.reason, refType: r.ref_type,
    refId: r.ref_id, input: r.input, status: r.status, priority: r.priority, attempts: r.attempts,
    dedupeKey: r.dedupe_key, notBefore: r.not_before, createdAt: r.created_at, startedAt: r.started_at,
    endedAt: r.ended_at, error: r.error,
  };
}

export function getSession(ctx: AppContext, id: string): Session | undefined {
  const r = ctx.db.raw.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
  return r && toSession(r);
}

/** The employee's current session: the newest one that has not ended. */
export function currentSession(ctx: AppContext, employeeId: string): Session | undefined {
  const r = ctx.db.raw
    .prepare('SELECT * FROM sessions WHERE employee_id = ? AND ended_at IS NULL ORDER BY started_at DESC, rowid DESC LIMIT 1')
    .get(employeeId) as Row | undefined;
  return r && toSession(r);
}

export function listSessions(ctx: AppContext, employeeId: string): Session[] {
  return (ctx.db.raw.prepare('SELECT * FROM sessions WHERE employee_id = ? ORDER BY started_at DESC, rowid DESC')
    .all(employeeId) as Row[]).map(toSession);
}

export function createSession(ctx: AppContext, employeeId: string, provider: string): Session {
  const id = newId('ses');
  ctx.db.tx(() => {
    ctx.db.raw.prepare("INSERT INTO sessions (id, employee_id, provider, status, activity, started_at) VALUES (?, ?, ?, 'idle', 'idle', ?)")
      .run(id, employeeId, provider, now());
    ctx.db.raw.prepare("INSERT INTO session_history (session_id, messages) VALUES (?, '[]')").run(id);
  });
  ctx.bus.emit({ type: 'session.started', employeeId, sessionId: id, payload: { provider } });
  return getSession(ctx, id)!;
}

export function endSession(ctx: AppContext, s: Session): void {
  ctx.db.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(now(), s.id);
  ctx.bus.emit({ type: 'session.ended', employeeId: s.employeeId, sessionId: s.id, payload: { status: s.status } });
}

/** Updates status/activity and emits `session.status` / `activity.changed` only for values that changed. */
export function setSessionState(
  ctx: AppContext, sessionId: string,
  next: { status?: SessionStatus; activity?: Activity; message?: string },
): void {
  const cur = getSession(ctx, sessionId);
  if (!cur) return;
  const status = next.status ?? cur.status;
  const activity = next.activity ?? cur.activity;
  ctx.db.raw.prepare('UPDATE sessions SET status = ?, activity = ?, last_error = COALESCE(?, last_error) WHERE id = ?')
    .run(status, activity, status === 'failed' ? (next.message ?? null) : null, sessionId);
  const base = { employeeId: cur.employeeId, sessionId };
  if (status !== cur.status) {
    ctx.bus.emit({ ...base, type: 'session.status', payload: { status, ...(next.message ? { message: next.message } : {}) } });
  }
  if (activity !== cur.activity) ctx.bus.emit({ ...base, type: 'activity.changed', payload: { activity } });
}

export function loadHistory(ctx: AppContext, sessionId: string): ChatMessage[] {
  const r = ctx.db.raw.prepare('SELECT messages FROM session_history WHERE session_id = ?').get(sessionId) as Row | undefined;
  return r ? JSON.parse(r.messages) : [];
}

export function saveHistory(ctx: AppContext, sessionId: string, messages: ChatMessage[]): void {
  ctx.db.raw.prepare(
    'INSERT INTO session_history (session_id, messages) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET messages = excluded.messages',
  ).run(sessionId, JSON.stringify(messages));
}

/**
 * Drops a trailing assistant tool-call message (and any partial results after it) whose calls did not
 * all get a tool result, as happens when a turn is aborted mid-tool. Providers reject such history.
 */
export function trimDanglingToolCalls(history: ChatMessage[]): ChatMessage[] {
  const i = history.findLastIndex((m) => m.role === 'assistant' && m.toolCalls?.length);
  if (i < 0) return history;
  const answered = new Set(history.slice(i + 1).filter((m) => m.role === 'tool').map((m) => m.toolCallId));
  return history[i]!.toolCalls!.every((c) => answered.has(c.id)) ? history : history.slice(0, i);
}
