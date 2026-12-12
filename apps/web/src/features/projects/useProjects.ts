import type { TaskStatus } from '@simployees/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { keys } from '../../lib/queries';
import type { ApprovalView, TaskView } from '../../lib/types';

export interface ProjectView {
  id: string; name: string; description: string; objective: string; kind: 'code' | 'general'; repoPath: string | null;
  defaultBranch: string; testCommand: string | null; status: 'active' | 'archived'; createdAt: string; archivedAt: string | null;
  remoteUrl: string | null; protectedBranches: string[]; members: { employeeId: string; role: string }[];
}
export interface WorktreeView {
  id: string; projectId: string; employeeId: string; path: string; branch: string; baseBranch: string; createdAt: string;
  ahead: number | null; dirty: boolean | null;
  lastMerge: { status: 'merged' | 'refused' | 'conflicts'; note: string; at: string } | null;
}
export interface DiffView { branch: string; base: string; diff: string; stat: string; tooLarge: boolean }
export interface CommitView { sha: string; author: string; date: string; subject: string }
export interface TestRunView {
  id: string; projectId: string; employeeId: string; taskId: string | null; command: string; exitCode: number | null;
  output: string; startedAt: string; endedAt: string | null;
}
export interface TeamView { id: string; name: string; projectId: string | null; members: string[]; createdAt: string; archivedAt: string | null }
export interface Dependency { taskId: string; dependsOnId: string }
export interface MergeResult extends ApprovalView { merge?: { ok: boolean; note: string } }

/** Everything under ['projects'] refetches when tasks, merges or approvals change (AppShell). */
export const projectKeys = {
  all: ['projects'] as const,
  list: ['projects'] as const,
  deps: (id: string) => ['projects', id, 'deps'] as const,
  worktrees: (id: string) => ['projects', id, 'worktrees'] as const,
  diff: (id: string, emp: string) => ['projects', id, 'diff', emp] as const,
  history: (id: string, branch: string) => ['projects', id, 'history', branch] as const,
  tests: (id: string) => ['projects', id, 'tests'] as const,
  teams: ['teams'] as const,
};

export const useProjectList = () => useQuery({ queryKey: projectKeys.list, queryFn: () => api<ProjectView[]>('GET', '/api/projects') });
export const useDependencies = (id: string) =>
  useQuery({ queryKey: projectKeys.deps(id), queryFn: () => api<Dependency[]>('GET', `/api/projects/${id}/dependencies`) });
export const useWorktrees = (id: string, enabled: boolean) =>
  useQuery({ queryKey: projectKeys.worktrees(id), enabled, queryFn: () => api<WorktreeView[]>('GET', `/api/projects/${id}/worktrees`) });
export const useDiff = (id: string, emp: string | null) =>
  useQuery({ queryKey: projectKeys.diff(id, emp ?? ''), enabled: !!emp, queryFn: () => api<DiffView>('GET', `/api/projects/${id}/worktrees/${emp}/diff`) });
export const useHistory = (id: string, branch: string, enabled: boolean) =>
  useQuery({ queryKey: projectKeys.history(id, branch), enabled, queryFn: () => api<CommitView[]>('GET', `/api/projects/${id}/history?branch=${encodeURIComponent(branch)}`) });
export const useTestRuns = (id: string, enabled: boolean) =>
  useQuery({ queryKey: projectKeys.tests(id), enabled, queryFn: () => api<TestRunView[]>('GET', `/api/projects/${id}/test-runs`) });
export const useTeams = () => useQuery({ queryKey: projectKeys.teams, queryFn: () => api<TeamView[]>('GET', '/api/teams') });

/** A mutation that refreshes projects (and tasks/approvals/teams) afterwards. */
export function useProjectMutation<V, R>(fn: (v: V) => Promise<R>, onDone?: (r: R) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      for (const k of [projectKeys.all, keys.tasks, keys.approvals, projectKeys.teams]) void qc.invalidateQueries({ queryKey: k });
      onDone?.(r);
    },
  });
}

export const moveTask = (id: string, status: TaskStatus) => api<TaskView>('POST', `/api/tasks/${id}/status`, { status });

export const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: 'Backlog', assigned: 'Assigned', in_progress: 'In progress', waiting: 'Waiting', blocked: 'Blocked', in_review: 'In review',
  awaiting_approval: 'Awaiting approval', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled',
};
