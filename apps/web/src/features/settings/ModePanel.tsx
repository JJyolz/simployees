import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { FlaskConical, Building2, Wand2 } from 'lucide-react';
import { ApiError } from '../../lib/api';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { Panel } from '../../components/ui/panel';
import { switchMode, useMode, type Mode } from '../demo/mode';
import { useWizardProgress } from '../onboarding/useWizard';

const COPY: Record<Mode, { title: string; body: string; confirm: string }> = {
  demo: {
    title: 'Switch to the demo company?',
    body: 'Everything running in your live company stops first: turns end, meetings and workflow runs pause. Your live data stays as it is and comes back when you switch back. The demo company is separate and simulated; no AI runs there.',
    confirm: 'Stop work and open the demo',
  },
  live: {
    title: 'Switch back to your live company?',
    body: 'The demo stops and your live company opens again with its data exactly as you left it. Nothing from the demo comes with you.',
    confirm: 'Open the live company',
  },
};

/** Live/demo switch (with a confirm, because running work stops) and a way back into the setup wizard. */
export function ModePanel() {
  const mode = useMode((s) => s.mode);
  const target: Mode = mode === 'demo' ? 'live' : 'demo';
  const [asking, setAsking] = useState(false);
  const navigate = useNavigate();
  const wizard = useWizardProgress();
  const swap = useMutation({ mutationFn: () => switchMode(target) });
  const copy = COPY[target];
  return (
    <Panel title="Company">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-[60ch] text-small text-ink-2">
          {mode === 'demo'
            ? 'You are looking at the demo company. Its people, tasks and messages are simulated.'
            : 'You are running your live company. Explore a simulated demo company without spending AI credits.'}
        </p>
        <div className="flex flex-wrap gap-3">
          {mode === 'live' ? (
            <Button onClick={() => wizard.mutate({ step: 1, done: false }, { onSuccess: () => navigate('/welcome') })} disabled={wizard.isPending}>
              <Wand2 className="size-4" aria-hidden />
              Open the setup wizard
            </Button>
          ) : null}
          <Button variant="secondary" onClick={() => setAsking(true)}>
            {target === 'demo' ? <FlaskConical className="size-4" aria-hidden /> : <Building2 className="size-4" aria-hidden />}
            {target === 'demo' ? 'Switch to demo' : 'Switch to live'}
          </Button>
        </div>
      </div>
      <Dialog open={asking} onOpenChange={(o) => { if (!swap.isPending) setAsking(o); }}>
        <DialogContent title={copy.title} description={copy.body}>
          {swap.error ? <p role="alert" className="mb-4 rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">{swap.error instanceof ApiError ? swap.error.message : String(swap.error)}</p> : null}
          <div className="flex justify-end gap-3">
            <Button variant="quiet" onClick={() => setAsking(false)} disabled={swap.isPending}>Cancel</Button>
            <Button variant="primary" onClick={() => swap.mutate()} disabled={swap.isPending}>{swap.isPending ? 'Switching…' : copy.confirm}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}
