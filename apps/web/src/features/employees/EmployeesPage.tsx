import { useState } from 'react';
import { ClipboardList, MessageSquare, SlidersHorizontal, Users } from 'lucide-react';
import { useEmployees, useQueued } from '../../lib/queries';
import { useEvents } from '../../lib/store';
import { ActivityPill } from '../../components/ActivityPill';
import { PageHeader } from '../../components/PageHeader';
import { ProviderBadge } from '../../components/ProviderBadge';
import { SIMULATED_PROVIDERS, SimulatedBadge } from '../../components/SimulatedBadge';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { Panel } from '../../components/ui/panel';
import { ActivityFeed } from '../activity/ActivityFeed';
import { ApprovalsPanel } from '../approvals/ApprovalsPanel';
import { useInspector } from '../inspector/InspectorProvider';
import { SendMessageDialog } from '../messages/SendMessageDialog';
import { StudioDialog } from '../studio/StudioDialog';
import { AssignTaskDialog } from '../tasks/AssignTaskDialog';
import { hasQueuedWork, isRunning, SESSION_LABEL, StopButton, useLiveSessions, WORK_LABEL } from './session';

const TH = 'px-4 py-3 text-left text-label font-medium text-muted';
const TD = 'px-4 py-3 align-middle';

type Open = { kind: 'assign' | 'message' | 'studio'; employeeId: string } | null;

export function EmployeesPage() {
  const employees = useEmployees();
  const list = employees.data ?? [];
  const live = useLiveSessions(list.map((e) => e.id));
  const stale = useEvents((s) => s.stale);
  const queued = useQueued().data ?? {};
  const inspector = useInspector();
  const [open, setOpen] = useState<Open>(null);
  const close = (o: boolean) => { if (!o) setOpen(null); };

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader
        title="Employees"
        lead={list.length ? `${list.length} on the payroll. Each one is its own agent session; none runs until you give it work.` : undefined}
      />
      {employees.isLoading ? <p className="text-small text-muted">Loading employees…</p>
        : employees.isError ? <p role="alert" className="text-small text-danger">Could not load employees: {(employees.error as Error).message}</p>
        : list.length === 0 ? (
          <EmptyState icon={Users} title="No employees yet">
            Use <strong className="font-medium text-ink">Hire Agent</strong> at the top to add your first one. It takes a name, a role and a model.
          </EmptyState>
        ) : (
          <>
            <div className="relative overflow-x-auto rounded-md border border-line bg-surface">
              <table className="w-full min-w-[1130px] table-fixed border-collapse">
                {/* fixed widths: a long name or model wraps inside its column and never pushes the others around */}
                <colgroup>
                  <col className="w-[200px]" /><col className="w-[130px]" /><col className="w-[210px]" /><col className="w-[120px]" /><col className="w-[140px]" /><col />
                </colgroup>
                <thead className="border-b border-line">
                  <tr>
                    <th scope="col" className={TH}>Name</th>
                    <th scope="col" className={TH}>Department</th>
                    <th scope="col" className={TH}>Model</th>
                    <th scope="col" className={TH}>Session</th>
                    <th scope="col" className={TH}>Activity</th>
                    <th scope="col" className={TH}><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((e, i) => {
                    const { status, activity } = live[i]!;
                    // F4: work waiting for a free slot reads "Queued", not Idle
                    const isQueued = hasQueuedWork(e, status, queued[e.id]);
                    return (
                      <tr key={e.id} className="row-hover border-b border-line last:border-b-0">
                        <td className={TD}>
                          <div className="flex max-w-full flex-col items-start gap-0.5">
                            <span className="flex items-center gap-2">
                              <button type="button" aria-label={`Open ${e.name}`} onClick={() => inspector.open(e.id)}
                                className="rounded-sm text-body font-medium text-ink underline-offset-4 hover:underline">{e.name}</button>
                              {SIMULATED_PROVIDERS.includes(e.provider) ? <SimulatedBadge /> : null}
                            </span>
                            <span className="max-w-full truncate text-small text-muted" title={e.role}>{e.title || e.role}</span>
                          </div>
                        </td>
                        <td className={`${TD} text-small text-ink-2`}>{e.departmentName ?? 'Unassigned'}</td>
                        <td className={TD}><ProviderBadge provider={e.provider} model={e.model} stacked /></td>
                        <td className={`${TD} text-small text-ink-2`}>
                          {stale ? 'Unknown' : e.workState ? (
                            <span className="flex flex-col">
                              <span>{WORK_LABEL[e.workState.state]}</span>
                              {e.workState.state !== 'idle' && e.workState.reason ? <span className="max-w-[260px] text-label text-muted">{e.workState.reason}{e.workState.next ? ` ${e.workState.next}` : ''}</span> : null}
                            </span>
                          ) : isQueued ? 'Queued' : status ? SESSION_LABEL[status] : 'Not started'}
                        </td>
                        <td className={TD}>{stale ? <span className="text-small text-muted">Unknown, reconnecting…</span> : <ActivityPill activity={activity} queued={isQueued} />}</td>
                        <td className={`${TD} text-right`}>
                          <div className="flex items-center justify-end gap-1">
                            <Button size="sm" variant="quiet" aria-label={`Message ${e.name}`} onClick={() => setOpen({ kind: 'message', employeeId: e.id })}>
                              <MessageSquare className="size-3.5" aria-hidden />Message
                            </Button>
                            <Button size="sm" variant="quiet" aria-label={`Assign a task to ${e.name}`} onClick={() => setOpen({ kind: 'assign', employeeId: e.id })}>
                              <ClipboardList className="size-3.5" aria-hidden />Assign
                            </Button>
                            <Button size="sm" variant="quiet" aria-label={`Studio for ${e.name}`} onClick={() => setOpen({ kind: 'studio', employeeId: e.id })}>
                              <SlidersHorizontal className="size-3.5" aria-hidden />Studio
                            </Button>
                            {/* the Stop slot is always there, so the other buttons line up from row to row */}
                            <span data-slot="stop" className="inline-flex w-[72px] justify-end">
                              {!stale && (isRunning(status) || isQueued) ? <StopButton employee={e} /> : null}
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-8 grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
              <Panel title="Live activity">
                <div className="max-h-[560px] overflow-y-auto pr-1">
                  <ActivityFeed />
                </div>
              </Panel>
              <Panel title="Needs your decision">
                <ApprovalsPanel />
              </Panel>
            </div>
          </>
        )}
      <AssignTaskDialog open={open?.kind === 'assign'} onOpenChange={close} employeeId={open?.kind === 'assign' ? open.employeeId : undefined} />
      {open?.kind === 'studio' && list.find((e) => e.id === open.employeeId) ? (
        <StudioDialog employee={list.find((e) => e.id === open.employeeId)!} open onOpenChange={close} onOpenEmployee={(id) => inspector.open(id)} />
      ) : null}
      <SendMessageDialog open={open?.kind === 'message'} onOpenChange={close} recipientId={open?.kind === 'message' ? open.employeeId : undefined} />
    </div>
  );
}
