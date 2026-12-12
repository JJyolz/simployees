import { MorningReport } from './MorningReport';
import { Evidence } from '../projects/Deliverables';
import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Inbox, ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router';
import { SheetContent } from '../../components/ui/sheet';
import { Button } from '../../components/ui/button';
import { usePendingApprovals, useTasks, useNames } from '../../lib/queries';
import { useEvents } from '../../lib/store';
import { ApprovalsPanel } from '../approvals/ApprovalsPanel';
import { ActivityFeed } from '../activity/ActivityFeed';
import { useInspector } from '../inspector/InspectorProvider';
import { STATUS_LABEL } from '../projects/useProjects';

export function CeoInbox() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState('Decisions');
  const approvals = usePendingApprovals();
  const tasks = useTasks();
  const name = useNames();
  const inspector = useInspector();
  const stale = useEvents(s => s.stale);
  const decisions = (approvals.data?.length ?? 0) + (tasks.data ?? []).filter(t => t.status === 'awaiting_approval').length;
  const alerts = (tasks.data ?? []).filter(t => t.status === 'failed' || t.status === 'blocked');
  const count = decisions + alerts.length;
  const offline = stale || approvals.isError || tasks.isError;
  return (
    <Dialog.Root open={open} onOpenChange={v => { setOpen(v); if (v) setView(decisions ? 'Decisions' : alerts.length ? 'Alerts' : 'Activity'); }}>
      <Dialog.Trigger asChild>
        <Button aria-label="CEO inbox" title="CEO inbox" className="relative">
          <Inbox className="size-4" aria-hidden />
          <span className="max-[1399px]:hidden">Inbox</span>
          <span role="status" className="sr-only">{offline ? 'Inbox updates unavailable' : count === 1 ? 'One item needs attention' : count + ' items need attention'}</span>
          {(count > 0 || offline) && <span className="rounded-full bg-action px-1.5 text-label font-semibold text-action-ink">{offline ? '!' : count}</span>}
        </Button>
      </Dialog.Trigger>
      <SheetContent title="CEO inbox" description="Review requests, unblock work and follow the team.">
        <div className="flex flex-wrap gap-1 border-b border-line px-4 py-3" role="group" aria-label="Inbox view">
          {['Decisions', 'Alerts', 'Activity', 'Report'].map(label => <button key={label} aria-pressed={view === label}
            className="rounded-md px-3 py-2 text-small text-ink-2 hover:bg-surface-2 aria-pressed:bg-surface-2 aria-pressed:text-action"
            onClick={() => setView(label)}>{label}{label === 'Decisions' ? ' · ' + decisions : label === 'Alerts' ? ' · ' + alerts.length : ''}</button>)}
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-6">
          {offline && <p role="alert" className="mb-4 text-small text-danger">Updates unavailable. These items may be out of date.</p>}
          {view === 'Report' ? <MorningReport close={() => setOpen(false)} decisions={() => setView('Decisions')} /> : view === 'Decisions' ? <ApprovalsPanel /> : view === 'Activity' ? <ActivityFeed onInspect={() => setOpen(false)} /> :
            <div className="space-y-3">
              {!alerts.length && !offline && <p className="text-small text-muted">No blocked or failed tasks.</p>}
              {alerts.map(t => <article key={t.id} className="space-y-2 rounded-md border border-line bg-bg-sunken p-4">
                <p className="text-label font-medium text-danger">{STATUS_LABEL[t.status]} · {t.priority} priority</p>
                <h3 className="text-h3">{t.title}</h3>
                <Evidence id={t.id} compact />
                <p className="line-clamp-3 text-small text-ink-2">{t.description}</p>
                <div className="flex flex-wrap items-center gap-3">
                  {t.projectId && <Link className="text-small underline" to={'/deliverables?task=' + t.id} onClick={() => setOpen(false)}>Task details</Link>}
                  {t.assigneeId && <Button size="sm" onClick={() => { setOpen(false); inspector.open(t.assigneeId!); }}>Inspect {name(t.assigneeId)}</Button>}
                  <Link className="inline-flex items-center gap-1 text-small text-action" to={t.projectId ? '/projects/' + t.projectId : '/deliverables?task=' + t.id} onClick={() => setOpen(false)}>
                    {t.projectId ? 'Open project' : 'Review task'} <ArrowUpRight className="size-4" />
                  </Link>
                </div>
              </article>)}
            </div>}
        </div>
      </SheetContent>
    </Dialog.Root>
  );
}
