import type { TaskStatus } from '@simployees/shared';

/**
 * Every legal status change. Anything not listed is refused. `completed` and `cancelled` are final.
 * Who may make a change is decided separately in the service (agents: only their own task, only
 * start/wait/block; reviewer or CEO: completed; CEO: cancelled; CEO or system: failed).
 */
export const ALLOWED: Record<TaskStatus, readonly TaskStatus[]> = {
  backlog: ['assigned', 'in_progress', 'blocked', 'cancelled'],
  assigned: ['in_progress', 'waiting', 'blocked', 'backlog', 'cancelled'],
  in_progress: ['assigned', 'waiting', 'blocked', 'in_review', 'awaiting_approval', 'failed', 'cancelled'],
  waiting: ['in_progress', 'assigned', 'blocked', 'failed', 'cancelled'],
  blocked: ['assigned', 'in_progress', 'waiting', 'backlog', 'failed', 'cancelled'],
  in_review: ['in_progress', 'awaiting_approval', 'completed', 'failed', 'cancelled'],
  awaiting_approval: ['in_progress', 'in_review', 'completed', 'failed', 'cancelled'], // in_review: a gauntlet's next reviewer
  completed: [],
  failed: ['backlog', 'cancelled'],
  cancelled: [],
};

/** Statuses an agent may set on its own task through a plain transition (never out of in_review or awaiting_approval). */
export const AGENT_MAY_SET: readonly TaskStatus[] = ['in_progress', 'waiting', 'blocked'];

/** Open work counts against an employee's maxOpenTasks. */
export const OPEN_STATUSES: readonly TaskStatus[] = ['assigned', 'in_progress', 'waiting', 'blocked', 'in_review', 'awaiting_approval'];

/** A same-status move (re-assigning, a note) is always fine. */
export const canMove = (from: TaskStatus, to: TaskStatus): boolean => from === to || ALLOWED[from].includes(to);
