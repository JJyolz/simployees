import { useEffect, useId, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useEmployees } from '../../lib/queries';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Field, Select, Textarea } from '../../components/ui/field';
import { toast } from '../../components/ui/toast';

/** A CEO message to one employee. It lands in their inbox and starts a turn unless they are manual or paused. */
export function SendMessageDialog({ open, onOpenChange, recipientId }: { open: boolean; onOpenChange: (open: boolean) => void; recipientId?: string }) {
  const id = useId();
  const employees = useEmployees();
  const [to, setTo] = useState(recipientId ?? '');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) setTo(recipientId ?? ''); }, [open, recipientId]);

  const send = useMutation({
    mutationFn: () => api('POST', '/api/messages', { recipientId: to, body: body.trim() }),
    onSuccess: () => {
      const who = employees.data?.find((e) => e.id === to)?.name ?? 'the employee';
      toast({ tone: 'ok', title: `Message sent to ${who}` });
      setBody(''); setError(null);
      onOpenChange(false);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : String(e)),
  });

  const ready = to !== '' && body.trim() !== '';
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (ready && !send.isPending) send.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Send a message" description="It goes to their inbox. They read it on their next turn.">
        <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
          <Field id={`${id}-to`} label="To">
            <Select id={`${id}-to`} value={to} onChange={(e) => setTo(e.target.value)} required>
              <option value="" disabled>Choose an employee</option>
              {(employees.data ?? []).map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </Select>
          </Field>
          <Field id={`${id}-body`} label="Message">
            <Textarea id={`${id}-body`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={8000} required
              placeholder="Ask Ben for the release notes by message." />
          </Field>
          {error ? <p role="alert" className="rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">{error}</p> : null}
          <div className="flex justify-end border-t border-line pt-5">
            <Button type="submit" variant="primary" disabled={!ready || send.isPending}>{send.isPending ? 'Sending…' : 'Send message'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
