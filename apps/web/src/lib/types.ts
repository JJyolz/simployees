import type {
  Activity, ApprovalStatus, Company, Department, DeliveryStatus, Employee, MeetingStatus, MeetingType, MessageType, Priority, ProviderId,
  SessionStatus, Settings,
  TaskStatus, UsageKind,
} from '@simployees/shared';

/** The server's one state per employee (newer servers): the same in every view. */
export type WorkState = { state: 'idle' | 'running' | 'queued' | 'blocked' | 'stopped' | 'failed' | 'recovering' | 'paused' | 'offline' | 'archived'; reason: string; next: string | null };
export type EmployeeView = Employee & { departmentName: string | null; workState?: WorkState };

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  available: boolean;
  detail: string;
  models: string[];
  capabilities: { resume: boolean; interrupt: boolean; usage: UsageKind; billing?: string };
}

export interface SessionView {
  id: string;
  employeeId: string;
  provider: string;
  status: SessionStatus;
  activity: Activity;
  startedAt: string;
  endedAt: string | null;
  lastError: string | null;
}

export interface Bootstrap {
  capabilities?: { p0?: boolean; taskEvidence?: boolean; taskNudge?: boolean; objectivePlan?: boolean; objectiveProposals?: boolean; overnight?: boolean; isolation?: boolean; cliConnector?: boolean };
  company: Company;
  settings: Settings;
  departments: Department[];
  employees: EmployeeView[];
  seq: number;
  /** The server runs the mock test runtime: agents are simulated. */
  testMode?: boolean;
  /** Which company is open: the live one or the labelled demo company. */
  mode?: 'live' | 'demo';
}

export interface ApprovalView {
  id: string; employeeId: string; sessionId: string | null; kind: string; summary: string;
  detail: { tool?: string; risk?: string; args?: unknown; masked?: { originalLength: number } }; status: ApprovalStatus; createdAt: string;
  resolvedAt: string | null; resolutionNote: string | null;
  /** Set only on demo-company rows. */
  simulated?: boolean;
}

export interface TaskView {
  acceptanceCriteria?: string[];
  id: string; projectId: string | null; title: string; description: string; status: TaskStatus; priority: Priority;
  assigneeId: string | null; reviewerId: string | null; createdBy: string; requiresApproval: boolean;
  createdAt: string; updatedAt: string;
  /** Set only on demo-company rows. */
  simulated?: boolean;
}

export interface MessageView {
  id: string; threadId: string; channelId: string; senderId: string; recipientId: string | null; type: MessageType;
  priority: Priority; body: string; deliveryStatus: DeliveryStatus; createdAt: string;
  hop?: number; /** appended from a socket event; the full message replaces it on the next refetch */ pending?: boolean; attachments?: AttachmentView[]; simulated?: boolean; readAt?: string | null;
}
export interface AttachmentView { kind: 'file' | 'artifact' | 'task' | 'url'; ref: string; label?: string }
export interface ChannelView {
  id: string; name: string; kind: 'company' | 'department' | 'project' | 'dm' | 'group' | 'meeting'; refId: string | null;
  createdAt: string; archivedAt?: string | null;
}
export interface ThreadView { id: string; channelId: string; subject: string; messageCount: number; createdAt: string }
export interface ThreadDetail { thread: ThreadView; messages: MessageView[] }
export interface PostResult { messages: MessageView[]; threadId?: string; channelId?: string; warnings?: string[] }

/** GET /api/settings: the settings plus the keys test mode sets in memory (shown read-only, never saved). */
/** `damagedKeys`: stored values the server could not read; it uses a fallback until they are saved again. */
export type SettingsView = Settings & { overridden?: string[]; damagedKeys?: string[] };

export interface TemplateView {
  id: string; title: string; department: string; instructions: string;
  permissionProfile: 'readonly' | 'standard' | 'builder'; autonomy: 'manual' | 'assisted' | 'autonomous'; suggestedSkills: string[];
}

export interface UsageSum { turns: number; inputTokens: number | null; outputTokens: number | null; costUsd: number | null }
export interface UsageView {
  totals: Record<UsageKind, UsageSum>;
  sessions: { sessionId: string; kind: UsageKind; turns: number; inputTokens: number | null; outputTokens: number | null; costUsd: number | null }[];
}

export interface MetricsView {
  tasksCompleted: number; tasksFailed: number;
  activations: { done: number; failed: number; interrupted: number; cancelled: number };
  failureRate: number | null; avgTurnMs: number | null;
}

export interface ChatMessageView { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; toolCalls?: { id: string; name: string; args: unknown }[]; name?: string }
export interface SessionDetail { session: SessionView; history: ChatMessageView[] }

export interface TaskDetailView {
  verification?: { status: 'unverified' | 'failed' | 'verified'; requiredEvidence: string[]; reasons: string[]; commitSha: string | null; testRunId: string | null };
  history?: { id: number; actor: string; toStatus: TaskStatus; note: string; ts: string }[];
  dependsOn?: string[];
  task: TaskView; evidence: { id: string; kind: string; summary: string; data: Record<string, unknown>; createdBy: string; createdAt: string }[] }

export interface PermissionsView { profile: string; autonomy: string; decisions: Record<string, 'allow' | 'ask' | 'deny'> }

export interface ActionItemView { title: string; ownerName: string; taskId?: string }
export interface MeetingSummaryView { summary: string; decisions: string[]; disagreements: string[]; actionItems: ActionItemView[] }
export interface MeetingView {
  id: string; title: string; type: MeetingType; objective: string; status: MeetingStatus; chairId: string;
  maxRounds: number; timeoutMs: number; channelId: string | null; summary: MeetingSummaryView | null; summaryParseFailed: boolean;
  currentRound: number; nextIndex: number; currentActivationId: string | null; endReason: string | null;
  createdAt: string; startedAt: string | null; endedAt: string | null; participants: string[];
  /** Set only on demo-company rows. */
  simulated?: boolean;
}
export interface MeetingTurnView { id: number; round: number; speakerId: string; kind: 'agent' | 'ceo' | 'system'; text: string; ts: string }
export interface MeetingDetailView { meeting: MeetingView; turns: MeetingTurnView[]; budget: { used: number; limit: number } }

export type KnowledgeScope = 'company' | 'department' | 'project' | 'employee';
export type KnowledgeKind = 'policy' | 'instruction' | 'doc' | 'decision' | 'finding' | 'meeting_summary' | 'procedure' | 'lesson' | 'memory';
export interface KnowledgeView {
  id: string; scope: KnowledgeScope; scopeId: string | null; kind: KnowledgeKind; title: string; body: string; tags: string;
  sourceRef: string | null; createdBy: string; version: number; createdAt: string; updatedAt: string; deletedAt: string | null;
  /** Set only on demo-company rows. */
  simulated?: boolean;
}
export interface KnowledgeVersionView { knowledgeId: string; version: number; title: string; body: string; tags: string; changedBy: string; createdAt: string }

export interface SkillView {
  id: string; name: string; description: string; instructions: string; version: number; enabled: boolean;
  source: 'created' | 'imported'; untrusted: boolean; reviewedAt: string | null; createdAt: string; updatedAt: string;
  employeeIds?: string[]; departmentIds?: string[];
}
export interface SkillVersionView { skillId: string; version: number; name: string; description: string; instructions: string; createdAt: string }
export interface EmployeeSkillsView { own: SkillView[]; department: SkillView[]; effective: SkillView[] }
export interface McpView {
  id: string; name: string; transport: 'stdio' | 'http'; command: string | null; args: string[]; url: string | null;
  enabled: boolean; notes: string; allowInterpreter: boolean; allowPrivate: boolean; createdAt: string; updatedAt: string;
}
export interface ToolInfo { name: string; description: string; risk: 'safe' | 'message' | 'write' | 'exec' | 'network' }
export interface HireProposalView {
  name: string; title: string; role: string; department: string; departmentId: string | null; instructions: string;
  permissionProfile: 'readonly' | 'standard' | 'builder'; autonomy: 'manual' | 'assisted' | 'autonomous'; skills: string[];
  matchedSkills: { id: string; name: string }[]; unknownSkills: string[]; escalated: boolean; reasons: string[];
}
