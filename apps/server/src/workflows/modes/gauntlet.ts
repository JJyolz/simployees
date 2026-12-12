import { GAUNTLET_FOCUS } from '@simployees/shared';
import { getEmployee } from '../../org/repo';
import { getTask, listEvidence } from '../../tasks/repo';
import type { GauntletVerdict } from '../repo';
import { header, newTask, roleEmployee, title, type ModeHandler } from './types';

const focusOf = (i: number) => GAUNTLET_FOCUS[i % GAUNTLET_FOCUS.length]!;

/**
 * Gauntlet: one implementer task; every reviewer in turn reviews it through the normal review flow and is told to try to
 * invalidate it. An approval hands the same version to the next reviewer (passReview); a `changes` verdict sends the task
 * back to the implementer (the task service does that) and clears the approvals, so the run completes only when every
 * reviewer approved the same version. The task then waits for the CEO as usual.
 */
export const gauntlet: ModeHandler = {
  start(r) {
    const implementer = roleEmployee(r.def, 'implementer');
    const reviewers = r.def.roles.filter((x) => x.key !== 'implementer').map((x) => x.employeeId);
    const lines = reviewers.map((id, i) => `- ${getEmployee(r.ctx.db, id)!.name} (${id}): ${focusOf(i)}`);
    const t = newTask(r, {
      title: `Gauntlet: ${title(r.def.objective)}`, assigneeId: implementer, reviewerId: reviewers[0],
      description: [
        header(r),
        `This work runs a gauntlet. ${reviewers.length} reviewer(s), one after another, each try to INVALIDATE it from their angle:\n${lines.join('\n')}`,
        'Reviewers: look for the way it breaks. Approve (review_task verdict "approve") only if you tried and could not invalidate it; '
          + 'otherwise ask for changes and say exactly what failed. Any request for changes sends the work back, and every reviewer must then approve the new version.',
        'Implementer: when it is done, call report_completion with evidence (files changed, test results).',
      ].join('\n\n'),
    });
    r.setState({ gauntlet: { taskId: t.id, reviewers, current: 0, approvals: [], reviewsSeen: 0, verdicts: [] } });
  },

  evaluate(r) {
    const g = { ...r.run.state.gauntlet! };
    const t = getTask(r.ctx.db, g.taskId);
    if (!t) return { status: 'failed', note: 'The gauntlet task is gone.' };
    // read verdicts we have not seen yet, in order
    const reviews = listEvidence(r.ctx.db, g.taskId).filter((e) => e.kind === 'review');
    for (const e of reviews.slice(g.reviewsSeen)) {
      const verdict = (e.data as { verdict?: string }).verdict === 'approve' ? 'approve' : 'changes';
      const v: GauntletVerdict = { reviewerId: e.createdBy, verdict, note: e.summary, at: e.createdAt };
      g.verdicts = [...g.verdicts, v];
      if (verdict === 'approve') {
        if (!g.approvals.includes(e.createdBy)) g.approvals = [...g.approvals, e.createdBy];
      } else {
        g.approvals = [];
        g.current = Math.max(0, g.reviewers.indexOf(e.createdBy));
      }
    }
    g.reviewsSeen = reviews.length;
    r.setState({ gauntlet: g });

    if (t.status === 'failed' || t.status === 'cancelled') return { status: 'failed', note: `The gauntlet task is ${t.status}.` };
    if (g.reviewers.every((id) => g.approvals.includes(id))) {
      return { status: 'completed', note: `All ${g.reviewers.length} reviewer(s) tried to invalidate the work and approved it.` };
    }
    if (t.status === 'completed') return { status: 'failed', note: 'The task was approved before every reviewer approved it.' };
    if (t.status === 'awaiting_approval') {
      // the current reviewer approved: the same version goes to the next reviewer who has not approved it
      const order = g.reviewers.map((_, i) => (g.current + 1 + i) % g.reviewers.length);
      const next = order.find((i) => !g.approvals.includes(g.reviewers[i]!))!;
      const nextId = g.reviewers[next]!;
      const who = getEmployee(r.ctx.db, nextId)?.name ?? nextId;
      // someone reassigned the work to a reviewer: nobody may review their own work, so the CEO has to sort it out
      // the task is awaiting approval, where it cannot be assigned: the CEO rejects it first
      if (nextId === t.assigneeId) {
        return {
          status: 'paused',
          note: `${who} is now both the assignee and the next reviewer of the gauntlet task. To go on: Reject the task, move it to Assigned, `
            + 'assign it to someone who is not one of this gauntlet\'s reviewers, then resume the run. Or cancel the run.',
        };
      }
      try {
        r.ctx.tasks.passReview(g.taskId, nextId, `gauntlet: approved ${g.approvals.length} of ${g.reviewers.length}; now ${who} tries to invalidate it`);
      } catch (e) {
        return { status: 'paused', note: `The work could not go to ${who}: ${e instanceof Error ? e.message : String(e)}` };
      }
      r.setState({ gauntlet: { ...g, current: next } });
    }
    return undefined;
  },
};
