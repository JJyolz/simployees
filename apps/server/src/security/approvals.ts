import { activityForTool, newId, type ApprovalStatus, type Employee } from '@simployees/shared';
import { ApiError, notFound } from '../api/errors';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { redact } from '../events/redact';
import { getSession, now, setSessionState, type Session } from '../orchestrator/sessions';
import { getSettings } from '../settings';

export interface Approval {
  id: string; employeeId: string; sessionId: string | null; kind: string; summary: string;
  detail: Record<string, unknown>; status: ApprovalStatus; createdAt: string; resolvedAt: string | null;
  resolutionNote: string | null;
  /** Set only on demo-company rows: not real agent work. */
  simulated?: boolean;
}
export interface Resolution { status: 'approved' | 'denied' | 'expired'; note: string | null }
export interface ApprovalRequest {
  employeeId: string; sessionId?: string; tool: string; risk: string; summary: string; args: unknown;
  /** 'tool' (default) for an agent's tool call; 'merge' for a CEO merge request (Task 19). */
  kind?: string;
  /** Stored instead of `{ args }` beside tool and risk. */
  detail?: Record<string, unknown>;
  /** The CEO inbox text, instead of "<employee> asks to <summary>" with the arguments. */
  message?: string;
}

type Row = Record<string, any>;
const toApproval = (r: Row): Approval => ({
  id: r.id, employeeId: r.employee_id, sessionId: r.session_id, kind: r.kind, summary: r.summary,
  detail: JSON.parse(r.detail), status: r.status, createdAt: r.created_at, resolvedAt: r.resolved_at,
  resolutionNote: r.resolution_note, ...(r.simulated ? { simulated: true } : {}),
});
const ARGS_CHARS = 6000;

/**
 * CEO approval gates. A request is a row, an `approval.requested` event and an `approval_request` message
 * in the CEO inbox. Only the CEO resolves (via the token-protected API); timeouts and stops expire it.
 */
export class ApprovalService {
  private waiters = new Map<string, (r: Resolution) => void>();

  constructor(private ctx: AppContext) {}

  request(input: ApprovalRequest): Approval {
    const { db, bus } = this.ctx;
    const id = newId('apr');
    const args = redact(input.args);
    // only registered secrets and high-confidence key formats are masked (redact.ts); when that changes what the CEO
    // is asked to approve, the approval says so and gives the original length, so nothing is hidden silently (SEC-1)
    const original = JSON.stringify(input.detail ?? input.args) ?? '';
    const masked = JSON.stringify(input.detail ? redact(input.detail) : args) !== original;
    const summary = masked ? `${input.summary}; content was partly masked (${original.length} characters before masking)` : input.summary;
    const detail = {
      ...(input.detail ? { tool: input.tool, risk: input.risk, ...(redact(input.detail) as object) } : { tool: input.tool, risk: input.risk, args }),
      ...(masked ? { masked: { originalLength: original.length } } : {}),
    };
    db.raw.prepare(
      "INSERT INTO approvals (id, employee_id, session_id, kind, summary, detail, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)",
    ).run(id, input.employeeId, input.sessionId ?? null, input.kind ?? 'tool', summary, JSON.stringify(detail), now());
    bus.emit({
      type: 'approval.requested', employeeId: input.employeeId, ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      payload: { id, employeeId: input.employeeId, tool: input.tool, summary, risk: input.risk },
    });
    audit(db, input.employeeId, 'approval.request', id, { tool: input.tool, risk: input.risk, summary });
    const who = db.raw.prepare('SELECT name FROM employees WHERE id = ?').get(input.employeeId) as { name: string } | undefined;
    let shown = JSON.stringify(args, null, 2);
    if (shown.length > ARGS_CHARS) shown = `${shown.slice(0, ARGS_CHARS)}\n… (cut)`;
    this.ctx.messaging.send({
      senderId: 'system', recipientId: 'ceo', type: 'approval_request', priority: 'high', idempotencyKey: `approval:${id}`,
      body: input.message ? `${input.message}\n\nApprove or deny approval ${id}.`
        : `${who?.name ?? input.employeeId} (${input.employeeId}) asks to ${summary}.\n`
        + `Tool: ${input.tool} (risk: ${input.risk})\nArguments:\n${shown}\n\nApprove or deny approval ${id}.`,
    });
    return this.get(id)!;
  }

  get(id: string): Approval | undefined {
    const r = this.ctx.db.raw.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as Row | undefined;
    return r && toApproval(r);
  }

  list(status?: ApprovalStatus): Approval[] {
    const rows = status
      ? this.ctx.db.raw.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC, rowid DESC').all(status)
      : this.ctx.db.raw.prepare('SELECT * FROM approvals ORDER BY created_at DESC, rowid DESC LIMIT 500').all();
    return (rows as Row[]).map(toApproval);
  }

  /** CEO decision. Throws 404 for an unknown id and 409 when it is no longer pending. */
  resolve(id: string, decision: 'approve' | 'deny', note?: string): Approval {
    if (!this.get(id)) throw notFound('approval');
    const status = decision === 'approve' ? 'approved' : 'denied';
    if (!this.settle(id, status, note ?? null, 'ceo')) throw new ApiError(409, 'conflict', 'approval is no longer pending');
    return this.get(id)!;
  }

  /**
   * Resolves with the decision, or `expired` after timeoutMs. On abort the approval expires with note
   * 'session stopped' and the promise rejects at once.
   */
  wait(id: string, signal: AbortSignal, timeoutMs: number): Promise<Resolution> {
    const cur = this.get(id);
    if (!cur) return Promise.reject(new Error(`approval not found: ${id}`));
    if (cur.status !== 'pending') return Promise.resolve({ status: cur.status, note: cur.resolutionNote });
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.waiters.delete(id);
      };
      const onAbort = () => {
        cleanup();
        try {
          this.settle(id, 'expired', 'session stopped', 'system');
        } catch {
          // the database may be closing during shutdown; boot reconciliation expires it then
        }
        reject(new Error('stopped while waiting for approval'));
      };
      const minutes = Math.round(timeoutMs / 60_000);
      const timer = setTimeout(
        () => this.settle(id, 'expired', `no decision within ${minutes ? `${minutes} min` : `${timeoutMs} ms`}`, 'system'),
        timeoutMs,
      );
      this.waiters.set(id, (r) => { cleanup(); resolve(r); });
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** pending → status, once. Returns false when it was already resolved. */
  private settle(id: string, status: Resolution['status'], note: string | null, actor: string): boolean {
    const { db, bus } = this.ctx;
    const changed = db.raw.prepare(
      "UPDATE approvals SET status = ?, resolved_at = ?, resolution_note = ? WHERE id = ? AND status = 'pending'",
    ).run(status, now(), note, id).changes;
    if (!changed) return false;
    const a = this.get(id)!;
    bus.emit({
      type: 'approval.resolved', employeeId: a.employeeId, ...(a.sessionId ? { sessionId: a.sessionId } : {}),
      payload: { approvalId: id, status, note },
    });
    audit(db, actor, 'approval.resolve', id, { status, note });
    this.waiters.get(id)?.({ status, note });
    return true;
  }
}

/**
 * Asks the CEO and waits. The session shows `waiting_approval` / `awaiting_approval` meanwhile (the
 * watchdog only sweeps `running` sessions) and goes back to `running` afterwards unless it was stopped.
 */
export async function askCeo(
  ctx: AppContext, caller: Employee, session: Session, req: Omit<ApprovalRequest, 'employeeId' | 'sessionId'>, signal: AbortSignal,
): Promise<Resolution> {
  const a = ctx.approvals.request({ ...req, employeeId: caller.id, sessionId: session.id });
  setSessionState(ctx, session.id, { status: 'waiting_approval', activity: 'awaiting_approval' });
  try {
    return await ctx.approvals.wait(a.id, signal, getSettings(ctx.db).approvalTimeoutMs);
  } finally {
    if (!signal.aborted && getSession(ctx, session.id)?.status === 'waiting_approval') {
      setSessionState(ctx, session.id, { status: 'running', activity: activityForTool(req.tool, req.args) });
    }
  }
}
