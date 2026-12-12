import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { OctagonX } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { toast } from './ui/toast';

/** The visible stop-all control: halts every running and queued turn after a confirm. */
export function StopAllButton() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const stop = useMutation({
    mutationFn: () => api<{ stopped: number }>('POST', '/api/stop-all'),
    onSuccess: (r) => {
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ['sessions'] });
      toast({ tone: 'ok', title: r.stopped ? `Stopped ${r.stopped} agent${r.stopped === 1 ? '' : 's'}` : 'Nothing was running', detail: 'Queued work was cancelled too.' });
    },
    onError: (e) => toast({ tone: 'error', title: 'Stop all failed', detail: e instanceof ApiError ? e.message : String(e) }),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="danger" onClick={() => setOpen(true)}>
        <OctagonX className="size-4" aria-hidden />
        <span className="max-[899px]:sr-only">Stop all</span>
      </Button>
      <DialogContent title="Stop every agent?" description="Every running turn is stopped and queued work is cancelled. Employees keep their history and can be started again.">
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setOpen(false)}>Keep running</Button>
          <Button variant="danger" disabled={stop.isPending} onClick={() => stop.mutate()}>
            {stop.isPending ? 'Stopping…' : 'Stop every agent'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
