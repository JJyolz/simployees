import { useContext, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/field';
import { api } from '../../lib/api';
import { ServerContracts } from '../../lib/contracts';
import { keys, useNames } from '../../lib/queries';
import type { TaskView } from '../../lib/types';
import { useMode } from '../demo/mode';

interface Receipt { status: 'queued' | 'already_queued'; employeeId: string }

export function TaskActions({ task }: { task: TaskView }) {
  const demo = useMode(s => s.mode === 'demo') || task.simulated;
  const supported = useContext(ServerContracts).nudge;
  const name = useNames();
  const qc = useQueryClient();
  const [note, write] = useState('');
  const [requestId, setId] = useState(() => crypto.randomUUID());
  const sending = useRef(false);
  const reminder = useMutation({
    onError: () => { sending.current = false; },
    mutationFn: () => api<Receipt>('POST', '/api/tasks/' + task.id + '/nudge', { note: note.trim(), requestId }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.queued }),
  });
  const correction = useMutation({
    mutationFn: () => api('POST', '/api/tasks/' + task.id + '/reject', { note: note.trim() }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.tasks });
      void qc.invalidateQueries({ queryKey: ['task', task.id] });
    },
  });
  const canReturn = ['awaiting_approval','in_review'].includes(task.status);
  const recipient = task.status === 'in_review' ? task.reviewerId : task.assigneeId;
  const canRemind = recipient && ['assigned','in_progress','waiting','in_review'].includes(task.status);
  const busy = reminder.isPending || correction.isPending;
  if (correction.isSuccess) return <p role="status">Sent back for corrections.</p>;
  return <div className="space-y-2 border-t border-line pt-3 text-small">
    {canRemind && (!supported || demo) && <p className="text-muted">Task reminders unavailable {demo ? 'in demo' : 'on this connection'}.</p>}
    {(canReturn || (canRemind && supported && !demo)) && <>
      {canRemind && supported && !demo && <p>Reminder goes to {name(recipient)}{task.status === 'in_review' ? ' for review' : ''}.</p>}
      <Textarea aria-label="Task note" placeholder="What should change or be checked?" maxLength={2000} value={note} disabled={busy}
        onChange={e => {
          if (!reminder.isIdle && e.target.value.trim() !== note.trim()) {
            sending.current = false;
            setId(crypto.randomUUID());
            reminder.reset();
          }
          write(e.target.value);
          correction.reset();
        }} />
      <div className="flex flex-wrap gap-2">
        {canReturn && <Button size="sm" disabled={busy || !note.trim()} onClick={() => correction.mutate()}>Send back for corrections</Button>}
        {canRemind && supported && !demo && <Button size="sm" disabled={busy || reminder.isSuccess || !note.trim()} onClick={() => {
          if (sending.current) return;
          sending.current = true;
          reminder.mutate();
        }}>Remind about this task</Button>}
      </div>
      {reminder.data && <p role="status">{reminder.data.status === 'already_queued' ? 'Already queued' : 'Reminder queued'} · {name(reminder.data.employeeId)}</p>}
      {(correction.error || reminder.error) && <p role="alert">{(correction.error ?? reminder.error)?.message}</p>}
    </>}
    {!canReturn && <p className="text-ink-2">For corrections, use Plan objective in Projects to assign a follow-up.</p>}
  </div>;
}
