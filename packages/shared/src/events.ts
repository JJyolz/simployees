export const EVENT_TYPES = [
  'employee.created', 'employee.updated', 'employee.archived',
  'department.created', 'department.updated', 'department.archived', 'org.updated',
  'session.started', 'session.status', 'session.ended',
  'activity.changed',
  'turn.started', 'turn.text', 'turn.tool_call', 'turn.tool_result', 'turn.ended',
  'message.created', 'message.delivered', 'message.failed',
  'task.created', 'task.updated',
  'approval.requested', 'approval.resolved',
  'meeting.started', 'meeting.updated', 'meeting.turn', 'meeting.ended',
  'git.merged',
  'workflow.updated',
  'system.notice', 'limits.hit',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export type SimployeesEvent = {
  id: string;
  seq: number;
  ts: string;
  type: EventType;
  employeeId?: string;
  sessionId?: string;
  simulated?: boolean;
  payload: Record<string, unknown>;
};
