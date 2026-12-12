import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { Square } from 'lucide-react';
import type { Activity, SessionStatus } from '@simployees/shared';
import { api, ApiError } from '../../lib/api';
import { keys } from '../../lib/queries';
import { useEvents } from '../../lib/store';
import type { EmployeeView, SessionView } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { toast } from '../../components/ui/toast';

export const SESSION_LABEL: Record<SessionStatus, string> = {
  idle: 'Idle', running: 'Running', waiting_approval: 'Waiting for approval', stopped: 'Stopped', failed: 'Failed', disconnected: 'Disconnected',
};
/** P0 item 2: labels for the server's one work state (newer servers send it with every employee). */
export const WORK_LABEL: Record<NonNullable<EmployeeView['workState']>['state'], string> = {
  idle: 'Idle', running: 'Running', queued: 'Queued', blocked: 'Blocked', stopped: 'Stopped', failed: 'Failed',
  recovering: 'Recovering after a restart', paused: 'Paused', offline: 'Not started', archived: 'Archived',
};
export const isRunning = (s: SessionStatus | undefined) => s === 'running' || s === 'waiting_approval';

export const hasQueuedWork = (employee: EmployeeView, status: SessionStatus | undefined, count = 0) =>
  count > 0 && employee.status === 'active' && status !== 'stopped' && !isRunning(status);

/** Live session status and activity per employee: socket events first, else the latest session row. */
export function useLiveSessions(ids: string[]): { status?: SessionStatus; activity: Activity }[] {
  const sessions = useQueries({
    queries: ids.map((id) => ({ queryKey: keys.sessions(id), queryFn: () => api<SessionView[]>('GET', `/api/employees/${id}/sessions`) })),
  });
  const liveActivity = useEvents((s) => s.activityByEmployee);
  const liveStatus = useEvents((s) => s.sessionStatusByEmployee);
  return ids.map((id, i) => {
    const latest = sessions[i]?.data?.[0];
    return { status: liveStatus[id] ?? latest?.status, activity: liveActivity[id] ?? latest?.activity ?? 'idle' };
  });
}

export function StopButton({ employee }: { employee: EmployeeView }) {
  const qc = useQueryClient();
  const stop = useMutation({
    mutationFn: () => api('POST', `/api/employees/${employee.id}/stop`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: keys.sessions(employee.id) }); void qc.invalidateQueries({ queryKey: keys.queued }); toast({ tone: 'ok', title: `Stopped ${employee.name}` }); },
    onError: (e) => toast({ tone: 'error', title: `Could not stop ${employee.name}`, detail: e instanceof ApiError ? e.message : String(e) }),
  });
  return (
    <Button size="sm" variant="danger" disabled={stop.isPending} onClick={() => stop.mutate()} aria-label={`Stop ${employee.name}`}>
      <Square className="size-3" aria-hidden />Stop
    </Button>
  );
}
