import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { requeueForActivation } from '../messaging/delivery';
import { toolRisk } from '../tools/host';
import { recoverAttempt, UNKNOWN } from './journal';
import { recoveryInput } from './prompt';
import { currentSession, loadHistory, now, saveHistory, setSessionState, trimDanglingToolCalls } from './sessions';
import { newId } from '@simployees/shared';

/**
 * Runs once at boot, before the server listens. A turn cannot survive a restart, so:
 * running sessions → disconnected, unfinished activations → interrupted (never re-run),
 * pending approvals a turn waited on → expired (merge requests stay pending), running meetings → paused (never
 * resumed on their own; a paused meeting forgets the turn it waited for).
 */
export function reconcileOnBoot(ctx: AppContext): { disconnected: number; interrupted: number; expired: number; meetingsPaused: number; workflowsPaused: number; continued: number } {
  const { db } = ctx;
  const ts = now();
  const workflowsPaused = ctx.workflows.reconcileOnBoot();
  const meetingsPaused = ctx.meetings.engine.reconcileOnBoot();
  const sessions = db.raw
    .prepare("SELECT id FROM sessions WHERE status IN ('running', 'waiting_approval')").all() as { id: string }[];
  for (const { id } of sessions) {
    setSessionState(ctx, id, { status: 'disconnected', activity: 'offline', message: 'server restarted during a turn' });
  }
  // a paid turn the crash cut off may have spent up to its allowance: count it, so a restart cannot reset a budget (P0-C)
  db.raw.prepare(
    `INSERT INTO usage (id, employee_id, session_id, kind, cost_usd, ts, activation_id)
     SELECT 'usg_' || a.id, a.employee_id, a.session_id, 'estimated', a.reserved_usd, ?, a.id FROM activations a
     WHERE a.status = 'running' AND a.reserved_usd IS NOT NULL AND NOT EXISTS (SELECT 1 FROM usage u WHERE u.activation_id = a.id)`,
  ).run(ts);
  // queued ones too: an activation waiting out a retry backoff may already hold delivered messages
  const unfinished = db.raw.prepare("SELECT * FROM activations WHERE status IN ('running', 'queued')").all() as Row[];
  const interrupted = db.raw.prepare(
    "UPDATE activations SET status = 'interrupted', ended_at = ?, error = 'server restarted before the turn finished' WHERE status IN ('running', 'queued')",
  ).run(ts).changes;
  let continued = 0;
  for (const a of unfinished) {
    if (continueInterrupted(ctx, a)) continued++;
    else requeueForActivation(ctx, a.id); // nothing happened yet: its messages go back to the inbox
  }
  // a merge request waits for the CEO, not for a turn: it stays pending (its exact commit is in its detail);
  // so does a simulated demo approval, which no turn waits on either
  const approvals = db.raw.prepare(
    "SELECT id, employee_id, session_id FROM approvals WHERE status = 'pending' AND kind <> 'merge' AND simulated = 0",
  ).all() as { id: string; employee_id: string; session_id: string | null }[];
  db.raw.prepare("UPDATE approvals SET status = 'expired', resolved_at = ?, resolution_note = 'server restarted' WHERE status = 'pending' AND kind <> 'merge' AND simulated = 0").run(ts);
  for (const a of approvals) {
    ctx.bus.emit({
      type: 'approval.resolved', employeeId: a.employee_id, ...(a.session_id ? { sessionId: a.session_id } : {}),
      payload: { approvalId: a.id, status: 'expired', note: 'server restarted' },
    });
  }
  const res = { disconnected: sessions.length, interrupted: Number(interrupted), expired: approvals.length, meetingsPaused, workflowsPaused, continued };
  if (res.disconnected || res.interrupted || res.expired || res.meetingsPaused || res.workflowsPaused) audit(db, 'system', 'boot.reconcile', 'company', res);
  return res;
}

/**
 * What main runs when a company opens (both modes): reconcile, then give every active, non-manual employee who has
 * queued inbox messages or assigned tasks ONE activation, the same rule as normal delivery. Interrupted manual
 * instructions are not re-run. An employee the CEO stopped stays stopped: their work waits for "Resume session" (B1).
 * `at` is when recovery started (rows created later are its own).
 */
export function recoverOnBoot(ctx: AppContext): ReturnType<typeof reconcileOnBoot> & { resumed: number; at: string } {
  const at = now();
  const rec = reconcileOnBoot(ctx);
  const ids = ctx.db.raw.prepare("SELECT id FROM employees WHERE status = 'active' AND autonomy <> 'manual' ORDER BY created_at, rowid").all() as { id: string }[];
  let resumed = 0;
  for (const { id } of ids) {
    if (currentSession(ctx, id)?.status === 'stopped') continue;
    if (ctx.orchestrator.resumePendingWork(id)) resumed++;
  }
  ctx.orchestrator.kick(); // continuations queued by reconcile run now (employees with one get no second activation)
  return { ...rec, resumed, at };
}

type Row = Record<string, any>;

/**
 * P0-B: a turn the crash interrupted after a call with an effect ran (or may have run). Its request and the calls it
 * made go into the session history, its messages stay taken (they are part of that turn, not new), and ONE queued
 * activation continues it. Calls whose outcome is unknown are reported and held for the CEO (see the scheduler).
 * A turn with no such call is left to the old rule: its messages go back to the inbox. Meeting turns are never
 * continued: the meeting engine pauses the meeting and forgets that turn.
 */
function continueInterrupted(ctx: AppContext, a: Row): boolean {
  if (a.status !== 'running' || !a.session_id || a.ref_type === 'meeting') return false;
  const { history, ops } = recoverAttempt(ctx, a.id, a.attempts);
  const effects = ops.filter((o) => (toolRisk(o.name) ?? 'exec') !== 'safe' && (o.status === 'done' || o.status === 'uncertain'));
  // a recovery turn the crash cut off is continued again, even with no effect of its own: its lineage still holds work
  if (!effects.length && a.reason !== 'recovery') return false;
  const kept = trimDanglingToolCalls([...loadHistory(ctx, a.session_id), { role: 'user', content: a.input }, ...history]);
  saveHistory(ctx, a.session_id, kept);
  ctx.db.raw.prepare(
    `INSERT INTO activations (id, employee_id, reason, ref_type, ref_id, input, status, priority, created_at, workflow_run_id, recovers_activation_id)
     VALUES (?, ?, 'recovery', ?, ?, ?, 'queued', ?, ?, ?, ?)`,
  ).run(newId('act'), a.employee_id, a.ref_type, a.ref_id, recoveryInput(), a.priority, now(), a.workflow_run_id ?? null, a.id);
  for (const o of ops.filter((x) => x.status === 'uncertain')) {
    const message = `${o.name} by this employee was running when the server stopped. It may or may not have taken effect, `
      + 'and Simployees will not run it again unless you approve. Check its effect (for example the file, message or task) before approving a repeat.';
    ctx.bus.emit({ type: 'system.notice', employeeId: a.employee_id, payload: { level: 'warning', activationId: a.id, opId: o.id, message } });
    audit(ctx.db, 'system', 'tool.uncertain', o.name, { opId: o.id, activationId: a.id, args: o.args, note: UNKNOWN });
  }
  return true;
}
