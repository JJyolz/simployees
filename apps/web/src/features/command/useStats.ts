import { useQuery } from '@tanstack/react-query';
import type { SimployeesEvent } from '@simployees/shared';
import { api } from '../../lib/api';

export type Since = '24h' | '7d' | '30d';
export const SINCE_LABELS: Record<Since, string> = { '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days' };

export interface Stats {
  since: Since;
  employees: { total: number; active: number; idle: number; blocked: number; offline: number; queued?: number };
  projects: { running: number };
  meetings: { active: number };
  approvals: { pending: number; tasksAwaiting: number };
  tasks: { completed: number; failed: number };
  failures24h: number;
  recentFailures: { activationId: string; employeeId: string; employeeName: string | null; error: string | null; endedAt: string }[];
  usage: {
    measured: { tokens: number; costUsd: number | null; turns: number };
    estimated: { tokens: number; turns: number };
    unavailableCount: number;
  };
  recent: SimployeesEvent[];
}

export interface UsageRow {
  employeeId: string; name: string;
  measured: { tokens: number; turns: number }; estimated: { tokens: number; turns: number }; unavailableTurns: number;
}
export interface Analytics {
  since: Since; bucket: 'hour' | 'day';
  tasksOverTime: { start: string; completed: number }[];
  usageByEmployee: UsageRow[];
  turnDurations: { n: number; buckets: { label: string; count: number }[] };
  meetings: { total: number; ended: number; failed: number; active: number };
  workflows: { total: number; completed: number; failed: number; running: number };
}

export const statsKeys = { all: ['stats'] as const };
export const useStats = (since: Since) =>
  useQuery({ queryKey: [...statsKeys.all, 'stats', since], refetchInterval: 10_000, queryFn: () => api<Stats>('GET', `/api/stats?since=${since}`) });
export const useAnalytics = (since: Since) =>
  useQuery({ queryKey: [...statsKeys.all, 'analytics', since], refetchInterval: 30_000, queryFn: () => api<Analytics>('GET', `/api/analytics?since=${since}`) });
