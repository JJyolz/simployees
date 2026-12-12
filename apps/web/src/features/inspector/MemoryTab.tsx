import { useState } from 'react';
import { Button } from '../../components/ui/button';
import type { EmployeeView } from '../../lib/types';
import { useKnowledge, useKnowledgeMutations } from '../knowledge/useKnowledge';
import { Empty, time } from './ui';

/** The employee's private memory: what they chose to remember. Read-only here, except the CEO can delete a note. */
export function MemoryTab({ employee }: { employee: EmployeeView }) {
  const notes = useKnowledge({ scope: 'employee', employeeId: employee.id, kind: 'memory' });
  const { remove } = useKnowledgeMutations();
  const [confirm, setConfirm] = useState<string | null>(null);
  const list = notes.data ?? [];
  if (notes.isLoading) return <Empty>Loading…</Empty>;
  if (!list.length) return <Empty>{employee.name} has not saved any memory yet. Only they can add to it, with the remember tool.</Empty>;
  return (
    <ul aria-label="Memory" className="flex flex-col gap-2">
      {list.map((m) => (
        <li key={m.id} className="flex flex-col gap-1 rounded-sm bg-bg-sunken px-3 py-2.5">
          <span className="flex items-baseline gap-2 text-label font-medium text-ink-2">
            Written by {employee.name}<time dateTime={m.createdAt} className="ml-auto font-mono font-normal text-muted">{time(m.createdAt)}</time>
          </span>
          <span className="text-small font-medium text-ink">{m.title}</span>
          <span className="whitespace-pre-wrap break-words text-small text-ink-2">{m.body}</span>
          <span className="mt-1 self-end">
            {confirm === m.id
              ? <Button size="sm" variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(m.id, { onSuccess: () => setConfirm(null) })}>Confirm delete</Button>
              : <Button size="sm" variant="quiet" aria-label={`Delete ${m.title}`} onClick={() => setConfirm(m.id)}>Delete</Button>}
          </span>
        </li>
      ))}
    </ul>
  );
}
