import { useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { keys } from '../../lib/queries';
import { toast } from '../../components/ui/toast';

const why = (e: unknown) => (e instanceof ApiError && e.status === 409 ? 'It was already decided, or it expired.' : e instanceof Error ? e.message : String(e));

/** One request per id at a time: a double click sends one decision. */
function useOnce<V extends { id: string }>(mutate: (v: V, o: { onSettled: () => void }) => void) {
  const inFlight = useRef(new Set<string>());
  return (v: V) => {
    if (inFlight.current.has(v.id)) return;
    inFlight.current.add(v.id);
    mutate(v, { onSettled: () => inFlight.current.delete(v.id) });
  };
}

/** CEO decision on a tool approval. The list refetches either way (a 409 means someone already decided). */
export function useApprovalDecision() {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: ({ id, decision, note }: { id: string; decision: 'approve' | 'deny'; note?: string }) =>
      api<{ merge?: { ok: boolean; note: string } }>('POST', `/api/approvals/${id}`, note?.trim() ? { decision, note: note.trim() } : { decision }),
    // an approved merge request runs the merge at once; say what happened
    onSuccess: (r) => {
      if (r?.merge) toast(r.merge.ok ? { tone: 'ok', title: 'Merged', detail: r.merge.note } : { tone: 'error', title: 'Merge not done', detail: r.merge.note });
    },
    onError: (e) => toast({ tone: 'error', title: 'Could not record the decision', detail: why(e) }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.approvals });
      void qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });
  return { decide: useOnce(m.mutate), isPending: m.isPending };
}

/** CEO approves (completes) or sends back a task that is awaiting approval. */
export function useTaskDecision() {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'approve' | 'reject' }) => api('POST', `/api/tasks/${id}/${decision}`, {}),
    onError: (e) => toast({ tone: 'error', title: 'Could not record the decision', detail: e.message }),
    onSettled: (_, __, { id }) => {
      void qc.invalidateQueries({ queryKey: ['task', id] });
      return qc.invalidateQueries({ queryKey: keys.tasks });
    },
  });
  return { decide: useOnce(m.mutate), isPending: m.isPending };
}
