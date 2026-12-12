import { getSettings } from '../settings';
import { newId, type Employee, type SimployeesEvent, type Priority, type TaskStatus } from '@simployees/shared';
import type { AppContext } from '../context';
import { audit } from '../events/audit';
import { ApiError, invalid, LimitError, notFound } from '../api/errors';
import { getEmployee } from '../org/repo';
import { senderLabel } from '../messaging/delivery';
import { quoteUntrusted } from '../security/untrusted';
import {
  addEvidence, addHistory, dependencyCommits, dependentsOf, depsOf, getProject, getTask, insertTask, listEvidence, listHistory,
  listTasks, now, openCount, patchTask, ranNoTests, unfinishedDeps, type Evidence, type EvidenceKind, type Task,
} from './repo';
import { AGENT_MAY_SET, ALLOWED, canMove, OPEN_STATUSES } from './transitions';
import { runningWorkflowRun } from '../workflows/repo';

/** 'ceo' acts through REST, 'system' acts for the server, anything else is an employee id. */
export type Actor = string;
const forbidden = (msg: string) => new ApiError(403, 'forbidden', msg);
const conflict = (msg: string) => new ApiError(409, 'conflict', msg);
const isEmp = (a: Actor) => a.startsWith('emp_');
const EVIDENCE_DATA_MAX = 16 * 1024;
const NEEDS_NOTE: TaskStatus[] = ['waiting', 'blocked'];
const REVIEW_STATES: TaskStatus[] = ['in_review', 'awaiting_approval'];

export interface NewTask {
  title: string; description?: string; acceptanceCriteria?: string[]; projectId?: string; parentId?: string;
  assigneeId?: string; reviewerId?: string; priority?: Priority; requiresApproval?: boolean; dueAt?: string;
  budgetUsd?: number; dependsOn?: string[];
  /** The workflow run this task belongs to; an employee's own tasks inherit the run of their running activation. */
  workflowRunId?: string;
  /** Evidence kinds the assignee must attach before the task can be reported complete. */
  requiredEvidence?: EvidenceKind[];
}
export type TaskPatch = Partial<Pick<Task, 'title' | 'description' | 'acceptanceCriteria' | 'priority' | 'reviewerId' | 'requiresApproval' | 'dueAt' | 'budgetUsd'>>;
export interface EvidenceInput { kind: EvidenceKind; summary: string; data?: unknown }
export interface TaskDetail { task: Task; evidence: Evidence[]; history: ReturnType<typeof listHistory>; dependsOn: string[]; verification: Verification }

/**
 * P1: whether a task's work is established by the server's own records. `verified` only for a task of a connected code
 * project whose required evidence is met by a commit the server made for it and the latest passing test run of that
 * commit, with no later edit and no refused merge. A claim, a missing requirement list or a failed merge is never proof.
 */
export interface Verification {
  status: 'unverified' | 'failed' | 'verified'; requiredEvidence: EvidenceKind[]; reasons: string[];
  commitSha: string | null; testRunId: string | null;
}

const clip = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n)}...` : s);

/** CEO reminders about one task without any progress on it, before the next one escalates instead. */
export const MAX_NUDGES_WITHOUT_PROGRESS = 3;
const ASSIGNEE_TAIL = 'When you are done, call report_completion with a summary and evidence (files changed, test results, artifacts). Saying you are finished in a message does not complete the task; someone independent approves it.';
const NOT_CODE = 'This task is not in a connected code project';

/** Assignments after which agents may no longer delegate a task (the CEO still may assign it). */
export const MAX_TASK_HANDOFFS = 8;

export class TaskService {
  /** Events and activations wait here until the outermost transaction commits, so a rollback leaves no ghosts. */
  private depth = 0;
  private deferred: (() => void)[] = [];
  private onFail: (() => void)[] = [];

  constructor(private ctx: AppContext) {}

  private get db() { return this.ctx.db; }

  private atomic<T>(fn: () => T): T {
    const outer = this.depth === 0;
    const mark = this.deferred.length;
    this.depth++;
    let out: T;
    try {
      out = this.db.tx(fn);
    } catch (e) {
      this.depth--;
      this.deferred.length = mark;
      if (outer) { const run = this.onFail; this.onFail = []; for (const f of run) f(); }
      throw e;
    }
    this.depth--;
    // after the depth is back to 0: a deferred call that reaches the task service again (an activation whose turn
    // starts at once and reports completion) is an outer call with its own events, not lost in this finished one
    if (outer) { const run = this.deferred; this.deferred = []; this.onFail = []; for (const f of run) f(); }
    return out;
  }

  private emit(e: Omit<SimployeesEvent, 'id' | 'seq' | 'ts'>): void {
    this.deferred.push(() => this.ctx.bus.emit(e));
  }

  /** Several task changes as one unit: events and activations happen only if all of them commit. */
  batch<T>(fn: () => T): T {
    return this.atomic(fn);
  }

  get(id: string): Task {
    const t = getTask(this.db, id);
    if (!t) throw notFound('task');
    return t;
  }

  detail(id: string): TaskDetail {
    return { task: this.get(id), evidence: listEvidence(this.db, id), history: listHistory(this.db, id), dependsOn: depsOf(this.db, id), verification: this.verification(id) };
  }

  list(f: { projectId?: string; assigneeId?: string; status?: string } = {}): Task[] { return listTasks(this.db, f); }

  create(input: NewTask, actor: Actor): Task {
    return this.atomic(() => {
      if (input.projectId) this.ctx.projects.assertActive(input.projectId);
      if (input.parentId) this.get(input.parentId);
      if (input.reviewerId) this.requireEmployee(input.reviewerId);
      if (input.reviewerId && input.reviewerId === input.assigneeId) throw forbidden('The reviewer cannot be the assignee.');
      for (const d of input.dependsOn ?? []) this.get(d);
      const runId = input.workflowRunId ?? (isEmp(actor) ? runningWorkflowRun(this.db, actor) : null);
      if (isEmp(actor) && input.assigneeId) this.assertMayDelegate(actor, input.assigneeId, runId);
      const ts = now();
      const t: Task = {
        id: newId('tsk'), projectId: input.projectId ?? null, parentId: input.parentId ?? null, title: input.title,
        description: input.description ?? '', acceptanceCriteria: input.acceptanceCriteria ?? [], status: 'backlog',
        priority: input.priority ?? 'normal', assigneeId: null, reviewerId: input.reviewerId ?? null, createdBy: actor,
        requiresApproval: input.requiresApproval ?? true, dueAt: input.dueAt ?? null, budgetUsd: input.budgetUsd ?? null,
        assignSeq: 0, blockedByDeps: false, createdAt: ts, updatedAt: ts,
      };
      insertTask(this.db, t);
      if (runId || input.requiredEvidence?.length) {
        this.db.raw.prepare('UPDATE tasks SET workflow_run_id = ?, required_evidence = ? WHERE id = ?')
          .run(runId ?? null, JSON.stringify(input.requiredEvidence ?? []), t.id);
      }
      for (const d of new Set(input.dependsOn ?? [])) this.db.raw.prepare('INSERT INTO task_deps (task_id, depends_on_id) VALUES (?,?)').run(t.id, d);
      addHistory(this.db, t.id, actor, null, 'backlog', 'created');
      this.emit({ type: 'task.created', payload: { taskId: t.id, title: t.title, status: t.status, createdBy: actor } });
      this.ceoAudit(actor, 'task.create', t.id, { title: t.title });
      if (input.assigneeId) this.assign(t.id, input.assigneeId, actor);
      return this.get(t.id);
    });
  }

  update(id: string, patch: TaskPatch, actor: Actor): Task {
    return this.atomic(() => {
      const t = this.get(id);
      if (actor !== 'ceo' && actor !== 'system' && actor !== t.createdBy && actor !== t.assigneeId) throw forbidden('You cannot edit this task.');
      if (actor !== 'ceo' && ('reviewerId' in patch || 'requiresApproval' in patch)) throw forbidden('Only the CEO can change the reviewer or the approval requirement.');
      if (patch.reviewerId) {
        this.requireEmployee(patch.reviewerId);
        if (patch.reviewerId === t.assigneeId) throw forbidden('The reviewer cannot be the assignee.');
      }
      patchTask(this.db, id, patch);
      this.ceoAudit(actor, 'task.update', id, { fields: Object.keys(patch) });
      this.emitUpdated(this.get(id), 'edited');
      return this.get(id);
    });
  }

  /** Puts the task on an employee: status assigned (blocked if dependencies are unfinished) and one activation. */
  assign(id: string, employeeId: string, actor: Actor, note = ''): Task {
    return this.atomic(() => {
      const t = this.get(id);
      const emp = this.requireEmployee(employeeId);
      if (isEmp(actor)) this.assertMayDelegate(actor, employeeId, this.runOf(id));
      if (!['backlog', 'assigned', 'blocked'].includes(t.status)) throw conflict(`Task is ${t.status} and cannot be assigned.`);
      if (t.projectId) this.ctx.projects.assertActive(t.projectId);
      if (t.reviewerId === employeeId) throw forbidden('The reviewer of a task cannot also be its assignee.');
      this.assertCapacity(emp, t);
      const seq = t.assignSeq + 1;
      patchTask(this.db, id, { assigneeId: employeeId, assignSeq: seq });
      this.ceoAudit(actor, 'task.assign', id, { employeeId });
      const waitingOn = unfinishedDeps(this.db, id);
      if (waitingOn.length) {
        this.setStatus(t, 'blocked', actor, this.depNote(waitingOn), true);
      } else {
        this.setStatus(t, 'assigned', actor, note || `assigned to ${emp.name}`);
        this.activateAssignee(this.get(id), seq);
      }
      return this.get(id);
    });
  }

  /** Moves a status. Agents may only start/wait/block their own task; CEO and reviewer rules are in the service. */
  transition(id: string, to: TaskStatus, actor: Actor, note = ''): Task {
    return this.atomic(() => {
      const t = this.move(id, to, actor, note);
      this.ceoAudit(actor, 'task.transition', id, { from: t.status, to });
      return this.get(id);
    });
  }

  private move(id: string, to: TaskStatus, actor: Actor, note: string): Task {
    const t = this.get(id);
    this.guardTransition(t, to, actor);
    if (isEmp(actor) && NEEDS_NOTE.includes(to) && !note.trim()) throw invalid(`Say why the task is ${to} (a note is required).`);
    if (to === 'in_progress' && ['backlog', 'assigned', 'blocked'].includes(t.status)) {
      const waitingOn = unfinishedDeps(this.db, id);
      if (waitingOn.length) {
        if (t.status === 'blocked') throw conflict(`Task has unfinished dependencies: ${waitingOn.map((d) => d.title).join(', ')}.`);
        this.setStatus(t, 'blocked', actor, this.depNote(waitingOn), true);
        return t;
      }
    }
    if (t.status === 'awaiting_approval' && to === 'in_review') {
      // back to review is only for a task with a reviewer, who is then asked to review it
      if (!t.reviewerId) throw conflict('This task has no reviewer; set one before sending it back to review.');
      this.setStatus(t, to, actor, note);
      this.activateReviewer(this.get(id));
      return t;
    }
    this.setStatus(t, to, actor, note);
    if (to === 'cancelled') this.releaseDependents(id);
    if (to === 'failed') this.noteFailedDependency(t);
    return t;
  }

  /** An agent takes an unassigned task for itself and starts it. */
  claim(id: string, employee: string): Task {
    return this.atomic(() => {
      const t = this.get(id);
      const emp = this.requireEmployee(employee);
      if (t.assigneeId) throw conflict('Task is already assigned.');
      if (!['backlog', 'assigned'].includes(t.status)) throw conflict(`Task is ${t.status} and cannot be claimed.`);
      if (t.reviewerId === employee) throw forbidden('The reviewer of a task cannot also work on it.');
      this.assertCapacity(emp, t);
      patchTask(this.db, id, { assigneeId: employee, assignSeq: t.assignSeq + 1 });
      const waitingOn = unfinishedDeps(this.db, id);
      if (waitingOn.length) this.setStatus(t, 'blocked', employee, this.depNote(waitingOn), true);
      else this.setStatus(t, 'in_progress', employee, 'claimed');
      return this.get(id);
    });
  }

  delegate(id: string, toEmployeeId: string, byEmployee: string, note = ''): Task {
    // P0-C: agents passing one task around without end (a 7B model can) stop here; the CEO can still assign it
    const cur = this.get(id);
    if (cur.assignSeq >= MAX_TASK_HANDOFFS) {
      const reason = `Task "${cur.title}" has been passed on ${cur.assignSeq} times. Do the work, or ask the CEO to decide who does it.`;
      this.ctx.bus.emit({ type: 'limits.hit', employeeId: byEmployee, payload: { limit: 'taskHandoffs', value: MAX_TASK_HANDOFFS, taskId: id, reason } });
      throw conflict(reason);
    }
    return this.atomic(() => {
      this.assertMayDelegate(byEmployee, toEmployeeId, this.runOf(id));
      const t = this.get(id);
      // the assignee hands work on; an unassigned task may be handed on by its creator; nobody takes work from a working assignee
      const owner = t.assigneeId ?? t.createdBy;
      if (byEmployee !== owner) throw forbidden('Only the assignee can delegate a task that is assigned.');
      if (['completed', 'cancelled', 'failed', 'in_review', 'awaiting_approval'].includes(t.status)) throw conflict(`Task is ${t.status} and cannot be delegated.`);
      if (t.status === 'in_progress' || t.status === 'waiting') this.setStatus(t, 'assigned', byEmployee, 'delegating');
      return this.assign(id, toEmployeeId, byEmployee, note || `delegated by ${byEmployee}`);
    });
  }

  reportCompletion(id: string, employee: string, r: { summary: string; evidence: EvidenceInput[] }): Task {
    return this.atomic(() => {
      const t = this.get(id);
      if (t.assigneeId !== employee) throw forbidden('Only the assignee can report completion of this task.');
      if (!['in_progress', 'waiting', 'assigned'].includes(t.status)) throw conflict(`Task is ${t.status}; it cannot be reported complete.`);
      this.assertRequiredEvidence(id, r.evidence);
      this.storeEvidence(id, employee, r.summary, r.evidence);
      // never `completed`: someone independent decides
      const to: TaskStatus = t.reviewerId ? 'in_review' : 'awaiting_approval';
      if (t.status !== 'in_progress') this.setStatus(t, 'in_progress', employee, 'started');
      this.setStatus(this.get(id), to, employee, 'completion reported');
      if (to === 'in_review') this.activateReviewer(this.get(id));
      return this.get(id);
    });
  }

  /**
   * The assignee asks for a review. It needs the same summary-or-evidence as a completion report. A reviewer
   * the CEO already set cannot be changed or replaced by the assignee.
   */
  requestReview(id: string, employee: string, r: { reviewerId?: string; summary: string; evidence: EvidenceInput[] }): Task {
    return this.atomic(() => {
      const t = this.get(id);
      if (t.assigneeId !== employee) throw forbidden('Only the assignee can request a review of this task.');
      if (t.status !== 'in_progress') throw conflict(`Task is ${t.status}; it must be in progress to request a review.`);
      if (t.reviewerId && r.reviewerId && r.reviewerId !== t.reviewerId) throw forbidden('This task already has a reviewer; you cannot change it.');
      const rid = t.reviewerId ?? r.reviewerId;
      if (!rid) throw invalid('Name a reviewer to request a review.');
      this.requireEmployee(rid);
      if (rid === employee) throw forbidden('You cannot review your own task.');
      this.assertRequiredEvidence(id, r.evidence);
      this.storeEvidence(id, employee, r.summary, r.evidence);
      if (!t.reviewerId) patchTask(this.db, id, { reviewerId: rid });
      this.setStatus(t, 'in_review', employee, 'review requested');
      this.activateReviewer(this.get(id));
      return this.get(id);
    });
  }

  review(id: string, reviewer: string, verdict: 'approve' | 'changes', note = ''): Task {
    return this.atomic(() => {
      const t = this.get(id);
      if (!t.reviewerId || t.reviewerId !== reviewer) throw forbidden('Only the assigned reviewer can review this task.');
      if (reviewer === t.assigneeId) throw forbidden('You cannot review your own work.');
      if (t.status !== 'in_review') throw conflict(`Task is ${t.status}, not in review.`);
      if (verdict === 'approve') this.assertVerified(id); // P1: a reviewer cannot pass unverified work
      addEvidence(this.db, id, 'review', `${verdict}: ${note.trim() || '(no note)'}`, { verdict }, reviewer);
      if (verdict === 'approve') {
        this.setStatus(t, t.requiresApproval ? 'awaiting_approval' : 'completed', reviewer, note || 'review approved');
        if (!t.requiresApproval) this.releaseDependents(t.id);
      } else {
        this.setStatus(t, 'in_progress', reviewer, note || 'changes requested');
        this.activateAssignee(this.get(id), t.assignSeq, `Your reviewer asked for changes. Their note:\n${quoteUntrusted(note.trim() || '(no note)')}`, `changes:${now()}`);
      }
      return this.get(id);
    });
  }

  /**
   * Gauntlet: after one reviewer approved (the task is awaiting approval), the server hands the same version to the
   * next reviewer. The reviewer can never be the assignee.
   */
  passReview(id: string, nextReviewerId: string, note: string): Task {
    return this.atomic(() => {
      const t = this.get(id);
      if (t.status !== 'awaiting_approval') throw conflict(`Task is ${t.status}; only an approved review can be passed on.`);
      if (nextReviewerId === t.assigneeId) throw forbidden('The reviewer cannot be the assignee.');
      this.requireEmployee(nextReviewerId);
      patchTask(this.db, id, { reviewerId: nextReviewerId });
      this.setStatus(t, 'in_review', 'system', note);
      this.activateReviewer(this.get(id));
      return this.get(id);
    });
  }

  /** Wakes whoever the task is waiting for (a resumed workflow run): the reviewer in review, else the assignee. */
  nudge(id: string, lead: string, key: string): void {
    this.atomic(() => {
      const t = this.get(id);
      // a turn for this task is already pending (e.g. a crash recovery when a run resumes): no second turn
      const who = t.status === 'in_review' ? t.reviewerId : t.assigneeId;
      if (who && this.db.raw.prepare("SELECT 1 FROM activations WHERE employee_id = ? AND ref_type = 'task' AND ref_id = ? AND status IN ('queued', 'running')").get(who, t.id)) return;
      if (t.status === 'in_review') this.activateReviewer(t, `task:${t.id}:${key}`);
      else if (['assigned', 'in_progress', 'waiting'].includes(t.status)) this.activateAssignee(t, t.assignSeq, lead, key);
    });
  }

  /**
   * P1: a CEO reminder. Queues ONE task turn (reason task_nudge, so the turn keeps the task's project and worktree) for
   * the assignee, or the reviewer while the task is in review. Deduplicated by requestId, and while a turn for this
   * task is already pending. Refused, with the reason, when nobody can act or the employee is stopped (Resume first).
   * After MAX_NUDGES_WITHOUT_PROGRESS reminders with no progress on the task it escalates to the CEO instead.
   */
  remind(id: string, o: { note?: string; requestId?: string }): { status: 'queued' | 'already_queued'; employeeId: string; activationId: string } {
    const t = this.get(id);
    const why: Partial<Record<TaskStatus, string>> = {
      backlog: 'it has no assignee yet', blocked: 'it is blocked, waiting for the tasks it depends on',
      awaiting_approval: 'it is waiting for your approval', completed: 'it is completed', cancelled: 'it is cancelled', failed: 'it has failed',
    };
    const reviewing = t.status === 'in_review';
    const who = reviewing ? t.reviewerId : t.assigneeId;
    if (!who) throw conflict(`Nobody to remind: task "${t.title}" has no ${reviewing ? 'reviewer' : 'assignee'}.`);
    if (why[t.status]) throw conflict(`Nobody to remind: task "${t.title}" ${why[t.status]}.`);
    const emp = this.requireEmployee(who);
    if (emp.status !== 'active') throw conflict(`${emp.name} is ${emp.status}. Make them active before reminding them.`);
    const s = this.db.raw.prepare('SELECT status FROM sessions WHERE employee_id = ? AND ended_at IS NULL ORDER BY started_at DESC, rowid DESC LIMIT 1').get(emp.id) as { status: string } | undefined;
    if (s?.status === 'stopped') throw conflict(`${emp.name} is stopped. Resume their session first; a reminder does not undo your Stop.`);
    const key = o.requestId ? `task:${t.id}:nudge:${o.requestId}` : undefined;
    const existing = (key && this.db.raw.prepare('SELECT id FROM activations WHERE dedupe_key = ?').get(key))
      || this.db.raw.prepare("SELECT id FROM activations WHERE employee_id = ? AND ref_type = 'task' AND ref_id = ? AND status IN ('queued', 'running') ORDER BY rowid LIMIT 1").get(emp.id, t.id);
    if (existing) return { status: 'already_queued', employeeId: emp.id, activationId: (existing as { id: string }).id };
    const progressAt = (this.db.raw.prepare(
      `SELECT MAX(at) AS at FROM (
         SELECT MAX(ts) AS at FROM task_history WHERE task_id = ?1 UNION ALL SELECT MAX(created_at) FROM task_evidence WHERE task_id = ?1
         UNION ALL SELECT MAX(created_at) FROM task_commits WHERE task_id = ?1 UNION ALL SELECT MAX(started_at) FROM test_runs WHERE task_id = ?1)`,
    ).get(t.id) as { at: string | null }).at ?? t.createdAt;
    const { n } = this.db.raw.prepare("SELECT COUNT(*) AS n FROM activations WHERE ref_type = 'task' AND ref_id = ? AND reason = 'task_nudge' AND created_at > ?")
      .get(t.id, progressAt) as { n: number };
    if (n >= MAX_NUDGES_WITHOUT_PROGRESS) {
      const reason = `No progress on task "${t.title}" after ${n} reminders to ${emp.name}. Look at their last turns, then reassign, split or cancel the task.`;
      this.ctx.bus.emit({ type: 'limits.hit', employeeId: emp.id, payload: { limit: 'nudgesWithoutProgress', value: MAX_NUDGES_WITHOUT_PROGRESS, taskId: t.id, reason } });
      this.ctx.messaging.send({ senderId: 'system', recipientId: 'ceo', type: 'system', priority: 'high', body: reason, idempotencyKey: `nudge-escalation:${t.id}:${progressAt}` });
      throw conflict(reason);
    }
    const lead = `The CEO reminds you about this task${reviewing ? ', which is waiting for your review' : ''}.${o.note ? `\nThe CEO's note:\n${quoteUntrusted(o.note)}` : ''}`;
    const input = reviewing ? `${lead}\n\n${this.reviewerInput(t)}` : `${lead}\n\n${this.taskText(t)}\n\n${ASSIGNEE_TAIL}`;
    const act = this.ctx.orchestrator.enqueue({
      employeeId: emp.id, reason: 'task_nudge', refType: 'task', refId: t.id, priority: t.priority,
      dedupeKey: key ?? `task:${t.id}:nudge:${newId('act')}`, input,
    });
    if (!act) throw conflict(`The reminder could not be queued for ${emp.name} (the hourly activation limit, or a paused workflow run).`);
    audit(this.db, 'ceo', 'task.nudge', t.id, { employeeId: emp.id, requestId: o.requestId ?? null });
    return { status: 'queued', employeeId: emp.id, activationId: act.id };
  }

  approve(id: string, actor: 'ceo', note = ''): Task {
    return this.atomic(() => {
      const t = this.get(id);
      if (t.status !== 'awaiting_approval' && t.status !== 'in_review') throw conflict(`Task is ${t.status}; only a task awaiting approval can be approved.`);
      this.setStatus(t, 'completed', actor, note || 'approved');
      this.ceoAudit(actor, 'task.approve', id, { note });
      this.releaseDependents(id);
      return this.get(id);
    });
  }

  reject(id: string, actor: 'ceo', note = ''): Task {
    return this.atomic(() => {
      const t = this.get(id);
      if (t.status !== 'awaiting_approval' && t.status !== 'in_review') throw conflict(`Task is ${t.status}; only a task awaiting approval can be rejected.`);
      this.setStatus(t, 'in_progress', actor, note || 'rejected');
      this.ceoAudit(actor, 'task.reject', id, { note });
      this.activateAssignee(this.get(id), t.assignSeq, `The CEO sent this task back. Their note:\n${quoteUntrusted(note.trim() || '(no note)')}`, `reject:${now()}`);
      return this.get(id);
    });
  }

  cancel(id: string, actor: 'ceo', note = ''): Task {
    return this.atomic(() => {
      this.move(id, 'cancelled', actor, note || 'cancelled');
      this.ceoAudit(actor, 'task.cancel', id, { note });
      return this.get(id);
    });
  }

  // ---------- rules

  /** Delegation never escalates: work goes only to direct reports or peers in the caller's department. One rule for REST and tools. */
  assertMayDelegate(callerId: string, assigneeId: string, workflowRunId: string | null = null): void {
    if (assigneeId === callerId) return;
    const caller = this.requireEmployee(callerId);
    const a = getEmployee(this.db, assigneeId);
    const ok = !!a && a.status !== 'archived'
      && (a.managerId === caller.id || (!!caller.departmentId && a.departmentId === caller.departmentId)
        || !!this.ctx.workflows?.allowsDelegation(caller.id, a.id, workflowRunId));
    if (!ok) {
      audit(this.db, caller.id, 'tool.denied', 'delegate', { assigneeId, reason: 'not a direct report or department peer' });
      throw forbidden('You can only delegate to your direct reports or to colleagues in your own department. Ask your manager or the CEO otherwise.');
    }
  }

  private runOf(taskId: string): string | null {
    return (this.db.raw.prepare('SELECT workflow_run_id AS w FROM tasks WHERE id = ?').get(taskId) as { w: string | null } | undefined)?.w ?? null;
  }

  private guardTransition(t: Task, to: TaskStatus, actor: Actor): void {
    if (!ALLOWED[t.status].includes(to)) throw conflict(`Cannot move a task from ${t.status} to ${to}.`);
    // for everyone, the CEO included: work has an owner, and review or approval has something to look at
    if (to === 'in_progress' && !t.assigneeId) throw conflict('Assign the task to someone before it can be in progress.');
    if ((to === 'in_review' || to === 'awaiting_approval') && !REVIEW_STATES.includes(t.status)) {
      if (!t.assigneeId) throw conflict(`Assign the task to someone before it can be ${to}.`);
      if (!listEvidence(this.db, t.id).length) throw conflict(`The task has no evidence yet; it cannot be ${to}. Its assignee reports completion with evidence.`);
    }
    if (actor === 'ceo') return;
    if (actor === 'system') {
      if (to !== 'failed' && to !== 'blocked') throw forbidden('The system may only fail or block a task.');
      return;
    }
    if (to === 'completed') throw forbidden('Only the CEO or the assigned reviewer (via review) can complete a task.');
    if (to === 'cancelled') throw forbidden('Only the CEO can cancel a task.');
    if (to === 'failed') throw forbidden('Only the CEO or the system can mark a task failed.');
    if (t.assigneeId !== actor) throw forbidden('You can only move your own tasks.');
    if (t.status === 'in_review' || t.status === 'awaiting_approval') throw forbidden(`This task is ${t.status}; only its reviewer or the CEO can move it on.`);
    if (!AGENT_MAY_SET.includes(to)) throw forbidden(`You cannot set a task to ${to}; use report_completion or request_review.`);
  }

  private assertCapacity(emp: Employee, t: Task): void {
    if (t.assigneeId === emp.id && OPEN_STATUSES.includes(t.status)) return;
    if (openCount(this.db, emp.id, OPEN_STATUSES) >= emp.maxOpenTasks) {
      // the rollback would erase an event written now; emit it once the failed transaction has ended
      this.onFail.push(() => this.ctx.bus.emit({ type: 'limits.hit', employeeId: emp.id, payload: { limit: 'maxOpenTasks', value: emp.maxOpenTasks, taskId: t.id } }));
      throw new LimitError(`${emp.name} already has ${emp.maxOpenTasks} open tasks (maxOpenTasks).`);
    }
  }

  private requireEmployee(id: string): Employee {
    const e = getEmployee(this.db, id);
    if (!e) throw notFound('employee');
    if (e.status === 'archived') throw invalid(`${e.name} is archived.`);
    return e;
  }

  private depNote = (deps: Task[]) => `Waiting on dependencies: ${deps.map((d) => d.title).join(', ')}`;

  private setStatus(t: Task, to: TaskStatus, actor: Actor, note: string, byDeps = false): void {
    if (!canMove(t.status, to)) throw conflict(`Cannot move a task from ${t.status} to ${to}.`);
    if (to === 'completed') this.assertVerified(t.id); // every route to completed: approve, review, status, workflows
    patchTask(this.db, t.id, { status: to, blockedByDeps: byDeps });
    addHistory(this.db, t.id, actor, t.status, to, note);
    this.emitUpdated({ ...t, status: to }, note, t.status);
  }

  private emitUpdated(t: Task, note: string, from?: TaskStatus): void {
    this.emit({
      type: 'task.updated', employeeId: t.assigneeId ?? undefined,
      payload: { taskId: t.id, title: t.title, status: t.status, from, assigneeId: t.assigneeId, note },
    });
  }

  private ceoAudit(actor: Actor, action: string, target: string, detail: object): void {
    if (actor === 'ceo') audit(this.db, 'ceo', action, target, detail);
  }

  private assertRequiredEvidence(id: string, submitted: EvidenceInput[]): void {
    const row = this.db.raw.prepare('SELECT required_evidence FROM tasks WHERE id = ?').get(id) as { required_evidence: string };
    const have = new Set([...listEvidence(this.db, id).map((e) => e.kind), ...submitted.map((e) => e.kind)]);
    const required = JSON.parse(row.required_evidence) as EvidenceKind[];
    const t = this.get(id);
    const p = t.projectId ? getProject(this.db, t.projectId) : undefined;
    const code = !!p && p.kind === 'code' && !!p.repoPath; // an engineering task: delivery is checked against git (P0-E)
    if (required.includes('test_result')) {
      if (code) this.assertFreshPassingRun(t);
      this.assertTestsSeeTheWork(id);
    }
    // a test result counts only when the server ran the tests for this task in the assignee's own worktree (run_tests
    // records the run), never as a claim
    const ranTests = !!this.db.raw.prepare('SELECT 1 FROM test_runs WHERE task_id = ? AND employee_id = (SELECT assignee_id FROM tasks WHERE id = ?) LIMIT 1').get(id, id);
    // in a code project a file change counts only as a commit the server made for this task (commit_work), never a claim
    const committed = () => !!this.db.raw.prepare('SELECT 1 FROM task_commits WHERE task_id = ? AND employee_id = ? LIMIT 1').get(id, t.assigneeId);
    const missing = required.filter((k) => (k === 'test_result' ? !ranTests : k === 'file_change' && code ? !committed() : !have.has(k)));
    if (missing.includes('file_change') && code) {
      throw invalid('This task needs a file change saved with commit_work before it can be reported complete. Saying files changed is not enough.');
    }
    if (code && required.length && !missing.length) {
      const v = this.verification(id);
      if (v.status !== 'verified') throw invalid(`The work is not verified: ${v.reasons.join(' ')}`);
    }
    if (!missing.length) return;
    const how = missing.includes('test_result') ? ' Run the tests with run_tests: it records the result on this task.' : '';
    throw invalid(`This task needs ${missing.join(' and ')} evidence before it can be reported complete.${how}`);
  }

  /**
   * A test step after committed work (engineering: implement → test) counts only when the tested branch holds EVERY
   * commit the server made on the task's dependencies (commit_work records them; SHAs in agent evidence never count).
   * run_tests asks git (`merge-base --is-ancestor`) before it runs and stores the answer with the run; a run whose
   * branch is unknown does not count.
   */
  /** Code project + required evidence: the task is only done when the server can verify it. */
  private needsVerification(id: string): boolean {
    const v = this.verification(id);
    return v.requiredEvidence.length > 0 && !v.reasons.some((r) => r.startsWith(NOT_CODE));
  }

  private assertVerified(id: string): void {
    if (!this.needsVerification(id)) return;
    const v = this.verification(id);
    if (v.status !== 'verified') throw conflict(`The work is not verified: ${v.reasons.join(' ')}`);
  }

  verification(id: string): Verification {
    const t = this.get(id);
    const required = JSON.parse((this.db.raw.prepare('SELECT required_evidence FROM tasks WHERE id = ?').get(id) as { required_evidence: string }).required_evidence) as EvidenceKind[];
    const reasons: string[] = [];
    let commitSha: string | null = null;
    let testRunId: string | null = null;
    let failed = false;
    const p = t.projectId ? getProject(this.db, t.projectId) : undefined;
    const code = !!p && p.kind === 'code' && !!p.repoPath;
    if (!required.length) reasons.push('No evidence is required for this task, so nothing was checked.');
    if (!code) {
      if (required.length) reasons.push(`${NOT_CODE}: its evidence is the employee's own report and cannot be checked by the server.`);
      return { status: 'unverified', requiredEvidence: required, reasons, commitSha, testRunId };
    }
    if (!t.assigneeId) {
      reasons.push('The task has no assignee.');
      return { status: 'unverified', requiredEvidence: required, reasons, commitSha, testRunId };
    }
    const one = <R>(sql: string, ...a: (string | null)[]) => this.db.raw.prepare(sql).get(...a) as R | undefined;
    const commit = one<{ sha: string; branch: string; created_at: string }>(
      'SELECT sha, branch, created_at FROM task_commits WHERE task_id = ? AND employee_id = ? AND project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      t.id, t.assigneeId, t.projectId);
    const ws = one<{ branch: string }>('SELECT branch FROM workspaces WHERE project_id = ? AND employee_id = ? AND removed_at IS NULL', t.projectId, t.assigneeId);
    const lastEdit = one<{ at: string | null }>(
      `SELECT MAX(o.started_at) AS at FROM tool_ops o JOIN activations a ON a.id = o.activation_id
       WHERE a.ref_type = 'task' AND a.ref_id = ? AND o.employee_id = ? AND o.name IN ('write_file', 'edit_file') AND o.status IN ('done', 'replayed')
         AND COALESCE(o.result, '') NOT LIKE 'No change:%'`,
      t.id, t.assigneeId)?.at ?? null;
    if (commit) {
      commitSha = commit.sha;
      if (!ws || ws.branch !== commit.branch) reasons.push("The last commit is not on the assignee's current worktree branch.");
      if (lastEdit && lastEdit > commit.created_at) reasons.push('Files were edited after the last commit: commit them and run the tests again.');
    } else if (required.includes('file_change')) {
      reasons.push('No commit was made for this task with commit_work.');
    }
    if (required.includes('test_result')) {
      const run = one<{ id: string; exit_code: number | null; head_sha: string | null; holds_commits: string | null; started_at: string; dirty: number | null }>(
        'SELECT id, exit_code, head_sha, holds_commits, started_at, dirty FROM test_runs WHERE task_id = ? AND employee_id = ? AND project_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1',
        t.id, t.assigneeId, t.projectId);
      if (!run) reasons.push('The tests were never run for this task with run_tests.');
      else if (run.exit_code !== 0) {
        failed = true;
        reasons.push(`The latest test run failed (exit ${run.exit_code ?? 'none'}).`);
      } else if (ranNoTests(one<{ output: string }>('SELECT output FROM test_runs WHERE id = ?', run.id)?.output ?? '')) {
        reasons.push('The latest test run ran no tests: it is not test evidence.');
      } else {
        testRunId = run.id;
        if (commit && run.head_sha !== commit.sha) reasons.push('The latest passing test run did not test the last commit: run the tests again.');
        if (lastEdit && run.started_at < lastEdit) reasons.push('Files were edited after the latest passing test run.');
        // P0 freshness: what the run saw beyond the commit, and commands that may have changed files since
        if (run.dirty === 1) reasons.push('The latest passing test run tested uncommitted changes: commit them, then run the tests again.');
        const lastCommand = one<{ at: string | null }>(
          `SELECT MAX(o.started_at) AS at FROM tool_ops o JOIN activations a ON a.id = o.activation_id
           WHERE a.ref_type = 'task' AND a.ref_id = ? AND o.employee_id = ? AND o.name = 'run_command' AND o.status IN ('done', 'failed', 'uncertain')`,
          t.id, t.assigneeId)?.at ?? null;
        if (lastCommand && lastCommand > run.started_at) reasons.push('A command ran after the latest passing test run and may have changed files: run the tests again.');
        const deps = dependencyCommits(this.db, t.id);
        const held = new Set(run.holds_commits ? JSON.parse(run.holds_commits) as string[] : []);
        if (deps.some((d) => !held.has(d.sha))) reasons.push('The tested branch does not hold every commit of the work this task depends on.');
      }
    }
    const merge = one<{ action: string; note: string | null }>(
      `SELECT action, json_extract(detail, '$.note') AS note FROM audit_log
       WHERE action IN ('merge.done', 'merge.refused') AND json_extract(detail, '$.taskId') = ? ORDER BY seq DESC LIMIT 1`, t.id);
    if (merge?.action === 'merge.refused') {
      failed = true;
      reasons.push(`The merge was refused: ${merge.note ?? 'no reason given'}`);
    }
    const status = failed ? 'failed' : reasons.length ? 'unverified' : 'verified';
    return { status, requiredEvidence: required, reasons, commitSha, testRunId };
  }

  /**
   * P0-E, an engineering task: the newest test run of this task by its assignee in this project must have passed, and
   * started after the last commit on the task and after the last file edit the journal recorded for it. An older or
   * failing run says nothing about the work being delivered.
   */
  private assertFreshPassingRun(t: Task): void {
    const runs = this.db.raw.prepare(
      'SELECT started_at, exit_code FROM test_runs WHERE task_id = ? AND employee_id = ? AND project_id = ? ORDER BY started_at DESC, rowid DESC',
    ).all(t.id, t.assigneeId, t.projectId) as { started_at: string; exit_code: number | null }[];
    if (!runs.length) return; // the required-evidence check says to run the tests
    const pass = runs.find((r) => r.exit_code === 0);
    if (!pass) throw invalid('This task needs a passing test run; the test runs of this task failed. Fix the work and run run_tests again.');
    const lastCommit = (this.db.raw.prepare('SELECT MAX(created_at) AS at FROM task_commits WHERE task_id = ? AND employee_id = ?')
      .get(t.id, t.assigneeId) as { at: string | null }).at;
    const lastEdit = (this.db.raw.prepare(
      `SELECT MAX(o.started_at) AS at FROM tool_ops o JOIN activations a ON a.id = o.activation_id
       WHERE a.ref_type = 'task' AND a.ref_id = ? AND o.employee_id = ? AND o.name IN ('write_file', 'edit_file') AND o.status IN ('done', 'replayed')`,
    ).get(t.id, t.assigneeId) as { at: string | null }).at;
    const changed = [lastCommit, lastEdit].filter((x): x is string => !!x).sort().at(-1);
    if (runs[0]!.exit_code !== 0) {
      throw invalid('This task needs a passing test run; the latest test run of this task failed. Fix the work and run run_tests again.');
    }
    if (changed && pass.started_at < changed) {
      throw invalid('The passing test run is older than the last change to this task. Run run_tests again so the tests see the work you deliver.');
    }
  }

  private assertTestsSeeTheWork(id: string): void {
    const commits = dependencyCommits(this.db, id);
    if (!commits.length) return;
    const t = this.get(id);
    const runs = this.db.raw.prepare('SELECT head_sha, holds_commits FROM test_runs WHERE task_id = ? AND employee_id = ?')
      .all(id, t.assigneeId) as { head_sha: string | null; holds_commits: string | null }[];
    if (!runs.length) return; // the required-evidence check says to run the tests
    const ok = runs.some((r) => {
      if (!r.head_sha || r.holds_commits === null) return false;
      const holds = new Set(JSON.parse(r.holds_commits) as string[]);
      return commits.every((c) => holds.has(c.sha));
    });
    if (ok) return;
    const name = (emp: string) => getEmployee(this.db, emp)?.name ?? emp;
    const latest = runs.at(-1)!;
    const held = new Set(latest.holds_commits ? JSON.parse(latest.holds_commits) as string[] : []);
    const missing = latest.head_sha ? commits.filter((c) => !held.has(c.sha)) : commits;
    const list = missing.slice(0, 5).map((c) => `${c.sha.slice(0, 8)} by ${name(c.employeeId)}`).join(', ');
    // a helpful hint only: when all the work is one person's, their worktree holds it
    const authors = [...new Set(commits.map((c) => c.employeeId))];
    const sole = authors.length === 1 ? getEmployee(this.db, authors[0]!) : undefined;
    const hint = sole && sole.id !== t.assigneeId
      ? sole.status === 'archived'
        ? ` ${sole.name}, whose worktree holds the work, is archived: cancel this step.`
        : ` Assign this task to ${sole.name}, whose worktree holds the work.`
      : authors.length > 1 ? ' The work is on more than one branch, so no single worktree holds it: cancel this step or redo the work in one worktree.' : '';
    throw invalid(`The tested branch does not hold every commit of the work it tests (missing: ${list}). `
      + `Run the tests again with run_tests in a worktree that holds them.${hint}`);
  }

  private storeEvidence(id: string, employee: string, summary: string, evidence: EvidenceInput[]): void {
    const s = summary.trim();
    if (!s && !evidence.length) throw invalid('A completion report needs a summary or at least one evidence item.');
    for (const e of evidence) {
      if (e.kind === 'review') throw forbidden('Review evidence is created only by the review itself.');
      if (JSON.stringify(e.data ?? {}).length > EVIDENCE_DATA_MAX) throw invalid(`Evidence data is limited to ${EVIDENCE_DATA_MAX / 1024} KB per item.`);
    }
    if (s) addEvidence(this.db, id, 'note', s, {}, employee);
    for (const e of evidence) addEvidence(this.db, id, e.kind, e.summary, e.data, employee);
  }

  /** A dependency that completed or was cancelled releases the tasks that were blocked only by dependencies. */
  private releaseDependents(id: string): void {
    for (const depId of dependentsOf(this.db, id)) {
      const d = this.get(depId);
      if (d.status !== 'blocked' || !d.blockedByDeps || unfinishedDeps(this.db, depId).length) continue;
      // only an archived assignee loses the task; a paused one keeps it, and its turn waits until they resume
      const assignee = d.assigneeId ? getEmployee(this.db, d.assigneeId) : undefined;
      if (!assignee || assignee.status === 'archived') {
        patchTask(this.db, depId, { assigneeId: null });
        this.setStatus(d, 'backlog', 'system', 'dependencies finished; assignee archived, back to the backlog');
        continue;
      }
      this.setStatus(d, 'assigned', 'system', 'dependencies finished');
      this.activateAssignee(this.get(depId), d.assignSeq);
    }
  }

  /** A failed dependency keeps its dependents blocked and says so. */
  private noteFailedDependency(failed: Task): void {
    for (const depId of dependentsOf(this.db, failed.id)) {
      const d = this.get(depId);
      if (d.status === 'blocked' && d.blockedByDeps) this.setStatus(d, 'blocked', 'system', `Waiting on dependencies: ${failed.title} failed`, true);
    }
  }

  /** The task as Simployees shows it to an agent: its author named by the server, everything people wrote quoted (SEC-2). */
  private taskText(t: Task): string {
    const parts = [`Task ${t.id}, created by ${this.authorLabel(t)}. Title:\n${quoteUntrusted(t.title)}`, t.description && `Description:\n${quoteUntrusted(t.description)}`];
    if (t.acceptanceCriteria.length) parts.push(`Acceptance criteria:\n${quoteUntrusted(t.acceptanceCriteria.map((c) => `- ${c}`).join('\n'))}`);
    // found live: a small model wrote Jest tests in a project tested with node --test; say how this project tests
    const p = t.projectId ? getProject(this.db, t.projectId) : undefined;
    if (p && p.kind === 'code' && p.repoPath) {
      const cmd = p.testCommand?.trim() || getSettings(this.db).defaultTestCommand.join(' ');
      const node = /^node(\.exe)?\s+--test\b/.test(cmd)
        ? ' Write tests with node:test and node:assert/strict (import { test } from "node:test"; import assert from "node:assert/strict"). No other packages are installed, and nothing can be installed.'
        : '';
      parts.push(`Tests in this project run with \`${cmd}\` (run_tests runs it in your worktree).${node}`);
    }
    return parts.filter(Boolean).join('\n\n');
  }

  /**
   * Who created the task, as Simployees states it. A workflow's tasks are created by Simployees for the run the CEO started (their
   * text can embed colleague output, e.g. research findings), so they are never labelled as the CEO's own words.
   */
  private authorLabel(t: Task): string {
    if (t.createdBy === 'ceo') {
      const run = this.db.raw.prepare('SELECT workflow_run_id AS r FROM tasks WHERE id = ?').get(t.id) as { r: string | null } | undefined;
      if (run?.r) return `System (Simployees) for a workflow the CEO started (run ${run.r})`;
    }
    return senderLabel(this.ctx, t.createdBy);
  }

  private activateAssignee(t: Task, seq: number, lead = 'You have been assigned a task.', key?: string): void {
    if (!t.assigneeId) return;
    const emp = getEmployee(this.db, t.assigneeId);
    if (!emp || emp.autonomy === 'manual') return;
    const input = `${lead}\n\n${this.taskText(t)}\n\n${ASSIGNEE_TAIL}`;
    this.deferred.push(() => this.ctx.orchestrator.enqueue({
      employeeId: emp.id, reason: 'task_assigned', refType: 'task', refId: t.id, priority: t.priority,
      dedupeKey: `task:${t.id}:${key ?? `assign:${seq}`}`, input,
    }));
  }

  private reviewerInput(t: Task): string {
    const ev = listEvidence(this.db, t.id).map((e) => `- [${e.kind}] by ${senderLabel(this.ctx, e.createdBy)}:\n${quoteUntrusted(clip(e.summary))}`).join('\n') || '- (none)';
    return `You are the reviewer of a task that is ready for review.\n\n${this.taskText(t)}\n\nEvidence submitted:\n${ev}\n\nCheck the work against the acceptance criteria, then call review_task with taskId "${t.id}", verdict "approve" or "changes", and a note.`;
  }

  private activateReviewer(t: Task, dedupeKey?: string): void {
    const emp = t.reviewerId ? getEmployee(this.db, t.reviewerId) : undefined;
    if (!emp || emp.autonomy === 'manual') return;
    const input = this.reviewerInput(t);
    const key = dedupeKey ?? `task:${t.id}:review:${listHistory(this.db, t.id).length}`;
    this.deferred.push(() => this.ctx.orchestrator.enqueue({
      employeeId: emp.id, reason: 'task_review', refType: 'task', refId: t.id, priority: t.priority, dedupeKey: key, input,
    }));
  }
}
