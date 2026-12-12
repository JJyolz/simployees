import { getEmployee } from '../../org/repo';
import { getTask } from '../../tasks/repo';
import { runTaskIds } from '../repo';
import { header, newTask, roleEmployee, tasksOutcome, title, type ModeHandler } from './types';

/**
 * Team: one task for the manager with the objective and the roster. The manager breaks it down and delegates with the
 * normal task tools; for the length of the run the roster counts as the manager's team (see allowsDelegation).
 */
export const team: ModeHandler = {
  start(r) {
    const managerId = roleEmployee(r.def, 'manager');
    const roster = r.def.roles.filter((x) => x.key !== 'manager').map((x) => {
      const e = getEmployee(r.ctx.db, x.employeeId)!;
      return `- ${e.name}, ${e.title || e.role.slice(0, 60)} (${e.id}), role "${x.key}"`;
    });
    const top = newTask(r, {
      title: `Lead: ${title(r.def.objective)}`,
      assigneeId: managerId,
      description: [
        header(r),
        roster.length ? `Your team for this objective:\n${roster.join('\n')}` : 'You have no team members for this objective; do the work yourself.',
        'Break the objective down into concrete tasks, create them with create_task (assigneeId = a team member) and follow them up. '
          + 'When the objective is met, call report_completion on this task with a summary of what the team delivered.',
      ].join('\n\n'),
    });
    r.setState({ topTaskId: top.id });
  },

  evaluate(r) {
    const top = getTask(r.ctx.db, r.run.state.topTaskId!);
    if (!top) return { status: 'failed', note: 'The manager task is gone.' };
    if (top.status === 'failed' || top.status === 'cancelled') return { status: 'failed', note: `The manager task is ${top.status}.` };
    switch (r.def.completion) {
      case 'manager_reports':
        if (top.status === 'awaiting_approval' || top.status === 'completed') return { status: 'completed', note: 'The manager reported the objective done.' };
        return undefined;
      case 'ceo_approves':
        return top.status === 'completed' ? { status: 'completed', note: 'The CEO approved the result.' } : undefined;
      default:
        return top.status === 'completed' ? tasksOutcome(r, runTaskIds(r.ctx.db, r.run.id), 'task') : undefined;
    }
  },
};
