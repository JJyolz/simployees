import {
  newId, WorkflowDefinitionSchema, type SimployeesEvent, type WorkflowDefinition, type WorkflowMode, type WorkflowRunStatus,
} from '@simployees/shared';
import { ApiError, invalid, LimitError, notFound } from '../api/errors';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import type { EnqueueInput } from '../orchestrator/scheduler';
import type { Activation } from '../orchestrator/sessions';
import { getEmployee } from '../org/repo';
import { getMeeting } from '../meetings/repo';
import { depsOf, getProject, getTask, type Task } from '../tasks/repo';
import { gauntlet } from './modes/gauntlet';
import { debate, meetingHandler } from './modes/meeting';
import { pipeline } from './modes/pipeline';
import { research } from './modes/research';
import { swarm } from './modes/swarm';
import { team } from './modes/team';
import type { ModeHandler, RunCtx } from './modes/types';
import {
  budgetUsed, getRun, getWorkflow, insertRun, insertWorkflow, listRuns, now, patchRun, runFindings, runOfRef, runTaskIds,
  runningWorkflowRun, type RunState, type Workflow, type WorkflowRun,
} from './repo';

const conflict = (msg: string) => new ApiError(409, 'conflict', msg);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Runs that still own their work: a paused run starts nothing new; once a run ends its tasks are ordinary tasks again. */
const LIVE: WorkflowRunStatus[] = ['running', 'paused'];

function handlerFor(def: WorkflowDefinition): ModeHandler {
  const table: Record<WorkflowMode, ModeHandler> = {
    team, pipeline, swarm, meeting: meetingHandler, debate, gauntlet, research, engineering: pipeline,
    custom: def.steps?.length ? pipeline : team,
  };
  return table[def.mode];
}

export interface NewWorkflow { name: string; definition: unknown }

export interface RunSummary {
  id: string; workflowId: string; name: string; mode: WorkflowMode; status: WorkflowRunStatus; note: string | null;
  startedAt: string; endedAt: string | null; progress: { done: number; total: number }; budget: { used: number; limit: number };
  /** Set only on demo-company runs. */
  simulated?: boolean;
}
export interface RunDetail extends RunSummary {
  /** Set when the run was created but could not be started (it is then failed). */
  error?: string;
  definition: WorkflowDefinition; state: RunState;
  tasks: (Pick<Task, 'id' | 'title' | 'status' | 'assigneeId' | 'reviewerId' | 'parentId'> & { dependsOn: string[] })[];
  meeting: { id: string; title: string; status: string; summary: unknown } | null;
  findings: { id: string; title: string; createdBy: string }[];
}

/**
 * Collaboration workflows. A run is a row with JSON state; it moves on only when something it is made of changes (a
 * task, its meeting, a finished turn), never by polling. Everything the run causes carries its id, so the message
 * budget is a count. After a restart a running run is paused and waits for the CEO.
 */
export class WorkflowService {
  private timers = new Map<string, NodeJS.Timeout>();
  private scheduled = new Set<string>();
  private closed = false;

  constructor(private ctx: AppContext) {
    ctx.bus.subscribe((e) => this.onEvent(e));
    ctx.orchestrator.onSettled((a) => this.onSettled(a));
  }

  // ---- the CEO's controls -------------------------------------------------------------------------------

  create(input: NewWorkflow): RunDetail {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 120) throw invalid('name: give the workflow a name of 1 to 120 characters');
    const def = WorkflowDefinitionSchema.parse(input.definition);
    this.checkDefinition(def);
    const ts = now();
    const workflow: Workflow = {
      id: newId('wf'), name, mode: def.mode, definition: def, status: 'active', projectId: def.projectId ?? null,
      messageBudget: def.limits.maxMessages, createdAt: ts,
    };
    const run: WorkflowRun = { id: newId('wfr'), workflowId: workflow.id, status: 'running', state: { elapsedMs: 0, runningSince: ts }, note: null, startedAt: ts, endedAt: null };
    const handler = handlerFor(def);
    // one transaction: if a task cannot be created (capacity, a project), nothing of the run exists
    this.ctx.tasks.batch(() => {
      insertWorkflow(this.ctx.db, workflow);
      insertRun(this.ctx.db, run);
      handler.start(this.runCtx(run, workflow));
    });
    audit(this.ctx.db, 'ceo', 'workflow.start', run.id, { workflowId: workflow.id, mode: def.mode, name });
    this.armTimer(run.id);
    this.emit(run.id, 'running');
    const error = this.launch(run.id);
    if (error) {
      this.finish(run.id, 'failed', `Could not start: ${error}`);
      return { ...this.get(run.id), error };
    }
    this.schedule(run.id);
    return this.get(run.id);
  }

  /**
   * The part of starting that happens after the run is committed (messages, a meeting). It is marked done in the run
   * state, so a run that stopped in between (a crash, a restart) finishes it when it resumes. Returns the error, if any.
   */
  private launch(runId: string): string | null {
    const r = this.ctxFor(this.run(runId));
    if (r.run.state.launched) return null;
    try {
      handlerFor(r.def).launch?.(r);
      r.setState({ launched: true });
      return null;
    } catch (e) {
      return errMsg(e);
    }
  }

  list(): RunSummary[] {
    return listRuns(this.ctx.db).map((r) => this.summary(r));
  }

  get(id: string): RunDetail {
    const run = this.run(id);
    const s = this.summary(run);
    const wf = getWorkflow(this.ctx.db, run.workflowId)!;
    const tasks = runTaskIds(this.ctx.db, id).map((tid) => {
      const t = getTask(this.ctx.db, tid)!;
      return { id: t.id, title: t.title, status: t.status, assigneeId: t.assigneeId, reviewerId: t.reviewerId, parentId: t.parentId, dependsOn: depsOf(this.ctx.db, t.id) };
    });
    const m = run.state.meetingId ? getMeeting(this.ctx.db, run.state.meetingId) : undefined;
    return {
      ...s, definition: wf.definition, state: run.state, tasks,
      meeting: m ? { id: m.id, title: m.title, status: m.status, summary: m.summary } : null,
      findings: runFindings(this.ctx.db, id).map((f) => ({ id: f.id, title: f.title, createdBy: f.createdBy })),
    };
  }

  pause(id: string, note = 'Paused by the CEO.'): RunDetail {
    const run = this.run(id);
    if (run.status !== 'running') throw conflict(`The run is ${run.status}; only a running run can be paused.`);
    this.pauseRun(run, note);
    audit(this.ctx.db, 'ceo', 'workflow.pause', id, {});
    return this.get(id);
  }

  resume(id: string): RunDetail {
    const run = this.run(id);
    if (run.status !== 'paused') throw conflict(`The run is ${run.status}; only a paused run can resume.`);
    patchRun(this.ctx.db, id, { status: 'running', note: null, state: { ...run.state, runningSince: now() } });
    audit(this.ctx.db, 'ceo', 'workflow.resume', id, {});
    const error = this.launch(id);
    if (error) {
      this.finish(id, 'failed', `Could not start: ${error}`);
      return { ...this.get(id), error };
    }
    const r = this.ctxFor(this.run(id));
    // open tasks were left without a turn when the run paused; wake whoever each one waits for
    let n = 0;
    for (const tid of runTaskIds(this.ctx.db, id)) {
      this.ctx.tasks.nudge(tid, `Workflow "${r.workflow.name}" resumed. Continue this task.`, `wf-resume:${id}:${Date.now()}:${n++}`);
    }
    handlerFor(r.def).resume?.(r);
    this.armTimer(id);
    this.emit(id, 'running');
    this.schedule(id);
    return this.get(id);
  }

  /** Stops the run. Its tasks stay as they are; the CEO decides about each. */
  cancel(id: string): RunDetail {
    const run = this.run(id);
    if (run.status !== 'running' && run.status !== 'paused') throw conflict(`The run is already ${run.status}.`);
    this.finish(id, 'cancelled', 'Cancelled by the CEO.');
    audit(this.ctx.db, 'ceo', 'workflow.cancel', id, {});
    return this.get(id);
  }

  /** stop-all: every running run pauses (the orchestrator then halts all turns). */
  pauseAll(reason: string): number {
    const runs = listRuns(this.ctx.db, 'running');
    for (const r of runs) this.pauseRun(r, `Paused by stop-all: ${reason}`);
    return runs.length;
  }

  /** Boot: a run cannot survive a restart unattended, so running runs pause and never resume on their own. */
  reconcileOnBoot(): number {
    const runs = listRuns(this.ctx.db, 'running');
    for (const r of runs) {
      patchRun(this.ctx.db, r.id, { status: 'paused', note: 'The server restarted during the run. Resume it when you are ready.', state: this.stopClock(r.state) });
      this.emit(r.id, 'paused');
    }
    return runs.length;
  }

  close(): void {
    this.closed = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  // ---- hooks used by the other services -----------------------------------------------------------------

  /** Before an activation is queued: which run it belongs to, and whether that run may start work now. */
  admitActivation(a: EnqueueInput): { ok: boolean; runId: string | null } {
    const run = this.liveRun(a.workflowRunId ?? runOfRef(this.ctx.db, a.refType, a.refId));
    if (!run) return { ok: true, runId: null }; // no run, or it ended: ordinary work, not counted
    if (run.status === 'paused') return { ok: false, runId: run.id };
    if (this.spent(run)) return { ok: false, runId: run.id };
    return { ok: true, runId: run.id };
  }

  /**
   * Before `count` messages are stored: the run they count against (the sender's running activation's), refused when
   * they would go over the budget.
   */
  admitMessage(senderId: string, explicit?: string, count = 1): string | null {
    const run = this.liveRun(explicit ?? (senderId.startsWith('emp_') ? runningWorkflowRun(this.ctx.db, senderId) : null));
    if (!run) return null;
    if (run.status !== 'running') return run.id;
    const limit = this.budgetOf(run);
    const used = budgetUsed(this.ctx.db, run.id);
    // a broadcast that does not fit is refused on its own: the run goes on while a single message still fits
    if (count > 1 && used + count > limit && used + 1 <= limit) {
      throw new LimitError(`A broadcast to ${count} would go over the workflow run's message budget (${used} of ${limit} used). Message fewer people.`);
    }
    if (this.spent(run, count)) {
      throw new LimitError(`The workflow run's message budget is spent (${limit} messages and activations).`);
    }
    return run.id;
  }

  /** While a team run runs, its manager may hand that run's tasks to anyone on the run's roster. */
  allowsDelegation(callerId: string, assigneeId: string, runId: string | null): boolean {
    const run = runId ? getRun(this.ctx.db, runId) : undefined;
    if (run?.status !== 'running') return false;
    const def = getWorkflow(this.ctx.db, run.workflowId)?.definition;
    if (!def || handlerFor(def) !== team) return false;
    return def.roles.some((x) => x.key === 'manager' && x.employeeId === callerId) && def.roles.some((x) => x.employeeId === assigneeId);
  }

  private liveRun(runId: string | null): WorkflowRun | undefined {
    const run = runId ? getRun(this.ctx.db, runId) : undefined;
    return run && LIVE.includes(run.status) ? run : undefined;
  }

  // ---- moving runs on -----------------------------------------------------------------------------------

  private onEvent(e: SimployeesEvent): void {
    if (this.closed) return;
    const p = e.payload as { taskId?: string; meetingId?: string };
    let runId: string | null = null;
    if (e.type.startsWith('task.') && p.taskId) runId = runOfRef(this.ctx.db, 'task', p.taskId);
    else if (e.type.startsWith('meeting.') && p.meetingId) runId = runOfRef(this.ctx.db, 'meeting', p.meetingId);
    if (runId) this.schedule(runId);
  }

  private onSettled(act: Activation): void {
    if (this.closed) return;
    const row = this.ctx.db.raw.prepare('SELECT workflow_run_id AS id FROM activations WHERE id = ?').get(act.id) as { id: string | null } | undefined;
    const run = row?.id ? getRun(this.ctx.db, row.id) : undefined;
    if (!run || run.status !== 'running') return;
    const r = this.ctxFor(run);
    // after the turn has fully ended, outside the orchestrator's bookkeeping
    setImmediate(() => this.guard(run.id, () => {
      if (this.closed || getRun(this.ctx.db, run.id)?.status !== 'running') return;
      handlerFor(r.def).onSettled?.(this.ctxFor(this.run(run.id)), act);
    }));
  }

  /** Coalesced, and outside whatever transaction or event loop reported the change. */
  private schedule(runId: string): void {
    if (this.closed || this.scheduled.has(runId)) return;
    this.scheduled.add(runId);
    setImmediate(() => {
      this.scheduled.delete(runId);
      if (!this.closed) this.guard(runId, () => this.evaluate(runId));
    });
  }

  private evaluate(runId: string): void {
    const run = getRun(this.ctx.db, runId);
    if (!run || run.status !== 'running') return;
    const r = this.ctxFor(run);
    const out = handlerFor(r.def).evaluate(r);
    if (out?.status === 'paused') this.pauseRun(this.run(runId), out.note);
    else if (out) this.finish(runId, out.status, out.note);
  }

  private guard(runId: string, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      try {
        this.ctx.bus.emit({ type: 'system.notice', payload: { level: 'error', workflowRunId: runId, message: `Workflow run: ${errMsg(e)}` } });
      } catch { /* nothing else to report to */ }
    }
  }

  private finish(runId: string, status: 'completed' | 'failed' | 'cancelled', note: string): void {
    const run = getRun(this.ctx.db, runId);
    if (!run || (run.status !== 'running' && run.status !== 'paused')) return;
    this.clearTimer(runId);
    patchRun(this.ctx.db, runId, { status, note, endedAt: now(), state: this.stopClock(run.state) });
    if (status !== 'completed') {
      const r = this.ctxFor(this.run(runId));
      try { handlerFor(r.def).stop?.(r, `workflow run ${status}`); } catch { /* the run is over either way */ }
      this.ctx.orchestrator.cancelWorkflowRun(runId, `workflow run ${status}`);
    }
    this.emit(runId, status, note);
  }

  private pauseRun(run: WorkflowRun, note: string): void {
    this.clearTimer(run.id);
    patchRun(this.ctx.db, run.id, { status: 'paused', note, state: this.stopClock(run.state) });
    // the meeting pauses before its turn is cancelled, so the turn is not counted as a failed contribution
    const r = this.ctxFor(this.run(run.id));
    try { handlerFor(r.def).pause?.(r, note); } catch { /* the run is paused either way */ }
    this.ctx.orchestrator.cancelWorkflowRun(run.id, 'workflow run paused');
    this.emit(run.id, 'paused', note);
  }

  /** Budget or time ran out: the run fails, says why, and its outstanding turns are cancelled. */
  private exhaust(runId: string, limit: 'workflowMaxMessages' | 'workflowTimeoutMs', value: number, note: string): void {
    setImmediate(() => this.guard(runId, () => {
      const run = getRun(this.ctx.db, runId);
      if (!run || run.status !== 'running') return;
      this.ctx.bus.emit({ type: 'limits.hit', payload: { limit, value, workflowRunId: runId } });
      this.finish(runId, 'failed', note);
    }));
  }

  /** True (and the run fails) when `n` more would go over the budget. */
  private spent(run: WorkflowRun, n = 1): boolean {
    const limit = this.budgetOf(run);
    if (budgetUsed(this.ctx.db, run.id) + n <= limit) return false;
    this.exhaust(run.id, 'workflowMaxMessages', limit, `The message budget of ${limit} is spent.`);
    return true;
  }

  private budgetOf(run: WorkflowRun): number {
    return getWorkflow(this.ctx.db, run.workflowId)!.messageBudget;
  }

  // ---- the clock ----------------------------------------------------------------------------------------

  private stopClock(s: RunState): RunState {
    const extra = s.runningSince ? Math.max(0, Date.now() - Date.parse(s.runningSince)) : 0;
    return { ...s, elapsedMs: s.elapsedMs + extra, runningSince: null };
  }

  private armTimer(runId: string): void {
    this.clearTimer(runId);
    const run = getRun(this.ctx.db, runId);
    if (!run || run.status !== 'running') return;
    const limit = getWorkflow(this.ctx.db, run.workflowId)!.definition.limits.timeoutMs;
    const used = this.stopClock(run.state).elapsedMs;
    const t = setTimeout(() => this.exhaust(runId, 'workflowTimeoutMs', limit, `The run timed out after ${Math.round(limit / 60_000)} minutes.`), Math.max(0, limit - used));
    t.unref?.();
    this.timers.set(runId, t);
  }

  private clearTimer(runId: string): void {
    clearTimeout(this.timers.get(runId));
    this.timers.delete(runId);
  }

  // ---- helpers ------------------------------------------------------------------------------------------

  /** The schema checked the shape; here: people and project exist and can work. Any active employee may take a role (the CEO starts the run). */
  private checkDefinition(def: WorkflowDefinition): void {
    for (const role of def.roles) {
      const e = getEmployee(this.ctx.db, role.employeeId);
      if (!e) throw invalid(`roles: role "${role.key}" names an employee that does not exist`);
      if (e.status !== 'active') throw invalid(`roles: ${e.name} (role "${role.key}") is ${e.status}; only active employees can take part`);
    }
    if (def.projectId) this.ctx.projects.assertActive(def.projectId);
    if (def.mode === 'engineering') {
      const p = getProject(this.ctx.db, def.projectId!)!;
      if (p.kind !== 'code' || !p.repoPath) throw invalid('projectId: engineering needs a project with a connected git repository');
      for (const role of def.roles) {
        if (!p.members.some((m) => m.employeeId === role.employeeId)) {
          throw invalid(`roles: ${getEmployee(this.ctx.db, role.employeeId)!.name} (role "${role.key}") is not a member of ${p.name}; only members get a worktree`);
        }
      }
    }
  }

  private summary(run: WorkflowRun): RunSummary {
    const wf = getWorkflow(this.ctx.db, run.workflowId)!;
    return {
      id: run.id, workflowId: wf.id, name: wf.name, mode: wf.mode, status: run.status, note: run.note, startedAt: run.startedAt,
      endedAt: run.endedAt, progress: this.progress(run, wf), budget: { used: budgetUsed(this.ctx.db, run.id), limit: wf.messageBudget },
      ...(run.simulated ? { simulated: true } : {}),
    };
  }

  private progress(run: WorkflowRun, wf: Workflow): { done: number; total: number } {
    if (run.state.meetingId) {
      const m = getMeeting(this.ctx.db, run.state.meetingId);
      if (!m) return { done: 0, total: 1 };
      return m.status === 'ended' ? { done: m.maxRounds, total: m.maxRounds } : { done: Math.max(0, m.currentRound - 1), total: m.maxRounds };
    }
    if (run.state.gauntlet) return { done: run.state.gauntlet.approvals.length, total: run.state.gauntlet.reviewers.length };
    const ids = runTaskIds(this.ctx.db, run.id);
    const done = ids.filter((id) => getTask(this.ctx.db, id)?.status === 'completed').length;
    // research: the synthesis is still to come
    const total = ids.length + (wf.mode === 'research' && !run.state.research?.synthesisTaskId ? 1 : 0);
    return { done, total };
  }

  private run(id: string): WorkflowRun {
    const r = getRun(this.ctx.db, id);
    if (!r) throw notFound('workflow run');
    return r;
  }

  private ctxFor(run: WorkflowRun): RunCtx {
    return this.runCtx(run, getWorkflow(this.ctx.db, run.workflowId)!);
  }

  private runCtx(run: WorkflowRun, workflow: Workflow): RunCtx {
    return {
      ctx: this.ctx, run, workflow, def: workflow.definition,
      setState: (patch) => {
        run.state = { ...run.state, ...patch };
        patchRun(this.ctx.db, run.id, { state: run.state });
      },
    };
  }

  private emit(runId: string, status: WorkflowRunStatus, note?: string): void {
    this.ctx.bus.emit({ type: 'workflow.updated', payload: { workflowRunId: runId, status, ...(note ? { note } : {}) } });
  }
}

