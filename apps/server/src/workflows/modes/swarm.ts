import { stepKey } from '@simployees/shared';
import { quoteUntrusted } from '../../security/untrusted';
import { OPEN_STATUSES } from '../../tasks/transitions';
import { header, newTask, tasksOutcome, title, type ModeHandler, type RunCtx } from './types';

/** An idle member is reminded of the open pool at most this many times; each reminder also counts against the budget. */
export const SWARM_MAX_NUDGES = 3;

const members = (r: RunCtx) => [...new Set(r.def.roles.map((x) => x.employeeId))];

function unclaimed(r: RunCtx): { id: string; title: string }[] {
  const ids = Object.values(r.run.state.taskIds ?? {});
  return (r.ctx.db.raw.prepare(
    `SELECT id, title FROM tasks WHERE id IN (SELECT value FROM json_each(?)) AND assignee_id IS NULL AND status = 'backlog' ORDER BY created_at, rowid`,
  ).all(JSON.stringify(ids)) as { id: string; title: string }[]);
}

const poolText = (open: { id: string; title: string }[]) => open.map((t) => `- ${t.id}:\n${quoteUntrusted(t.title)}`).join('\n');

/**
 * Swarm: a pool of unassigned tasks. Each member gets one message; members take tasks with claim_task (atomic in the
 * task service, so two members never hold the same task). An idle member is nudged while the pool is not empty.
 */
export const swarm: ModeHandler = {
  start(r) {
    const ids: Record<string, string> = {};
    (r.def.steps ?? []).forEach((s, i) => {
      const t = newTask(r, {
        title: s.title ?? title(s.instruction, 60), acceptanceCriteria: s.acceptanceCriteria, requiredEvidence: s.requiredEvidence,
        description: `${header(r)}\n\nPool task ${i + 1} of ${r.def.steps!.length}:\n${s.instruction}`,
      });
      ids[stepKey(s, i)] = t.id;
    });
    r.setState({ taskIds: ids, swarm: { nudges: {} } });
  },

  /** One message per member; the idempotency key makes a repeated launch (after a restart) send nothing twice. */
  launch(r) {
    const n = Object.keys(r.run.state.taskIds ?? {}).length;
    const body = `Workflow "${r.workflow.name}": a pool of ${n} tasks is open to you and ${members(r).length - 1} colleague(s).\n`
      + `Objective: ${r.def.objective}\n\nTake one with claim_task (taskId), finish it and report_completion, then claim the next. Open tasks:\n${poolText(unclaimed(r))}`;
    for (const m of members(r)) {
      r.ctx.messaging.send({ senderId: 'system', recipientId: m, type: 'request', body, idempotencyKey: `wf:${r.run.id}:pool:${m}` }, { workflowRunId: r.run.id });
    }
  },

  evaluate(r) {
    return tasksOutcome(r, Object.values(r.run.state.taskIds ?? {}), 'pool task');
  },

  onSettled(r, act) {
    if (members(r).includes(act.employeeId)) nudgeIfIdle(r, act.employeeId);
  },

  /** The members' turns were cancelled when the run paused: the CEO's resume gives every idle member a fresh nudge allowance. */
  resume(r) {
    r.setState({ swarm: { nudges: {}, round: (r.run.state.swarm?.round ?? 0) + 1 } });
    for (const m of members(r)) nudgeIfIdle(r, m);
  },
};

/** Reminds a member who holds no task of the run and has no turn coming, while the pool is not empty (capped, and counted). */
function nudgeIfIdle(r: RunCtx, employeeId: string): void {
  const open = unclaimed(r);
  if (!open.length) return;
  const busy = r.ctx.db.raw.prepare(
    'SELECT 1 FROM tasks WHERE workflow_run_id = ? AND assignee_id = ? AND status IN (SELECT value FROM json_each(?)) LIMIT 1',
  ).get(r.run.id, employeeId, JSON.stringify(OPEN_STATUSES));
  const waiting = r.ctx.db.raw.prepare("SELECT 1 FROM activations WHERE employee_id = ? AND status IN ('queued', 'running') LIMIT 1").get(employeeId);
  if (busy || waiting) return;
  const s = r.run.state.swarm ?? { nudges: {} };
  const n = s.nudges[employeeId] ?? 0;
  if (n >= SWARM_MAX_NUDGES) return;
  r.setState({ swarm: { ...s, nudges: { ...s.nudges, [employeeId]: n + 1 } } });
  r.ctx.orchestrator.enqueue({
    employeeId, reason: 'workflow_nudge', workflowRunId: r.run.id, dedupeKey: `wf:${r.run.id}:nudge:${s.round ?? 0}:${employeeId}:${n + 1}`,
    input: `Workflow "${r.workflow.name}" still has unclaimed tasks and you have none. Claim one with claim_task, finish it and report_completion:\n${poolText(open)}`,
  });
}
