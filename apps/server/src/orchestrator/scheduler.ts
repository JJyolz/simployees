import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { activityForTool, newId, type Employee, type Priority, type Settings } from '@simployees/shared';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { activateForInbox, cancelForActivation, requeueForActivation } from '../messaging/delivery';
import { getEmployee, updateEmployee } from '../org/repo';
import { getTask } from '../tasks/repo';
import type { ChatMessage, ExternalMcpServer, RuntimeAdapter, ToolCall, ToolOutcome, TurnResult, TurnSink } from '../runtime/types';
import { employeeMcp, launchConfig } from '../skills/mcp';
import { isSummaryActivation, MEETING_SUMMARY_JSON_SCHEMA } from '../meetings/summary';
import { getSettings } from '../settings';
import { NullToolHost, type ToolHost } from '../tools/types';
import { toolRisk } from '../tools/host';
import { askCeo } from '../security/approvals';
import { planSpend, type SpendPlan } from './spend';
import { argsHash, attemptHasEffects, beginOp, endOp, markReplayed, markResolved, recoveredDone, recoveryLineage, REPLAYED, uncertainOp } from './journal';
import { workspaceRootFor } from '../tools/workspace/jail';
import { buildSystemPrompt, composeTurnInput, continuationInput } from './prompt';
import {
  createSession, currentSession, endSession, getSession, loadHistory, now, saveHistory, setSessionState, toActivation,
  trimDanglingToolCalls,
  type Activation, type RefType, type Session,
} from './sessions';
import { startWatchdog } from './watchdog';

/** Runtimes that receive the employee's MCP servers (Claude Code connects to them; Simployees never does). */
const MCP_PROVIDERS: ReadonlySet<string> = new Set(['claude-sdk']);
/** Runtimes whose provider session can only be resumed from the folder it started in, so the session keeps that cwd. */
const CWD_BOUND_PROVIDERS: ReadonlySet<string> = new Set(['claude-sdk']);

export interface OrchestratorOptions {
  toolHost?: ToolHost;
  /** Wait before retry n (1-based) after a transient/rate-limited error; the last value repeats. */
  backoffMs?: number[];
  heartbeatMs?: number;
  watchdogIntervalMs?: number;
  staleAfterMs?: number;
  /** Text deltas are coalesced into one `turn.text` event per window. */
  textFlushMs?: number;
  /** ISO clock used for scheduling decisions (pump, wake timer, backoff). Tests inject one; default is the real clock. */
  now?: () => string;
  /** How long an aborted turn may take to stop before Simployees releases its slot and ignores whatever it does later. */
  abortGraceMs?: number;
}

export interface EnqueueInput {
  employeeId: string; reason: string; refType?: RefType; refId?: string; input: string;
  dedupeKey?: string; priority?: Priority;
  /** Set by workflows; otherwise derived from the task, meeting or message the activation is about. */
  workflowRunId?: string;
}

type EndReason = 'stop' | 'timeout' | 'disconnected' | 'shutdown' | 'stuck';
/** The same failing tool call (name and arguments) this many times in one turn ends the turn (P1). */
const MAX_SAME_FAILED_CALLS = 3;
/** The same successful call this many times in a row, with nothing else between, is a stalled agent (P0 item 6). */
const MAX_SAME_CALLS_IN_A_ROW = 4;
interface Running {
  activation: Activation; sessionId: string; controller: AbortController;
  endReason?: EndReason; done: Promise<void>; finalText?: string;
  /** Tool calls this attempt handed to the tool host: a retry must not run them again. */
  toolsRan: number;
  /** Resolves when the slot is free: the turn settled, or it was released after the abort grace period. */
  released: Promise<void>;
  release: () => void;
  /** Released while its adapter still runs: everything the adapter does later is ignored. */
  detached?: boolean;
  /** Stopped by the CEO: the turn's inbox messages were cancelled, not put back. */
  messagesCancelled?: boolean;
  graceTimer?: NodeJS.Timeout;
  /** Stops the heartbeat and the turn clock. */
  stopTimers?: () => void;
  timeoutMs?: number;
  /** A provider that charges money; `capUsd` is the allowance held for this turn (undefined: no budget applies). */
  paid?: boolean;
  capUsd?: number;
  /** Why the turn was ended for repeating the same failing call. */
  stuck?: string;
}

/** Called once an activation reaches a final state (done, failed, cancelled, interrupted) or is requeued for a retry. */
export type SettledListener = (activation: Activation, finalText: string) => void;

const STOP_WAIT_MS = 2000;
const ABORT_GRACE_MS = 5000;
const TOOL_RESULT_EVENT_CHARS = 2000;
const PRIORITY_ORDER = "CASE a.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END";
/** The activation `a`'s employee is not stopped: work queued for a session the CEO stopped waits until the CEO acts. */
const NOT_STOPPED = `COALESCE((SELECT s.status FROM sessions s WHERE s.employee_id = a.employee_id AND s.ended_at IS NULL
  ORDER BY s.started_at DESC, s.rowid DESC LIMIT 1), '') <> 'stopped'`;

const settle = (p: Promise<void>, ms = STOP_WAIT_MS) => Promise.race([p, new Promise<void>((r) => setTimeout(r, ms))]);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Runs employee turns. Each employee has one current session; each activation is one turn in it.
 * Event-driven: `pump()` runs on enqueue, turn end and backoff expiry. Nothing polls a model.
 */
export class Orchestrator {
  readonly toolHost: ToolHost;
  private running = new Map<string, Running>(); // by employeeId
  private idleWaiters: (() => void)[] = [];
  private wakeTimer: NodeJS.Timeout | undefined;
  private stopWatchdog: (() => void) | undefined;
  private closed = false;
  private settledListeners: SettledListener[] = [];

  constructor(private ctx: AppContext, private opts: OrchestratorOptions = {}) {
    this.toolHost = opts.toolHost ?? new NullToolHost();
    this.clock = opts.now ?? now;
  }
  private clock: () => string;

  /** Returns null when deduped, the employee is archived, or the hourly limit is hit. */
  enqueue(a: EnqueueInput): Activation | null {
    const { db } = this.ctx;
    const emp = getEmployee(db, a.employeeId);
    if (!emp) throw new Error(`employee not found: ${a.employeeId}`);
    if (emp.status === 'archived') return null;
    if (a.dedupeKey && db.raw.prepare('SELECT 1 FROM activations WHERE dedupe_key = ?').get(a.dedupeKey)) return null;
    // a workflow run that is paused, stopped or out of budget starts no new work
    const admitted = this.ctx.workflows ? this.ctx.workflows.admitActivation(a) : { ok: true, runId: null };
    if (!admitted.ok) return null;
    const limit = getSettings(db).maxActivationsPerEmployeePerHour;
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const { n } = db.raw.prepare('SELECT COUNT(*) AS n FROM activations WHERE employee_id = ? AND created_at > ?')
      .get(emp.id, hourAgo) as { n: number };
    if (n >= limit) {
      this.ctx.bus.emit({
        type: 'limits.hit', employeeId: emp.id,
        payload: { limit: 'maxActivationsPerEmployeePerHour', value: limit, reason: a.reason },
      });
      return null;
    }
    const id = newId('act');
    db.raw.prepare(
      `INSERT INTO activations (id, employee_id, reason, ref_type, ref_id, input, status, priority, dedupe_key, created_at, workflow_run_id)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
    ).run(id, emp.id, a.reason, a.refType ?? null, a.refId ?? null, a.input, a.priority ?? 'normal', a.dedupeKey ?? null, now(), admitted.runId);
    const act = this.activation(id);
    this.pump();
    return act;
  }

  /** Makes sure the employee has a ready current session. No model call. Work held while it was stopped may run now. */
  startSession(employeeId: string): Session {
    const emp = this.employee(employeeId);
    const s = currentSession(this.ctx, emp.id);
    if (!s) return createSession(this.ctx, emp.id, this.providerFor(emp));
    if (['stopped', 'failed', 'disconnected'].includes(s.status)) {
      setSessionState(this.ctx, s.id, { status: 'idle', activity: 'idle' });
      if (s.status === 'stopped') this.pump();
    }
    return currentSession(this.ctx, emp.id)!;
  }

  /**
   * A CEO action (a message or a task assignment) wakes an employee the CEO stopped: the session is ready again and
   * the work held for it may run. Nothing else wakes a stopped employee.
   */
  wakeStopped(employeeId: string): void {
    const s = currentSession(this.ctx, employeeId);
    if (s?.status !== 'stopped') return;
    setSessionState(this.ctx, s.id, { status: 'idle', activity: 'idle' });
    this.pump();
  }

  async stopEmployee(employeeId: string, reason: string): Promise<void> {
    const { wait } = this.halt(employeeId, reason, 'cancel');
    audit(this.ctx.db, 'ceo', 'employee.stop', employeeId, { reason });
    await wait;
    this.checkIdle();
  }

  /** Lets other modules (meetings) move on when a turn they wait for is over. Listeners read the activation status. */
  onSettled(fn: SettledListener): void {
    this.settledListeners.push(fn);
  }

  /** `messages`: Stop all by the CEO cancels the stopped turns' messages; a mode switch keeps them for later. */
  async stopAll(reason: string, messages: 'cancel' | 'requeue' = 'cancel'): Promise<{ stopped: number }> {
    // workflow runs and meetings pause first, so the turns halted below are not counted as failed contributions
    this.ctx.workflows?.pauseAll(reason);
    this.ctx.meetings?.engine.pauseAll(reason);
    const ids = new Set<string>(this.running.keys());
    for (const r of this.ctx.db.raw.prepare("SELECT DISTINCT employee_id FROM activations WHERE status = 'queued'").all() as { employee_id: string }[]) {
      ids.add(r.employee_id);
    }
    const waits = [...ids].map((id) => this.halt(id, reason, messages).wait);
    audit(this.ctx.db, 'ceo', 'stop_all', 'company', { reason, stopped: ids.size });
    await Promise.all(waits);
    this.checkIdle();
    return { stopped: ids.size };
  }

  /** Cancels the queued and running activations of one workflow run; the sessions stay usable. */
  cancelWorkflowRun(runId: string, reason: string): number {
    const { db } = this.ctx;
    const queued = db.raw.prepare("SELECT id FROM activations WHERE workflow_run_id = ? AND status = 'queued'").all(runId) as { id: string }[];
    db.raw.prepare("UPDATE activations SET status = 'cancelled', ended_at = ?, error = ? WHERE workflow_run_id = ? AND status = 'queued'")
      .run(now(), reason, runId);
    for (const { id } of queued) requeueForActivation(this.ctx, id);
    for (const { id } of queued) this.notifySettled(id, '');
    // a cancelled queued activation may have been the one that would read newer messages
    const touched = new Set((queued.length ? db.raw.prepare(`SELECT DISTINCT employee_id FROM activations WHERE id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(queued.map((x) => x.id))) as { employee_id: string }[] : []).map((r) => r.employee_id));
    for (const id of touched) activateForInbox(this.ctx, id);
    let n = queued.length;
    for (const run of this.running.values()) {
      const r = db.raw.prepare("UPDATE activations SET status = 'cancelled', ended_at = ?, error = ? WHERE id = ? AND workflow_run_id = ? AND status = 'running'")
        .run(now(), reason, run.activation.id, runId);
      if (!r.changes) continue;
      n++;
      run.endReason = 'stop';
      requeueForActivation(this.ctx, run.activation.id);
      this.abortRun(run);
      setSessionState(this.ctx, run.sessionId, { status: 'idle', activity: 'idle' });
    }
    this.checkIdle();
    return n;
  }

  /** Starts queued work now (after boot recovery queued some directly). */
  kick(): void {
    this.pump();
  }

  pauseEmployee(employeeId: string): Employee {
    return this.setEmployeeStatus(employeeId, 'paused');
  }

  resumeEmployee(employeeId: string): Employee {
    const e = this.setEmployeeStatus(employeeId, 'active');
    this.resumePendingWork(e.id);
    this.pump();
    return e;
  }

  /**
   * Gives an active, non-manual employee with pending work ONE activation, the same rule as normal delivery: their
   * oldest highest-priority assigned task (its turn also reads the inbox), else their queued inbox messages.
   * Nothing when they already have work queued or running. Used after boot recovery, on "Resume session" and on
   * un-pause; never by stop or stop-all. Returns whether an activation is now queued.
   */
  resumePendingWork(employeeId: string): boolean {
    const { db } = this.ctx;
    const emp = getEmployee(db, employeeId);
    if (!emp || emp.status !== 'active' || emp.autonomy === 'manual' || this.running.has(emp.id)) return false;
    const queued = () => !!db.raw.prepare(
      "SELECT 1 FROM activations WHERE employee_id = ? AND status = 'queued' AND COALESCE(ref_type, '') <> 'meeting' LIMIT 1",
    ).get(emp.id);
    if (queued()) return false;
    const started = () => this.running.has(emp.id) || queued(); // enqueue may start the turn at once
    const tasks = db.raw.prepare(
      `SELECT id FROM tasks WHERE assignee_id = ? AND status IN ('assigned', 'in_progress')
       ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, created_at, rowid`,
    ).all(emp.id) as { id: string }[];
    for (const t of tasks) {
      this.ctx.tasks.nudge(t.id, 'You have this task assigned and it is not finished. Continue it.', `resume:${randomUUID()}`);
      if (started()) return true; // a paused workflow run refuses its tasks' activations: try the next task
    }
    activateForInbox(this.ctx, emp.id);
    return started();
  }

  /** Ends the current session (stopping its work) and starts a new one with empty history. */
  async restartSession(employeeId: string): Promise<Session> {
    const emp = this.employee(employeeId);
    await this.halt(emp.id, 'session restarted', 'requeue').wait;
    const old = currentSession(this.ctx, emp.id);
    if (old) endSession(this.ctx, old);
    const s = createSession(this.ctx, emp.id, this.providerFor(emp));
    audit(this.ctx.db, 'ceo', 'employee.restart', emp.id, { oldSessionId: old?.id ?? null, sessionId: s.id });
    this.checkIdle();
    return s;
  }

  /** Resolves when nothing is running and no runnable activation is queued (paused employees excluded). */
  onIdle(): Promise<void> {
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
      this.checkIdle();
    });
  }

  startWatchdog(): void {
    this.stopWatchdog?.();
    this.stopWatchdog = startWatchdog(this.ctx, {
      intervalMs: this.opts.watchdogIntervalMs ?? 5000, staleAfterMs: this.opts.staleAfterMs ?? 60_000,
    });
  }

  /** Called by the watchdog: abort an in-process turn whose session lost its heartbeat. */
  markDisconnected(sessionId: string): void {
    for (const run of this.running.values()) {
      if (run.sessionId !== sessionId) continue;
      run.endReason ??= 'disconnected';
      this.abortRun(run);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopWatchdog?.();
    clearTimeout(this.wakeTimer);
    const runs = [...this.running.values()];
    for (const run of runs) {
      run.endReason ??= 'shutdown';
      clearTimeout(run.graceTimer);
      run.controller.abort();
    }
    await Promise.all(runs.map((r) => settle(r.done)));
    for (const w of this.idleWaiters.splice(0)) w();
  }

  // ---- scheduling -------------------------------------------------------------------------

  private pump(): void {
    if (this.closed) return;
    const { db } = this.ctx;
    // an overnight run may lower the concurrency (P1 item 22)
    const night = this.ctx.overnight?.concurrencyCap();
    const cap = Math.min(getSettings(db).maxConcurrentAgents, night ?? Infinity);
    const pumpedAt = this.clock();
    const next = db.raw.prepare(
      `SELECT a.* FROM activations a JOIN employees e ON e.id = a.employee_id
       WHERE a.status = 'queued' AND e.status = 'active' AND (a.not_before IS NULL OR a.not_before <= ?)
         AND a.employee_id NOT IN (SELECT value FROM json_each(?)) AND ${NOT_STOPPED}
       ORDER BY ${PRIORITY_ORDER}, a.created_at, a.rowid LIMIT 1`,
    );
    const waiting = new Set<string>(); // employees whose paid turn waits for allowance other running turns hold
    while (this.running.size < cap) {
      if (this.ctx.overnight && !this.ctx.overnight.mayStart()) { void this.ctx.overnight.tick().catch(() => {}); break; } // P1 item 22
      const row = next.get(pumpedAt, JSON.stringify([...this.running.keys(), ...waiting])) as Record<string, unknown> | undefined;
      if (!row) break;
      const act = toActivation(row);
      const plan = this.spendPlan(act);
      if (plan.kind === 'wait') waiting.add(act.employeeId);
      else if (plan.kind === 'refuse') this.refuseSpend(act, plan);
      else this.start(act, plan);
    }
    this.scheduleWake(pumpedAt);
    this.checkIdle();
  }

  /**
   * One cheap timer for the earliest backoff expiry. `since` is the instant pump() looked for runnable work:
   * a backoff that expired after that look (but before now) must still get a timer, not be lost.
   */
  private scheduleWake(since: string): void {
    clearTimeout(this.wakeTimer);
    const r = this.ctx.db.raw.prepare(
      `SELECT MIN(a.not_before) AS t FROM activations a JOIN employees e ON e.id = a.employee_id
       WHERE a.status = 'queued' AND e.status = 'active' AND a.not_before > ? AND ${NOT_STOPPED}`,
    ).get(since) as { t: string | null };
    if (r.t) this.wakeTimer = setTimeout(() => this.pump(), Math.max(0, Date.parse(r.t) - Date.now()));
  }

  private checkIdle(): void {
    if (!this.idleWaiters.length) return;
    if (!this.closed) {
      if (this.running.size) return;
      const queued = this.ctx.db.raw.prepare(
        `SELECT 1 FROM activations a JOIN employees e ON e.id = a.employee_id WHERE a.status = 'queued' AND e.status = 'active' AND ${NOT_STOPPED} LIMIT 1`,
      ).get();
      if (queued) return;
    }
    for (const w of this.idleWaiters.splice(0)) w();
  }

  private spendPlan(act: Activation): SpendPlan {
    const emp = getEmployee(this.ctx.db, act.employeeId)!;
    let adapter: RuntimeAdapter | undefined;
    try { adapter = this.ctx.adapters.get(this.providerFor(emp) as RuntimeAdapter['id']); } catch { adapter = undefined; }
    return planSpend(this.ctx, emp, act, adapter);
  }

  /** A paid turn the budgets do not allow: it never starts; its messages go back to the inbox; the reason is said. */
  private refuseSpend(act: Activation, plan: Extract<SpendPlan, { kind: 'refuse' }>): void {
    const { ctx } = this;
    ctx.db.raw.prepare("UPDATE activations SET status = 'failed', ended_at = ?, error = ? WHERE id = ? AND status = 'queued'")
      .run(now(), plan.reason, act.id);
    requeueForActivation(ctx, act.id);
    const s = currentSession(ctx, act.employeeId);
    if (s) setSessionState(ctx, s.id, { status: 'failed', activity: 'failed', message: plan.reason });
    const name = getEmployee(ctx.db, act.employeeId)?.name ?? act.employeeId;
    ctx.bus.emit({ type: 'limits.hit', employeeId: act.employeeId, payload: { limit: 'budget', scope: plan.scope, activationId: act.id, employeeName: name, reason: plan.reason } });
    audit(ctx.db, 'system', 'budget.refused', act.employeeId, { activationId: act.id, scope: plan.scope, reason: plan.reason });
    this.notifySettled(act.id, '');
  }

  private start(act: Activation, plan: SpendPlan = { kind: 'free' }): void {
    const { db } = this.ctx;
    const emp = getEmployee(db, act.employeeId)!;
    const provider = this.providerFor(emp);
    let session = currentSession(this.ctx, emp.id) ?? createSession(this.ctx, emp.id, provider);
    if (session.provider !== provider) {
      // a different provider cannot resume the old provider-side session
      db.raw.prepare('UPDATE sessions SET provider = ?, provider_session_id = NULL, cwd = NULL WHERE id = ?').run(provider, session.id);
      session = { ...session, provider, providerSessionId: null, cwd: null };
    }
    const capUsd = plan.kind === 'run' ? plan.capUsd : undefined;
    db.raw.prepare("UPDATE activations SET status = 'running', attempts = attempts + 1, started_at = ?, session_id = ?, not_before = NULL, reserved_usd = ? WHERE id = ?")
      .run(now(), session.id, capUsd ?? null, act.id);
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    const run: Running = {
      activation: this.activation(act.id), sessionId: session.id, controller: new AbortController(), done: Promise.resolve(),
      toolsRan: 0, released, release, paid: plan.kind === 'run', capUsd,
    };
    this.running.set(emp.id, run);
    run.done = this.runTurn(run, emp, session, getSettings(db))
      .catch((e) => this.onTurnCrash(run, e))
      .finally(() => {
        clearTimeout(run.graceTimer);
        run.stopTimers?.();
        if (!run.detached) this.freeSlot(run, run.finalText ?? '');
      });
  }

  /** The turn is over (or released): its slot goes to the next queued activation. */
  private freeSlot(run: Running, finalText: string): void {
    if (this.running.get(run.activation.employeeId) === run) this.running.delete(run.activation.employeeId);
    run.release();
    this.notifySettled(run.activation.id, finalText);
    this.pump();
  }

  /** Aborts a running turn. An adapter that does not stop within the grace period is released (see `detach`). */
  private abortRun(run: Running, reason?: EndReason): void {
    if (reason) run.endReason ??= reason;
    run.controller.abort();
    if (run.graceTimer || run.detached) return;
    run.graceTimer = setTimeout(() => this.detach(run), this.opts.abortGraceMs ?? ABORT_GRACE_MS);
    run.graceTimer.unref?.();
  }

  /**
   * An aborted adapter that has not settled after the grace period: free its slot and finish its activation now.
   * Its promise may still settle later; whatever it then does (tools, text, history, usage) is ignored.
   */
  private detach(run: Running): void {
    if (this.closed || run.detached) return;
    run.detached = true;
    run.stopTimers?.();
    const { db } = this.ctx;
    const act = run.activation;
    const why = 'The turn did not stop when asked, so Simployees released it; anything it does later is ignored.';
    try {
      switch (run.endReason) {
        case 'stop':
          break; // halt() or a workflow cancel already settled the activation and the session
        case 'disconnected':
          db.raw.prepare("UPDATE activations SET status = 'interrupted', ended_at = ?, error = ? WHERE id = ? AND status = 'running'")
            .run(now(), `session heartbeat lost. ${why}`, act.id);
          requeueForActivation(this.ctx, act.id);
          setSessionState(this.ctx, run.sessionId, { status: 'disconnected', activity: 'offline' });
          break;
        case 'stuck':
          this.fail(run, `${run.stuck} ${why}`);
          break;
        default:
          this.fail(run, `Turn timed out after ${run.timeoutMs} ms and did not stop. ${why}`);
      }
      this.ctx.bus.emit({
        type: 'system.notice', employeeId: act.employeeId, sessionId: run.sessionId,
        payload: { level: 'warning', activationId: act.id, message: why },
      });
    } catch {
      // best effort; boot reconciliation is the backstop
    }
    this.freeSlot(run, '');
  }

  // ---- one turn ---------------------------------------------------------------------------

  private async runTurn(run: Running, emp: Employee, session: Session, settings: Settings): Promise<void> {
    const { ctx } = this;
    const act = run.activation;
    const ids = { employeeId: emp.id, sessionId: session.id };
    setSessionState(ctx, session.id, { status: 'running', activity: 'thinking' });
    // timers of a turn that outlives a mode switch must not throw on the closed database (that would crash the server)
    const safe = (fn: () => void) => () => { try { fn(); } catch (e) { if (!this.closed) throw e; } };
    const beat = safe(() => ctx.db.raw.prepare('UPDATE sessions SET heartbeat_at = ? WHERE id = ?').run(now(), session.id));
    beat();
    ctx.bus.emit({ ...ids, type: 'turn.started', payload: { activationId: act.id, reason: act.reason, attempt: act.attempts } });
    // the heartbeat and the turn clock run from here, so a slow worktree preparation is neither "lost" nor unbounded
    const heartbeat = setInterval(beat, this.opts.heartbeatMs ?? 5000);
    // the turn clock does not run out while the CEO is deciding on an approval (that wait has its own timeout)
    const onTimeout = safe(() => {
      if (getSession(ctx, session.id)?.status === 'waiting_approval') {
        timeout = setTimeout(onTimeout, settings.turnTimeoutMs);
        return;
      }
      this.abortRun(run, 'timeout');
    });
    let timeout = setTimeout(onTimeout, settings.turnTimeoutMs);
    run.timeoutMs = settings.turnTimeoutMs;
    run.stopTimers = () => { clearInterval(heartbeat); clearTimeout(timeout); };

    // a task of a connected code project runs in the employee's own worktree, made before the turn starts
    // (never in the demo company: its turns touch no repository and no disk)
    const preparing = ctx.mode === 'demo' ? undefined : ctx.git.prepareForActivation(emp, act);
    if (preparing) {
      try {
        // P0: the worktree's state is kept before the turn changes it; no snapshot, no turn (fail closed)
        const ws = await preparing;
        if (ws) { await ctx.git.snapshotTurn(ws); await ctx.git.catchUpWithBase(ws); }
      } catch (e) {
        const message = `Could not prepare the project worktree: ${errMsg(e)}`;
        ctx.bus.emit({ ...ids, type: 'turn.ended', payload: { activationId: act.id, status: 'error', error: { kind: 'config', message } } });
        if (!run.detached) this.fail(run, message);
        return;
      }
      if (run.detached) return; // released while the worktree was prepared
    }
    let adapter: RuntimeAdapter;
    try {
      adapter = ctx.adapters.get(session.provider as RuntimeAdapter['id']);
    } catch {
      const message = `Provider "${session.provider}" is not available: no runtime is registered for it. Pick another provider for ${emp.name}.`;
      ctx.bus.emit({ ...ids, type: 'turn.ended', payload: { activationId: act.id, status: 'error', error: { kind: 'config', message } } });
      this.fail(run, message);
      return;
    }

    const notice = (message: string, level: 'warning' | 'error' = 'warning') =>
      ctx.bus.emit({ ...ids, type: 'system.notice', payload: { level, activationId: act.id, message } });
    let providerSessionId = session.providerSessionId ?? undefined;
    if (session.cwd && !existsSync(session.cwd)) {
      // e.g. a merged worktree was removed: the provider session cannot be resumed from there
      ctx.db.raw.prepare('UPDATE sessions SET cwd = NULL, provider_session_id = NULL WHERE id = ?').run(session.id);
      notice(`The folder ${session.cwd} of ${emp.name}'s earlier ${adapter.label.split(' (')[0]} session no longer exists. Started a new ${adapter.label.split(' (')[0]} session; the earlier conversation is included as context.`);
      session = { ...session, cwd: null, providerSessionId: null };
      providerSessionId = undefined;
    }
    // a demo turn is scripted and calls no tools: it gets a folder that is never created, so the demo never writes to disk
    const cwd = session.cwd ?? (ctx.mode === 'demo' ? join(ctx.dataDir, 'demo-has-no-workspace') : workspaceRootFor(ctx, emp, act));
    const lineage = recoveryLineage(ctx, act.id); // P1: what a recovery turn may be answered from
    const failures = new Map<string, number>(); // P1: failing calls of this turn by name and arguments
    let streak = { key: '', n: 0 }; // P0 item 6: the same call back to back
    const summary = isSummaryActivation(act); // a meeting summary is structured output, no tools
    const mcpServers = MCP_PROVIDERS.has(adapter.id) && !summary ? this.mcpForTurn(emp, notice) : undefined;

    let textBuf = '';
    let textTimer: NodeJS.Timeout | undefined;
    const flushText = () => {
      clearTimeout(textTimer);
      textTimer = undefined;
      if (!textBuf) return;
      ctx.bus.emit({ ...ids, type: 'turn.text', payload: { activationId: act.id, text: textBuf } });
      textBuf = '';
    };
    const signal = run.controller.signal;
    const late = () => run.detached; // released after an abort: the adapter's later calls change nothing
    const sink: TurnSink = {
      text: (delta) => {
        if (late()) return;
        textBuf += delta;
        textTimer ??= setTimeout(safe(flushText), this.opts.textFlushMs ?? 200);
      },
      toolCall: (c: ToolCall) => {
        if (late()) return;
        flushText();
        ctx.bus.emit({ ...ids, type: 'turn.tool_call', payload: { activationId: act.id, id: c.id, name: c.name, args: c.args } });
        setSessionState(ctx, session.id, { activity: activityForTool(c.name, c.args) });
      },
      executeTool: async (c) => {
        // a released turn, or one still calling tools after the company closed (shutdown, crash, mode switch), runs nothing
        if (late() || this.closed) return { ok: false, content: 'This turn was stopped; the tool did not run.' };
        const op = { activationId: act.id, attempt: act.attempts, sessionId: session.id, employeeId: emp.id, call: c, workspace: cwd };
        // a call with an effect is journaled; after a crash, an exact repeat is answered from the journal (P0-B)
        if ((toolRisk(c.name) ?? 'safe') !== 'safe') {
          const done = recoveredDone(ctx, emp.id, c, { lineage, workspace: cwd });
          if (done) {
            const content = `${REPLAYED}${done.result ?? ''}`;
            ctx.db.tx(() => { markReplayed(ctx, done.id); beginOp(ctx, op, 'replayed', content); });
            return { ok: true, content };
          }
          const unsure = uncertainOp(ctx, emp.id, c, cwd);
          if (unsure) {
            const r = await askCeo(ctx, emp, session, {
              tool: c.name, risk: 'recovery', args: c.args,
              summary: `repeat ${c.name}, which may already have run before the server restarted (its outcome is unknown)`,
            }, signal).catch(() => ({ status: 'expired' as const, note: 'stopped' }));
            if (late() || this.closed || signal.aborted) return { ok: false, content: 'This turn was stopped; the tool did not run.' };
            // only an approval resolves it; a denial, timeout or Stop leaves it holding the next identical call too
            if (r.status === 'approved') markResolved(ctx, unsure.id, 'the CEO approved running it again');
            else {
              const content = `Not run: the CEO did not approve repeating a call whose earlier outcome is unknown (${r.note ?? r.status}).`;
              beginOp(ctx, op, 'failed', content);
              return { ok: false, content };
            }
          }
        }
        run.toolsRan++;
        // the journal row starts when the effect starts (after any approval wait), so a crash while waiting is not "uncertain"
        let opId: string | undefined;
        let outcome: ToolOutcome;
        try {
          outcome = await this.toolHost.execute(emp, session, c, signal, { beforeRun: () => { if (!late()) opId = beginOp(ctx, op); } });
        } catch (e) {
          outcome = { ok: false, content: `Tool "${c.name}" failed: ${errMsg(e)}` };
        }
        if (!this.closed) {
          if (opId) endOp(ctx, opId, outcome);
          else beginOp(ctx, op, outcome.ok ? 'done' : 'failed', outcome.content); // refused before running, or a host without the hook
        }
        return outcome;
      },
      toolResult: (c, o) => {
        if (late()) return;
        ctx.bus.emit({
          ...ids, type: 'turn.tool_result',
          payload: { activationId: act.id, id: c.id, name: c.name, ok: o.ok, content: o.content.slice(0, TOOL_RESULT_EVENT_CHARS) },
        });
        // P1: a model repeating the same failing call (qwen2.5:7b in the live trial) is stopped, not left to burn the turn;
        // P0 item 6: so is one repeating the same action back to back with nothing in between (a stalled agent)
        if (run.stuck) return;
        const key = `${c.name}:${argsHash(c.args)}`;
        streak = streak.key === key ? { key, n: streak.n + 1 } : { key, n: 1 };
        if (o.ok && streak.n < MAX_SAME_CALLS_IN_A_ROW) return;
        const n = o.ok ? streak.n : (failures.get(key) ?? 0) + 1;
        if (!o.ok) failures.set(key, n);
        if (!o.ok && n < MAX_SAME_FAILED_CALLS) return;
        run.stuck = o.ok
          ? `Stopped: ${emp.name} repeated the same action (${c.name}) ${n} times in a row without doing anything else.`
          : `Stopped: ${emp.name} made the same failing call (${c.name}) ${n} times in one turn. Last error: ${o.content.slice(0, 300)}`;
        ctx.bus.emit({ ...ids, type: 'limits.hit', payload: { limit: 'repeatedFailedCalls', value: MAX_SAME_FAILED_CALLS, activationId: act.id, tool: c.name, reason: run.stuck } });
        try {
          ctx.messaging.send({ senderId: 'system', recipientId: 'ceo', type: 'system', priority: 'high', idempotencyKey: `stuck:${act.id}:${act.attempts}`,
            body: `${run.stuck}\nThe turn was ended. Check the task's instructions or tools, then remind ${emp.name} or reassign the work.` });
        } catch { /* the notice and limits.hit event still say it */ }
        this.abortRun(run, 'stuck');
      },
      authorizeExternal: async (c, server) => {
        if (!this.toolHost.authorizeExternal) return { ok: false, content: 'Tools from external MCP servers are not enabled.' };
        if (late()) return { ok: false, content: 'This turn was stopped; the tool did not run.' };
        try {
          const o = await this.toolHost.authorizeExternal(emp, session, c, server, signal);
          if (o.ok) run.toolsRan++; // Claude Code runs it after this
          return o;
        } catch (e) {
          return { ok: false, content: `Could not check ${c.name}: ${errMsg(e)}` };
        }
      },
      notice: (message) => { if (!late()) notice(message); },
    };

    const prior = loadHistory(ctx, session.id);
    const input = composeTurnInput(ctx, act);
    let result: TurnResult;
    try {
      result = await adapter.runTurn({
        sessionId: session.id, employeeId: emp.id, providerSessionId,
        model: emp.model || settings.defaultModel, system: buildSystemPrompt(ctx, emp, act),
        history: prior, input,
        tools: summary ? [] : this.toolHost.toolsFor(emp, session), cwd,
        maxSteps: settings.maxStepsPerTurn, ...(summary ? { responseSchema: MEETING_SUMMARY_JSON_SCHEMA } : {}),
        ...(mcpServers ? { mcpServers } : {}),
        // a paid turn gets the allowance held for it; a free one the old per-turn hint (local models ignore it)
        ...(run.paid ? (run.capUsd !== undefined ? { budgetUsd: run.capUsd } : {}) : turnBudget(ctx, emp, act)),
      }, sink, signal);
    } catch (e) {
      // the adapter's partial history is lost with the throw: never save less than what the session already had
      result = {
        status: 'error', finalText: '', history: [...prior, { role: 'user', content: input }], usage: { kind: 'unavailable' },
        error: { kind: 'fatal', message: errMsg(e) },
      };
    } finally {
      run.stopTimers();
      if (!late()) flushText();
    }
    if (late()) return; // released after an abort: this late result is ignored
    // P0 item 4: a shutdown after this turn caused an effect is left to boot recovery, exactly like a crash (the
    // activation stays running; nothing is saved or put back here, so the request is continued, never re-delivered)
    if (run.endReason === 'shutdown' && attemptHasEffects(ctx, act.id, act.attempts, (n) => (toolRisk(n) ?? 'exec') === 'safe')) return;

    run.finalText = result.finalText;
    const u = result.usage;
    // a paid turn that did not report its cost counts its whole allowance (conservative; see spend.ts)
    const unknownCost = run.paid && u.costUsd == null && run.capUsd !== undefined;
    ctx.db.raw.prepare('INSERT INTO usage (id, employee_id, session_id, kind, input_tokens, output_tokens, cost_usd, ts, activation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), emp.id, session.id, unknownCost ? 'estimated' : u.kind, u.inputTokens ?? null, u.outputTokens ?? null,
        unknownCost ? run.capUsd! : (u.costUsd ?? null), now(), act.id);
    const outcome = this.outcomeOf(run, result, settings);
    // A failed attempt that ran no tool is retried from the same history and input. Once a tool ran, the partial
    // history is kept, so the retry continues after the calls that already ran instead of running them again.
    if (result.status !== 'error' || run.toolsRan > 0) {
      let kept = trimDanglingToolCalls(result.history);
      // its inbox messages go back to the inbox and are shown again later: the kept history must not show them too
      if (outcome === 'end') kept = withoutReturnedInbox(kept, prior.length, input, !!run.messagesCancelled);
      saveHistory(ctx, session.id, kept);
      if (result.providerSessionId) {
        ctx.db.raw.prepare('UPDATE sessions SET provider_session_id = ? WHERE id = ?').run(result.providerSessionId, session.id);
        // later turns resume from the folder this provider session started in
        if (CWD_BOUND_PROVIDERS.has(adapter.id)) ctx.db.raw.prepare('UPDATE sessions SET cwd = COALESCE(cwd, ?) WHERE id = ?').run(cwd, session.id);
      }
    }
    if (outcome === 'retry' && run.toolsRan > 0) {
      ctx.db.raw.prepare('UPDATE activations SET input = ? WHERE id = ?').run(continuationInput(result.error?.message ?? 'provider error'), act.id);
    }
    ctx.bus.emit({
      ...ids, type: 'turn.ended',
      payload: {
        activationId: act.id, status: result.status, finalText: result.finalText, usage: u,
        ...(result.error ? { error: result.error } : {}), ...(run.endReason ? { endReason: run.endReason } : {}),
      },
    });
    this.settleActivation(run, result, settings);
  }

  /** done: the turn finished; retry: it is queued again; end: failed, cancelled or interrupted (its messages go back). */
  private outcomeOf(run: Running, result: TurnResult, settings: Settings): 'done' | 'retry' | 'end' {
    if (run.endReason) return 'end';
    if (result.status === 'ok' || result.status === 'max_steps') return 'done';
    const kind = result.error?.kind;
    return (kind === 'transient' || kind === 'rate_limited') && run.activation.attempts < settings.activationMaxAttempts ? 'retry' : 'end';
  }

  private settleActivation(run: Running, result: TurnResult, settings: Settings): void {
    const { db } = this.ctx;
    const act = run.activation;
    switch (run.endReason) {
      case 'stop':
        return; // halt() already cancelled the activation and stopped the session
      case 'disconnected':
      case 'shutdown':
        db.raw.prepare("UPDATE activations SET status = 'interrupted', ended_at = ?, error = ? WHERE id = ?")
          .run(now(), run.endReason === 'shutdown' ? 'server shut down during the turn' : 'session heartbeat lost', act.id);
        requeueForActivation(this.ctx, act.id);
        setSessionState(this.ctx, run.sessionId, { status: 'disconnected', activity: 'offline' });
        return;
      case 'timeout':
        return this.fail(run, `Turn timed out after ${settings.turnTimeoutMs} ms.`);
      case 'stuck':
        return this.fail(run, run.stuck!);
    }
    if (result.status === 'ok' || result.status === 'max_steps') {
      db.raw.prepare("UPDATE activations SET status = 'done', ended_at = ?, error = NULL WHERE id = ?").run(now(), act.id);
      setSessionState(this.ctx, run.sessionId, { status: 'idle', activity: 'idle' });
      return;
    }
    const err = result.error ?? { kind: 'fatal' as const, message: 'The turn was aborted.' };
    const retryable = err.kind === 'transient' || err.kind === 'rate_limited';
    if (retryable && act.attempts < settings.activationMaxAttempts) {
      const backoff = this.opts.backoffMs ?? [2000, 8000];
      const wait = backoff[Math.min(act.attempts, backoff.length) - 1] ?? 0;
      db.raw.prepare("UPDATE activations SET status = 'queued', not_before = ?, error = ? WHERE id = ?")
        .run(new Date(Date.parse(this.clock()) + wait).toISOString(), err.message, act.id);
      setSessionState(this.ctx, run.sessionId, { status: 'idle', activity: err.kind === 'transient' ? 'provider_unreachable' : 'rate_limited' });
      return;
    }
    this.fail(run, err.message);
  }

  /** Something outside the adapter threw: never leave the activation or session `running`. */
  private onTurnCrash(run: Running, e: unknown): void {
    if (this.closed || run.detached) return; // the database may already be closed during shutdown; a released turn is ignored
    const message = `Internal error during the turn: ${errMsg(e)}`;
    try {
      this.ctx.db.raw.prepare("UPDATE activations SET status = 'failed', ended_at = ?, error = ? WHERE id = ? AND status = 'running'")
        .run(now(), message, run.activation.id);
      requeueForActivation(this.ctx, run.activation.id);
      const s = getSession(this.ctx, run.sessionId);
      if (s?.status === 'running') setSessionState(this.ctx, s.id, { status: 'failed', activity: 'failed', message });
    } catch {
      // best effort; the watchdog and boot reconciliation are the backstop
    }
    try {
      this.ctx.bus.emit({ // the bus redacts the payload
        type: 'system.notice', employeeId: run.activation.employeeId, sessionId: run.sessionId,
        payload: { level: 'error', activationId: run.activation.id, message },
      });
    } catch {
      // nothing else to report to
    }
  }

  private fail(run: Running, message: string): void {
    this.ctx.db.raw.prepare("UPDATE activations SET status = 'failed', ended_at = ?, error = ? WHERE id = ?")
      .run(now(), message, run.activation.id);
    requeueForActivation(this.ctx, run.activation.id);
    setSessionState(this.ctx, run.sessionId, { status: 'failed', activity: 'failed', message });
  }

  // ---- helpers ----------------------------------------------------------------------------

  /**
   * Cancels queued work, aborts the running turn and marks the session stopped. The messages those turns took are
   * cancelled (Stop, Stop all: the stopped job must not come back) or put back in the inbox (Restart).
   */
  private halt(employeeId: string, reason: string, messages: 'cancel' | 'requeue'): { wait: Promise<void> } {
    const { db } = this.ctx;
    const release = (activationId: string) => (messages === 'cancel' ? cancelForActivation : requeueForActivation)(this.ctx, activationId);
    // a queued activation waiting out a retry backoff may already hold delivered messages
    const queued = db.raw.prepare("SELECT id FROM activations WHERE employee_id = ? AND status = 'queued'").all(employeeId) as { id: string }[];
    db.raw.prepare("UPDATE activations SET status = 'cancelled', ended_at = ?, error = ? WHERE employee_id = ? AND status = 'queued'")
      .run(now(), reason, employeeId);
    for (const { id } of queued) release(id);
    for (const { id } of queued) this.notifySettled(id, '');
    const run = this.running.get(employeeId);
    if (run) {
      run.endReason = 'stop';
      run.messagesCancelled = messages === 'cancel';
      db.raw.prepare("UPDATE activations SET status = 'cancelled', ended_at = ?, error = ? WHERE id = ? AND status = 'running'")
        .run(now(), reason, run.activation.id);
      release(run.activation.id);
      this.abortRun(run);
    }
    const s = currentSession(this.ctx, employeeId);
    if (s && s.status !== 'stopped') setSessionState(this.ctx, s.id, { status: 'stopped', activity: 'idle' });
    // the slot is free once the turn settles, or at the latest when the grace period releases it
    return { wait: run ? settle(run.released, (this.opts.abortGraceMs ?? ABORT_GRACE_MS) + STOP_WAIT_MS) : Promise.resolve() };
  }

  private notifySettled(activationId: string, finalText: string): void {
    if (this.closed || !this.settledListeners.length) return;
    let act: Activation;
    try { act = this.activation(activationId); } catch { return; }
    for (const fn of this.settledListeners) {
      try { fn(act, finalText); } catch (e) {
        try {
          this.ctx.bus.emit({ type: 'system.notice', employeeId: act.employeeId, payload: { level: 'error', activationId, message: `After the turn: ${errMsg(e)}` } });
        } catch { /* nothing else to report to */ }
      }
    }
  }

  private setEmployeeStatus(employeeId: string, status: 'active' | 'paused'): Employee {
    const emp = this.employee(employeeId);
    if (emp.status === 'archived') throw new Error('employee is archived');
    if (emp.status === status) return emp;
    const next = updateEmployee(this.ctx.db, emp.id, { status });
    this.ctx.bus.emit({ type: 'employee.updated', employeeId: emp.id, payload: { changed: ['status'] } });
    audit(this.ctx.db, 'ceo', status === 'paused' ? 'employee.pause' : 'employee.resume', emp.id);
    return next;
  }

  /** The employee's assigned, enabled MCP servers that pass the launch rules now; each refused one is reported. */
  private mcpForTurn(emp: Employee, notice: (m: string) => void): ExternalMcpServer[] {
    const out: ExternalMcpServer[] = [];
    for (const m of employeeMcp(this.ctx.db, emp.id).filter((x) => x.enabled)) {
      const r = launchConfig(m);
      if (r.ok) out.push(r.server);
      else notice(`MCP server ${m.name} was not given to ${emp.name}: ${r.reason}.`);
    }
    return out;
  }

  private providerFor(emp: Employee): string {
    return emp.provider || getSettings(this.ctx.db).defaultProvider;
  }

  private employee(id: string): Employee {
    const e = getEmployee(this.ctx.db, id);
    if (!e) throw new Error(`employee not found: ${id}`);
    return e;
  }

  private activation(id: string): Activation {
    return toActivation(this.ctx.db.raw.prepare('SELECT * FROM activations WHERE id = ?').get(id) as Record<string, unknown>);
  }
}

const INBOX_DIGEST = '\n\n--- Inbox: ';

/**
 * The turn's input in a kept history, without the inbox digest when its messages were put back in the inbox (the
 * next turn shows them again, so the model would otherwise read them twice, R8) or cancelled by the CEO's Stop (the
 * stopped job must not ride along into later turns).
 */
function withoutReturnedInbox(history: ChatMessage[], index: number, input: string, cancelled: boolean): ChatMessage[] {
  const m = history[index];
  if (m?.role !== 'user' || m.content !== input || !input.includes(INBOX_DIGEST)) return history;
  const note = cancelled
    ? 'This turn was stopped by the CEO. Its inbox messages were cancelled; do not continue that work unless asked again.'
    : 'This turn was stopped before it finished. Its inbox messages were put back and are shown again in a later turn.';
  const content = `${input.slice(0, input.indexOf(INBOX_DIGEST))}\n\n(${note})`;
  return history.map((x, i) => (i === index ? { ...x, content } : x));
}

/**
 * The spend cap of one attempt of a turn (a retry gets it again): the employee's budget and, for a task turn, the task's;
 * the smaller when both are set. Only adapters that bill (Claude: `maxBudgetUsd`) apply it; local models cost nothing.
 * Totals are not tracked against it.
 */
function turnBudget(ctx: AppContext, emp: Employee, act: Activation): { budgetUsd?: number } {
  const task = act.refType === 'task' && act.refId ? getTask(ctx.db, act.refId) : undefined;
  const caps = [emp.budgetUsd, task?.budgetUsd].filter((x): x is number => typeof x === 'number');
  return caps.length ? { budgetUsd: Math.min(...caps) } : {};
}
