import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { keys } from '../../lib/queries';
import type { EmployeeSkillsView, McpView, SkillVersionView, SkillView, ToolInfo } from '../../lib/types';

export const skillKeys = {
  all: ['skills'] as const,
  versions: (id: string) => ['skills', 'versions', id] as const,
  employee: (id: string) => ['skills', 'employee', id] as const,
  mcp: ['mcp'] as const,
  employeeMcp: (id: string) => ['mcp', 'employee', id] as const,
  tools: ['tools'] as const,
};

export const useSkills = () => useQuery({ queryKey: skillKeys.all, queryFn: () => api<SkillView[]>('GET', '/api/skills') });
export const useSkillVersions = (id: string, enabled: boolean) =>
  useQuery({ queryKey: skillKeys.versions(id), enabled, queryFn: () => api<SkillVersionView[]>('GET', `/api/skills/${id}/versions`) });
export const useEmployeeSkills = (id: string) =>
  useQuery({ queryKey: skillKeys.employee(id), queryFn: () => api<EmployeeSkillsView>('GET', `/api/employees/${id}/skills`) });
export const useMcp = () => useQuery({ queryKey: skillKeys.mcp, queryFn: () => api<McpView[]>('GET', '/api/mcp') });
export const useEmployeeMcp = (id: string) =>
  useQuery({ queryKey: skillKeys.employeeMcp(id), queryFn: () => api<McpView[]>('GET', `/api/employees/${id}/mcp`) });
export const useTools = () => useQuery({ queryKey: skillKeys.tools, staleTime: Infinity, queryFn: () => api<ToolInfo[]>('GET', '/api/tools') });

export type SkillInput = { name: string; description?: string; instructions: string };
export type McpInput = { name: string; notes?: string; enabled?: boolean; confirmEscalation?: boolean } & (
  { transport: 'stdio'; command: string; args: string[]; allowInterpreter?: boolean } | { transport: 'http'; url: string; allowPrivate?: boolean });

export function useSkillMutations() {
  const qc = useQueryClient();
  const done = () => { void qc.invalidateQueries({ queryKey: skillKeys.all }); void qc.invalidateQueries({ queryKey: keys.employees }); };
  return {
    create: useMutation({ mutationFn: (b: SkillInput) => api<SkillView>('POST', '/api/skills', b), onSuccess: done }),
    importMd: useMutation({ mutationFn: (b: { text: string; fileName?: string }) => api<SkillView>('POST', '/api/skills/import', b), onSuccess: done }),
    update: useMutation({ mutationFn: ({ id, ...b }: Partial<SkillInput> & { id: string; enabled?: boolean }) => api<SkillView>('PATCH', `/api/skills/${id}`, b), onSuccess: done }),
    review: useMutation({ mutationFn: (id: string) => api<SkillView>('POST', `/api/skills/${id}/review`, {}), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: string) => api<void>('DELETE', `/api/skills/${id}`), onSuccess: done }),
    assign: useMutation({
      mutationFn: ({ id, ...b }: { id: string; employeeIds: string[]; departmentIds: string[] }) => api<SkillView>('PATCH', `/api/skills/${id}/assignments`, b),
      onSuccess: done,
    }),
  };
}

export function useMcpMutations() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: skillKeys.mcp });
  return {
    create: useMutation({ mutationFn: (b: McpInput) => api<McpView>('POST', '/api/mcp', b), onSuccess: done }),
    update: useMutation({ mutationFn: ({ id, ...b }: Partial<McpInput> & { id: string; enabled?: boolean }) => api<McpView>('PATCH', `/api/mcp/${id}`, b), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: string) => api<void>('DELETE', `/api/mcp/${id}`), onSuccess: done }),
  };
}
