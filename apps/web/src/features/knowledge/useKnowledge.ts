import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type { KnowledgeKind, KnowledgeScope, KnowledgeVersionView, KnowledgeView } from '../../lib/types';

export interface KnowledgeFilters {
  q?: string; scope?: KnowledgeScope | ''; kind?: KnowledgeKind | ''; departmentId?: string; projectId?: string; employeeId?: string;
}
export const knowledgeKeys = { all: ['knowledge'] as const, list: (f: KnowledgeFilters) => ['knowledge', 'list', f] as const, versions: (id: string) => ['knowledge', 'versions', id] as const };

export function knowledgeUrl(f: KnowledgeFilters): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  const qs = p.toString();
  return `/api/knowledge${qs ? `?${qs}` : ''}`;
}

export const useKnowledge = (f: KnowledgeFilters) =>
  useQuery({ queryKey: knowledgeKeys.list(f), queryFn: () => api<KnowledgeView[]>('GET', knowledgeUrl(f)) });

export const useVersions = (id: string, enabled: boolean) =>
  useQuery({ queryKey: knowledgeKeys.versions(id), enabled, queryFn: () => api<KnowledgeVersionView[]>('GET', `/api/knowledge/${id}/versions`) });

export interface EntryInput { scope: KnowledgeScope; scopeId?: string | null; kind: KnowledgeKind; title: string; body: string; tags?: string }

export function useKnowledgeMutations() {
  const qc = useQueryClient();
  const done = () => void qc.invalidateQueries({ queryKey: knowledgeKeys.all });
  return {
    create: useMutation({ mutationFn: (b: EntryInput) => api<KnowledgeView>('POST', '/api/knowledge', b), onSuccess: done }),
    update: useMutation({ mutationFn: ({ id, ...b }: { id: string; title?: string; body?: string; tags?: string }) => api<KnowledgeView>('PATCH', `/api/knowledge/${id}`, b), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: string) => api<void>('DELETE', `/api/knowledge/${id}`), onSuccess: done }),
  };
}
