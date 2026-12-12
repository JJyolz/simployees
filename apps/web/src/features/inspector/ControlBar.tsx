import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, Copy, MessageSquare, Pause, Pencil, Play, RotateCcw, Building2, History } from 'lucide-react';
import { escalations, type SessionStatus } from '@simployees/shared';
import { EscalationConfirm } from '../../components/EscalationConfirm';
import { api, ApiError } from '../../lib/api';
import { keys, useQueued } from '../../lib/queries';
import type { EmployeeView, ProviderInfo } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { toast } from '../../components/ui/toast';
import { hasQueuedWork, StopButton } from '../employees/session';
import { planControls, type ControlId } from './controls';
import { StudioDialog } from '../studio/StudioDialog';
import { DepartmentDialog, EditDialog, RestartDialog } from './EmployeeDialogs';

const ICON: Partial<Record<ControlId, typeof Play>> = {
  assign: ClipboardList, message: MessageSquare, start: Play, pause: Pause, resume_work: Play, resume_session: History, restart: RotateCcw,
  edit: Pencil, duplicate: Copy, department: Building2,
};

type Dlg = 'edit' | 'restart' | 'department' | 'studio' | null;

/** Only the controls this runtime and this state allow; the rest are listed with their reasons. */
export function ControlBar({ employee, status, provider, stale, onMessage, onAssign, onOpenEmployee }: {
  employee: EmployeeView; status: SessionStatus | undefined; provider: ProviderInfo | undefined; stale: boolean;
  onMessage: (id: string) => void; onAssign: (id: string) => void; onOpenEmployee: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [dlg, setDlg] = useState<Dlg>(null);
  const count = useQueued().data?.[employee.id] ?? 0;
  const queued = hasQueuedWork(employee, status, count) ? count : 0;
  const plan = planControls({
    employeeStatus: employee.status, sessionStatus: status, caps: provider?.capabilities, runtime: provider?.label ?? employee.provider, queued, stale,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: keys.employees });
    void qc.invalidateQueries({ queryKey: keys.sessions(employee.id) });
  };
  const run = (path: string, done: string, then?: (r: never) => void) => ({
    mutationFn: () => api('POST', `/api/employees/${employee.id}/${path}`),
    onSuccess: (r: unknown) => { refresh(); toast({ tone: 'ok', title: done }); then?.(r as never); },
    onError: (e: unknown) => toast({ tone: 'error', title: `${employee.name}: that did not work`, detail: e instanceof ApiError ? e.message : String(e) }),
  });
  const start = useMutation(run('activate', `Started ${employee.name}'s session`));
  const resumeSession = useMutation(run('activate', `Resumed ${employee.name}'s session`));
  const pause = useMutation(run('pause', `Paused ${employee.name}`));
  const resumeWork = useMutation(run('resume', `${employee.name} is back at work`));
  // a copy gets the same access, so an above-standard original is confirmed first and sent with the flag
  const copyReasons = escalations(employee);
  const [confirmCopy, setConfirmCopy] = useState(false);
  const duplicate = useMutation({
    ...run('duplicate', `Duplicated ${employee.name}`, (copy: EmployeeView) => onOpenEmployee(copy.id)),
    mutationFn: () => api('POST', `/api/employees/${employee.id}/duplicate`, copyReasons.length ? { confirmEscalation: true } : {}),
  });

  const has = (id: ControlId) => plan.shown.includes(id);
  const btn = (id: ControlId, label: string, onClick: () => void, busy = false) => {
    if (!has(id)) return null;
    const Icon = ICON[id]!;
    return <Button key={id} size="sm" variant="secondary" disabled={busy} onClick={onClick}><Icon className="size-3.5" aria-hidden />{label}</Button>;
  };

  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="Controls" className="flex flex-wrap gap-2">
        {btn('message', 'Message', () => onMessage(employee.id))}
        {btn('assign', 'Assign task', () => onAssign(employee.id))}
        {btn('start', 'Start', () => start.mutate(), start.isPending)}
        {btn('resume_session', 'Resume session', () => resumeSession.mutate(), resumeSession.isPending)}
        {has('stop') ? <StopButton employee={employee} /> : null}
        {btn('restart', 'Restart', () => setDlg('restart'))}
        {btn('pause', 'Pause', () => pause.mutate(), pause.isPending)}
        {btn('resume_work', 'Resume work', () => resumeWork.mutate(), resumeWork.isPending)}
        {btn('edit', 'Edit', () => setDlg('edit'))}
        {btn('department', 'Change department', () => setDlg('department'))}
        {btn('duplicate', 'Duplicate', () => (copyReasons.length ? setConfirmCopy(true) : duplicate.mutate()), duplicate.isPending)}
      </div>
      {plan.hidden.length ? (
        <details className="text-small text-muted">
          <summary className="w-fit cursor-pointer rounded-sm hover:text-ink-2">Why can't I… ({plan.hidden.length})</summary>
          <ul aria-label="Controls that are not available" className="mt-2 flex flex-col gap-1.5">
            {plan.hidden.map((h) => (
              <li key={h.id}><span className="font-medium text-ink-2">{h.label}</span><span className="text-muted"> — {h.reason}</span></li>
            ))}
          </ul>
        </details>
      ) : null}
      <EditDialog employee={employee} open={dlg === 'edit'} onOpenChange={(o) => setDlg(o ? 'edit' : null)} onOpenStudio={() => setDlg('studio')} />
      <StudioDialog employee={employee} open={dlg === 'studio'} onOpenChange={(o) => setDlg(o ? 'studio' : null)} onOpenEmployee={onOpenEmployee} />
      <EscalationConfirm reasons={confirmCopy ? copyReasons : null} who={`the copy of ${employee.name}`} confirmLabel="Confirm and duplicate"
        busy={duplicate.isPending} onCancel={() => setConfirmCopy(false)} onConfirm={() => { setConfirmCopy(false); duplicate.mutate(); }} />
      <RestartDialog employee={employee} open={dlg === 'restart'} onOpenChange={(o) => setDlg(o ? 'restart' : null)} />
      <DepartmentDialog employee={employee} open={dlg === 'department'} onOpenChange={(o) => setDlg(o ? 'department' : null)} />
    </div>
  );
}
