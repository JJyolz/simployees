import { randomUUID } from 'node:crypto';
import { ApiError, invalid, notFound } from '../api/errors';
import { morningReport } from '../api/routes/reports';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { listEmployees } from '../org/repo';
import type { RuntimeAdapter } from '../runtime/types';
import { isolation } from '../tools/workspace/sandbox';

/**
 * P1 item 22: bounded overnight execution, off by default.
 *
 * A run has a window (`maxMinutes`) and limits on turns, paid cost and concurrency. It ends with Stop all when the
 * window or a limit is reached, when the CEO stops it, or when nothing is left to do; workflow runs are then paused and
 * the CEO decides in the morning. Approvals are never answered for the CEO: work that needs one waits and is reported.
 * A restart keeps a running run (it ends at its window as if nothing happened). When it ends, the morning report for its
 * window is stored with a reconciliation of the run's own counters against the recorded rows.
 *
 * Gates, all required, else the start is refused with the reasons (fail closed):
 *  - commands run in the OS sandbox and it passes its self-test;
 *  - every active employee uses a local (non-billing) provider;
 *  - the CEO opts in with the exact phrase;
 *  - for an `unattended` run: a supervised rehearsal in this company passed within the last 30 days.
 * A `rehearsal` is the supervised, short form (at most 30 minutes). It is recorded as a passed live check only when at
 * least one turn ran, it ended on its own (window, limit, nothing left; not a CEO stop), the counts reconcile, and no
 * task failed, no call is uncertain, every completed task is verified and no task is left assigned or in progress.
 */
export const OPT_IN = 'I understand Simployees will run my employees without me until the limits are reached';
export interface OvernightLimits { maxMinutes: number; maxTurns: number; maxCostUsd: number; maxConcurrent: number }
const conflict = (m: string) => new ApiError(409, 'conflict', m);
type Row = Record<string, any>;

export class OvernightService {
  /** Tests replace the clock (simulated time); everything here reads it. */
  clock: () => number = () => Date.now();
  private timer: NodeJS.Timeout | undefined;
  private ending = false;

  constructor(private ctx: AppContext) {}

  private iso = () => new Date(this.clock()).toISOString();
  running(): Row | undefined {
    return this.ctx.db.raw.prepare("SELECT * FROM overnight_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1").get() as Row | undefined;
  }
  /** The concurrency the orchestrator may use while a run is on (undefined: no overnight run). */
  concurrencyCap(): number | undefined {
    const r = this.running();
    return r ? (JSON.parse(r.limits) as OvernightLimits).maxConcurrent : undefined;
  }

  /** Whether another turn may start now: never past the run's turn limit or window (checked before each start). */
  mayStart(): boolean {
    const r = this.running();
    if (!r) return true;
    const l = JSON.parse(r.limits) as OvernightLimits;
    if (this.clock() >= Date.parse(r.ends_at)) return false;
    return this.progress(r).turns < l.maxTurns;
  }

  /** Every gate, with the reason it fails. */
  async gates(mode: 'rehearsal' | 'unattended'): Promise<string[]> {
    const { ctx } = this;
    const out: string[] = [];
    if (ctx.commands !== 'box') out.push('Commands are not set to run in the OS sandbox.');
    else {
      const iso = await isolation();
      if (!iso.available) out.push(`OS isolation is not available: ${iso.reason}`);
    }
    for (const e of listEmployees(ctx.db).filter((x) => x.status === 'active')) {
      let a: RuntimeAdapter | undefined;
      try { a = ctx.adapters.get((e.provider || 'ollama') as RuntimeAdapter['id']); } catch { a = undefined; }
      if (a?.capabilities.billing) out.push(`${e.name} uses a paid provider (${a.label}); overnight runs use local models only.`);
      if (e.provider === 'claude-cli') out.push(`${e.name} uses your Claude plan through the Claude Code CLI; unattended runs never use it.`);
    }
    if (mode === 'unattended') {
      const since = new Date(this.clock() - 30 * 86_400_000).toISOString();
      const ok = ctx.db.raw.prepare("SELECT 1 FROM live_checks WHERE kind = 'supervised_rehearsal' AND status = 'passed' AND at >= ? LIMIT 1").get(since);
      if (!ok) out.push('No supervised rehearsal has passed in this company in the last 30 days. Run a rehearsal first, while you watch.');
    }
    return out;
  }

  async start(input: { mode: 'rehearsal' | 'unattended'; confirm: string } & OvernightLimits): Promise<Row> {
    const { ctx } = this;
    if (ctx.mode === 'demo') throw conflict('Overnight runs are not available in the demo company.');
    if (input.confirm !== OPT_IN) throw invalid(`To start, send confirm exactly: "${OPT_IN}".`);
    if (input.mode === 'rehearsal' && input.maxMinutes > 30) throw invalid('A rehearsal lasts at most 30 minutes.');
    if (this.running()) throw conflict('An overnight run is already on.');
    const failed = await this.gates(input.mode);
    if (failed.length) {
      audit(ctx.db, 'ceo', 'overnight.refused', input.mode, { reasons: failed });
      throw conflict(`The overnight run was not started: ${failed.join(' ')}`);
    }
    const id = `ovn_${randomUUID()}`;
    const limits: OvernightLimits = { maxMinutes: input.maxMinutes, maxTurns: input.maxTurns, maxCostUsd: input.maxCostUsd, maxConcurrent: input.maxConcurrent };
    const started = this.iso();
    const ends = new Date(this.clock() + limits.maxMinutes * 60_000).toISOString();
    ctx.db.raw.prepare("INSERT INTO overnight_runs (id, mode, status, started_at, ends_at, limits) VALUES (?, ?, 'running', ?, ?, ?)")
      .run(id, input.mode, started, ends, JSON.stringify(limits));
    audit(ctx.db, 'ceo', 'overnight.start', id, { mode: input.mode, limits, endsAt: ends });
    ctx.bus.emit({ type: 'system.notice', payload: { level: 'info', scope: 'overnight', runId: id, message: `Overnight ${input.mode} started; it ends by ${ends} or at its limits.` } });
    this.arm();
    ctx.orchestrator.kick(); // queued work may run now, within the run's concurrency
    return this.get(id);
  }

  get(id: string): Row {
    const r = this.ctx.db.raw.prepare('SELECT * FROM overnight_runs WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw notFound('overnight run');
    return { ...r, limits: JSON.parse(r.limits), report: r.report ? JSON.parse(r.report) : null, progress: r.status === 'running' ? this.progress(r) : null };
  }
  list(): Row[] {
    return (this.ctx.db.raw.prepare('SELECT id FROM overnight_runs ORDER BY started_at DESC LIMIT 20').all() as Row[]).map((r) => this.get(r.id));
  }

  private progress(r: Row) {
    const { db } = this.ctx;
    const turns = (db.raw.prepare("SELECT COUNT(*) AS n FROM activations WHERE started_at >= ? AND status <> 'queued'").get(r.started_at) as { n: number }).n;
    const costUsd = (db.raw.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS c FROM usage WHERE ts >= ?').get(r.started_at) as { c: number }).c;
    const open = (db.raw.prepare("SELECT COUNT(*) AS n FROM activations WHERE status IN ('queued', 'running')").get() as { n: number }).n;
    return { turns, costUsd, open };
  }

  /** Checks the window and the limits; called on a timer, after turns, and by tests with a simulated clock. */
  async tick(): Promise<void> {
    const r = this.running();
    if (!r || this.ending) return;
    const l = JSON.parse(r.limits) as OvernightLimits;
    const p = this.progress(r);
    const now = this.clock();
    if (now >= Date.parse(r.ends_at)) return this.end(r, 'completed', `The window ended (${l.maxMinutes} minutes).`);
    if (p.turns >= l.maxTurns) return this.end(r, 'stopped', `The turn limit was reached (${p.turns} of ${l.maxTurns}).`);
    if (p.costUsd >= l.maxCostUsd && l.maxCostUsd >= 0 && p.costUsd > 0) return this.end(r, 'stopped', `The cost limit was reached ($${p.costUsd} of $${l.maxCostUsd}).`);
    if (p.open === 0 && now - Date.parse(r.started_at) > 60_000) return this.end(r, 'completed', 'Nothing was left to do.');
  }

  async stop(id: string, reason = 'Stopped by the CEO.'): Promise<Row> {
    const r = this.get(id);
    if (r.status === 'running') await this.end(this.running()!, 'stopped', reason, true);
    return this.get(id);
  }

  private async end(r: Row, status: 'completed' | 'stopped', reason: string, byCeo = false): Promise<void> {
    const { ctx } = this;
    if (this.ending) return;
    this.ending = true;
    try {
      const p = this.progress(r);
      await ctx.orchestrator.stopAll(`Overnight run ended: ${reason}`, 'requeue');
      const ended = this.iso();
      const report = morningReport(ctx, r.started_at, ended);
      const recorded = {
        turns: (ctx.db.raw.prepare("SELECT COUNT(*) AS n FROM activations WHERE started_at >= ? AND started_at <= ? AND status <> 'queued'").get(r.started_at, ended) as { n: number }).n,
        costUsd: report.spend.costUsd,
      };
      const reconciliation = { counted: { turns: p.turns, costUsd: p.costUsd }, recorded, matches: recorded.turns === p.turns && Math.abs(recorded.costUsd - p.costUsd) < 1e-6 };
      const missingChecks = [...report.tasks.completed, ...report.tasks.awaitingApproval].filter((t) => t.verification.requiredEvidence.length && t.verification.status !== 'verified')
        .map((t) => ({ taskId: t.id, title: t.title, reasons: t.verification.reasons }));
      // found in the live rehearsal: "nothing left to do" while a delegated task sat assigned and untouched
      const unfinished = (ctx.db.raw.prepare("SELECT t.id, t.title, t.status, e.name AS employeeName FROM tasks t LEFT JOIN employees e ON e.id = t.assignee_id WHERE t.status IN ('assigned', 'in_progress') AND t.assignee_id IS NOT NULL").all() as Row[])
        .map((t) => ({ taskId: t.id, title: t.title, status: t.status, employeeName: t.employeeName }));
      const full = { ...report, endReason: reason, reconciliation, missingChecks, unfinished };
      ctx.db.raw.prepare('UPDATE overnight_runs SET status = ?, ended_at = ?, end_reason = ?, report = ? WHERE id = ?').run(status, ended, reason, JSON.stringify(full), r.id);
      audit(ctx.db, 'system', 'overnight.end', r.id, { status, reason, reconciliation });
      ctx.bus.emit({ type: 'system.notice', payload: { level: 'info', scope: 'overnight', runId: r.id, message: `Overnight ${r.mode} ended: ${reason}` } });
      if (r.mode === 'rehearsal') {
        // a pass needs real work that ended on its own terms: found in the browser, an empty rehearsal stopped at
        // once had "passed" and unlocked unattended runs
        const why = [
          byCeo ? 'it was stopped by the CEO before it ended on its own' : '',
          recorded.turns === 0 ? 'no turn ran' : '',
          reconciliation.matches ? '' : 'the counts do not reconcile',
          report.tasks.failed.length ? `${report.tasks.failed.length} task(s) failed` : '',
          report.uncertain.length ? `${report.uncertain.length} call(s) may have run before a restart` : '',
          missingChecks.length ? `${missingChecks.length} completed task(s) are not verified` : '',
          unfinished.length ? `${unfinished.length} task(s) were left assigned or in progress` : '',
        ].filter(Boolean).join('; ');
        ctx.db.raw.prepare("INSERT INTO live_checks (id, kind, status, evidence, at) VALUES (?, 'supervised_rehearsal', ?, ?, ?)")
          .run(`chk_${randomUUID()}`, why ? 'failed' : 'passed', JSON.stringify({ runId: r.id, reason, why: why || null, reconciliation, failed: report.tasks.failed.length, uncertain: report.uncertain.length }), ended);
      }
    } finally {
      this.ending = false;
      clearInterval(this.timer); this.timer = undefined;
    }
  }

  private arm(): void {
    clearInterval(this.timer);
    this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 15_000);
    this.timer.unref?.();
  }

  /** Boot: a run that was on keeps going until its window (or ends now, if the window passed while the server was off). */
  recoverOnBoot(): void {
    if (this.running()) { this.arm(); void this.tick().catch(() => {}); }
  }

  close(): void { clearInterval(this.timer); this.timer = undefined; }
}
