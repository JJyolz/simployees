import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { SimployeesEvent } from '@simployees/shared';
import type { ApprovalView, Bootstrap, EmployeeView, MessageView, ProviderInfo, SettingsView, TaskView, TemplateView } from './types';

export const keys = {
  bootstrap: ['bootstrap'] as const,
  employees: ['employees'] as const,
  providers: ['providers'] as const,
  settings: ['settings'] as const,
  sessions: (employeeId: string) => ['sessions', employeeId] as const,
  approvals: ['approvals'] as const,
  tasks: ['tasks'] as const,
  inbox: (employeeId: string) => ['inbox', employeeId] as const,
  templates: ['templates'] as const,
  queued: ['queued'] as const,
  employeeEvents: (employeeId: string) => ['events', 'employee', employeeId] as const,
};

export const useBootstrap = () => useQuery({ queryKey: keys.bootstrap, queryFn: () => api<Bootstrap>('GET', '/api/bootstrap') });
export const useEmployees = () => useQuery({ queryKey: keys.employees, queryFn: () => api<EmployeeView[]>('GET', '/api/employees') });
export const useProviders = () => useQuery({ queryKey: keys.providers, queryFn: () => api<ProviderInfo[]>('GET', '/api/providers') });
export const useSettings = () => useQuery({ queryKey: keys.settings, queryFn: () => api<SettingsView>('GET', '/api/settings') });
export const usePendingApprovals = () =>
  useQuery({ queryKey: keys.approvals, queryFn: () => api<ApprovalView[]>('GET', '/api/approvals?status=pending') });
/** All tasks; small companies only (filtered on the client). */
export const useTasks = () => useQuery({ queryKey: keys.tasks, queryFn: () => api<TaskView[]>('GET', '/api/tasks') });
export const useInbox = (employeeId: string) =>
  useQuery({ queryKey: keys.inbox(employeeId), queryFn: () => api<MessageView[]>('GET', `/api/employees/${employeeId}/inbox?limit=20`) });

export const useTemplates = () =>
  useQuery({ queryKey: keys.templates, staleTime: Infinity, queryFn: () => api<TemplateView[]>('GET', '/api/templates') });
/** The employee's recent events from the server (the socket adds newer ones). */
export const useEmployeeEvents = (employeeId: string) =>
  useQuery({
    queryKey: keys.employeeEvents(employeeId), staleTime: Infinity,
    queryFn: () => api<{ events: SimployeesEvent[] }>('GET', `/api/events?employeeId=${employeeId}&limit=1000`),
  });

/** employeeId → number of queued activations (work waiting for a turn). */
export const useQueued = () =>
  useQuery({ queryKey: keys.queued, queryFn: () => api<Record<string, number>>('GET', '/api/activations/queued') });

/** id → display name, with the CEO and the system. */
export function useNames(): (id: string | null | undefined) => string {
  const employees = useEmployees();
  const map = new Map((employees.data ?? []).map((e) => [e.id, e.name]));
  return (id) => (!id ? 'Unknown' : id === 'ceo' ? 'CEO' : id === 'system' ? 'System' : map.get(id) ?? id);
}

/** Departments and company settings come with the bootstrap; this is the same query, narrowed. */
export function useOrgData() {
  const boot = useBootstrap();
  return { company: boot.data?.company, departments: boot.data?.departments ?? [], isLoading: boot.isLoading };
}
