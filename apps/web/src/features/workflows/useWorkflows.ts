import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TaskStatus, WorkflowDefinition, WorkflowMode, WorkflowRunStatus } from '@simployees/shared';
import { api } from '../../lib/api';
import type { MeetingSummaryView } from '../../lib/types';

export interface ModeView { mode: WorkflowMode; label: string; description: string; roles: string; available: boolean; reason?: string }
export interface RunSummaryView {
  id: string; workflowId: string; name: string; mode: WorkflowMode; status: WorkflowRunStatus; note: string | null;
  startedAt: string; endedAt: string | null; progress: { done: number; total: number }; budget: { used: number; limit: number };
  /** Set only on demo-company rows. */
  simulated?: boolean;
}
export interface GauntletStateView {
  taskId: string; reviewers: string[]; current: number; approvals: string[];
  verdicts: { reviewerId: string; verdict: 'approve' | 'changes'; note: string; at: string }[];
}
export interface RunDetailView extends RunSummaryView {
  definition: WorkflowDefinition;
  state: { taskIds?: Record<string, string>; topTaskId?: string; meetingId?: string; gauntlet?: GauntletStateView; research?: { taskIds: string[]; synthesisTaskId: string | null } };
  tasks: { id: string; title: string; status: TaskStatus; assigneeId: string | null; reviewerId: string | null; parentId: string | null; dependsOn: string[] }[];
  meeting: { id: string; title: string; status: string; summary: MeetingSummaryView | null } | null;
  findings: { id: string; title: string; createdBy: string }[];
}

export const workflowKeys = {
  all: ['workflows'] as const,
  modes: ['workflows', 'modes'] as const,
  runs: ['workflows', 'runs'] as const,
  run: (id: string) => ['workflows', 'run', id] as const,
};

export const useModes = () => useQuery({ queryKey: workflowKeys.modes, staleTime: Infinity, queryFn: () => api<ModeView[]>('GET', '/api/workflows/modes') });
export const useRuns = () => useQuery({ queryKey: workflowKeys.runs, queryFn: () => api<RunSummaryView[]>('GET', '/api/workflow-runs') });
export const useRun = (id: string) => useQuery({ queryKey: workflowKeys.run(id), queryFn: () => api<RunDetailView>('GET', `/api/workflow-runs/${id}`) });

export function useStartWorkflow(onDone: (r: RunDetailView) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; definition: unknown }) => api<RunDetailView>('POST', '/api/workflows', input),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: workflowKeys.all }); onDone(r); },
  });
}

export function useRunAction(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: 'pause' | 'resume' | 'cancel') => api<RunDetailView>('POST', `/api/workflow-runs/${id}/${action}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: workflowKeys.all }),
  });
}
