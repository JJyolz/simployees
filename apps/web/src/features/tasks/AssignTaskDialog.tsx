import { useEffect, useId, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { keys, useEmployees } from '../../lib/queries';
import type { TaskView } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Input, Select, Textarea } from '../../components/ui/field';
import { toast } from '../../components/ui/toast';

/** The CEO creates a task and puts it on one employee, which starts their turn. With a project: only its members. */
export function AssignTaskDialog({ open, onOpenChange, employeeId, projectId, memberIds }: {
  open: boolean; onOpenChange: (open: boolean) => void; employeeId?: string; projectId?: string; memberIds?: string[];
}) {
  const id = useId();
  const qc = useQueryClient();
  const employees = useEmployees();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignee, setAssignee] = useState(employeeId ?? '');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) setAssignee(employeeId ?? ''); }, [open, employeeId]);

  const create = useMutation({
    mutationFn: () => api<TaskView>('POST', '/api/tasks', {
      title: title.trim(), ...(description.trim() ? { description: description.trim() } : {}), assigneeId: assignee,
      ...(projectId ? { projectId } : {}),
    }),
    onSuccess: (t) => {
      void qc.invalidateQueries({ queryKey: keys.tasks });
      const who = employees.data?.find((e) => e.id === assignee)?.name ?? 'the employee';
      toast({ tone: 'ok', title: `Assigned "${t.title}" to ${who}`, detail: 'Their turn starts now. You approve the result.' });
      setTitle(''); setDescription(''); setError(null);
      onOpenChange(false);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : String(e)),
  });

  const ready = title.trim() !== '' && assignee !== '';
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (ready && !create.isPending) create.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Assign a task" description="The employee starts at once. The task is complete only when you approve it.">
        <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
          <Field id={`${id}-title`} label="Title">
            <Input id={`${id}-title`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoComplete="off" placeholder="Write the launch checklist" required />
          </Field>
          <Field id={`${id}-desc`} label="Details" hint="Optional. What done looks like.">
            <Textarea id={`${id}-desc`} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={8000} aria-describedby={`${id}-desc-hint`} />
          </Field>
          <Field id={`${id}-who`} label="Assign to">
            <Select id={`${id}-who`} value={assignee} onChange={(e) => setAssignee(e.target.value)} required>
              <option value="" disabled>Choose an employee</option>
              {(employees.data ?? []).filter((e) => !memberIds || memberIds.includes(e.id)).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </Select>
          </Field>
          {error ? <p role="alert" className="rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">{error}</p> : null}
          <div className="flex justify-end border-t border-line pt-5">
            <Button type="submit" variant="primary" disabled={!ready || create.isPending}>{create.isPending ? 'Assigning…' : 'Assign task'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
