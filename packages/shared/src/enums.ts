export const PROVIDER_IDS = ['ollama', 'claude-sdk', 'mock', 'demo', 'claude-cli'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const ACTIVITIES = [
  'idle', 'thinking', 'coding', 'reading', 'researching', 'testing', 'debugging',
  'communicating', 'meeting', 'awaiting_approval', 'blocked', 'rate_limited', 'provider_unreachable',
  'completed', 'failed', 'offline',
] as const;
export type Activity = (typeof ACTIVITIES)[number];

export const EMPLOYEE_STATUSES = ['active', 'paused', 'archived'] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

export const SESSION_STATUSES = ['idle', 'running', 'waiting_approval', 'stopped', 'failed', 'disconnected'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const ACTIVATION_STATUSES = ['queued', 'running', 'done', 'failed', 'cancelled', 'interrupted'] as const;
export type ActivationStatus = (typeof ACTIVATION_STATUSES)[number];

export const TASK_STATUSES = [
  'backlog', 'assigned', 'in_progress', 'waiting', 'blocked', 'in_review',
  'awaiting_approval', 'completed', 'failed', 'cancelled',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const MESSAGE_TYPES = [
  'chat', 'request', 'reply', 'broadcast', 'help', 'review_request', 'decision',
  'artifact', 'approval_request', 'completion', 'system',
] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

/** cancelled: taken by a turn the CEO stopped; never delivered again. */
export const DELIVERY_STATUSES = ['queued', 'delivered', 'read', 'failed', 'rejected', 'cancelled'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** manual: never auto-activated by messages; assisted: activated, every write/exec needs approval; autonomous: activated, profile decides */
export const AUTONOMIES = ['manual', 'assisted', 'autonomous'] as const;
export type Autonomy = (typeof AUTONOMIES)[number];

export const PERMISSION_PROFILES = ['readonly', 'standard', 'builder', 'custom'] as const;
export type PermissionProfile = (typeof PERMISSION_PROFILES)[number];

export const APPROVAL_STATUSES = ['pending', 'approved', 'denied', 'expired'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const USAGE_KINDS = ['measured', 'estimated', 'unavailable'] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

export const MEETING_TYPES = [
  'brainstorm', 'architecture_review', 'project_planning', 'technical_debate',
  'incident', 'code_review', 'standup', 'executive_strategy', 'red_team',
] as const;
export type MeetingType = (typeof MEETING_TYPES)[number];
export const MEETING_TYPE_LABELS: Record<MeetingType, string> = {
  brainstorm: 'Brainstorming', architecture_review: 'Architecture review', project_planning: 'Project planning',
  technical_debate: 'Technical debate', incident: 'Incident investigation', code_review: 'Code review',
  standup: 'Daily stand-up', executive_strategy: 'Executive strategy', red_team: 'Red-team review',
};

export const MEETING_STATUSES = ['scheduled', 'running', 'paused', 'summarizing', 'ended', 'failed'] as const;
export type MeetingStatus = (typeof MEETING_STATUSES)[number];

export const WORKFLOW_MODES = ['team', 'debate', 'engineering', 'research', 'gauntlet', 'swarm', 'pipeline', 'meeting', 'custom'] as const;
export type WorkflowMode = (typeof WORKFLOW_MODES)[number];
