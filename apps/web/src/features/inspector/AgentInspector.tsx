import first from '../../office/team-a.png';
import second from '../../office/team-b.png';
import { readStudio, studioKey } from '../../office/studio';
import { useState } from 'react';
import { useBootstrap, useEmployees, useProviders, useQueued } from '../../lib/queries';
import { useEvents } from '../../lib/store';
import { ActivityPill } from '../../components/ActivityPill';
import { ProviderBadge } from '../../components/ProviderBadge';
import { SIMULATED_PROVIDERS, SimulatedBadge } from '../../components/SimulatedBadge';
import { Dialog } from '../../components/ui/dialog';
import { SheetContent } from '../../components/ui/sheet';
import { hasQueuedWork, SESSION_LABEL, useLiveSessions } from '../employees/session';
import { ControlBar } from './ControlBar';
import { LiveTab } from './LiveTab';
import { MemoryTab } from './MemoryTab';
import { ErrorsTab, MetricsTab, UsageTab } from './NumberTabs';
import { PermissionsTab, ProfileTab } from './ProfileTabs';
import { Tabs, type TabDef } from './Tabs';
import { useEmployeeTasks, FilesTab, HistoryTab, InboxTab, TasksTab } from './WorkTabs';
import { Empty } from './ui';
import type { EmployeeView } from '../../lib/types';

const TABS: TabDef[] = [
  { id: 'profile', label: 'Profile' }, { id: 'live', label: 'Live' }, { id: 'inbox', label: 'Inbox' }, { id: 'history', label: 'History' },
  { id: 'tasks', label: 'Tasks' }, { id: 'files', label: 'Files' }, { id: 'memory', label: 'Memory' }, { id: 'permissions', label: 'Permissions' },
  { id: 'usage', label: 'Usage' }, { id: 'errors', label: 'Errors' }, { id: 'metrics', label: 'Metrics' },
];

/** The agent inspector: one employee's real session, tasks, activity, configuration and history, in a side sheet. */
export function AgentInspector({ employeeId, onOpenChange, onMessage, onAssign, onOpenEmployee = () => {} }: {
  employeeId: string | null; onOpenChange: (open: boolean) => void; onMessage: (id: string) => void; onAssign: (id: string) => void;
  onOpenEmployee?: (id: string) => void;
}) {
  const employee = (useEmployees().data ?? []).find((e) => e.id === employeeId);
  return (
    <Dialog open={!!employeeId} onOpenChange={onOpenChange}>
      {employeeId ? (
        <SheetContent title={employee?.name ?? 'Employee'} description={employee ? employee.title || employee.role : undefined}>
          {employee ? <Body key={employee.id} employee={employee} onMessage={onMessage} onAssign={onAssign} onOpenEmployee={onOpenEmployee} />
            : <div className="p-6"><Empty>This employee was not found. They may have been removed; close this and pick someone else.</Empty></div>}
        </SheetContent>
      ) : null}
    </Dialog>
  );
}

function Body({ employee, onMessage, onAssign, onOpenEmployee }: {
  employee: EmployeeView; onMessage: (id: string) => void; onAssign: (id: string) => void; onOpenEmployee: (id: string) => void;
}) {
  const boot = useBootstrap();
  const team = (useEmployees().data ?? []).filter(p => p.status !== 'archived')
    .sort((a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
  const portrait = readStudio(studioKey(boot.data)).members?.[employee.id]?.character ?? Math.max(0, team.findIndex(p => p.id === employee.id)) % 8;
  const tasks = useEmployeeTasks(employee.id);
  const done = tasks.filter(t => t.status === 'completed').length;
  const open = tasks.filter(t => !['completed', 'cancelled', 'failed'].includes(t.status)).length;
  const [tab, setTab] = useState('profile');
  const stale = useEvents((s) => s.stale);
  const [live] = useLiveSessions([employee.id]);
  const isQueued = hasQueuedWork(employee, live?.status, useQueued().data?.[employee.id]);
  const provider = (useProviders().data ?? []).find((p) => p.id === employee.provider);
  return (
    <>
      <div className="flex flex-col gap-4 border-b border-line px-6 py-4">
        <div className="flex flex-wrap items-center gap-4 rounded-lg border border-line bg-bg-sunken px-4 py-2">
          <span aria-hidden className="h-[86px] w-[80px] shrink-0" style={{
            backgroundImage: 'url(' + (portrait % 2 ? second : first) + ')', backgroundSize: '384px 256px',
            backgroundPosition: '-' + (8 + Math.floor(portrait / 2) * 96) + 'px 0',
          }} />
          <div className="min-w-0 flex-1">
            <p className="text-label text-muted">Department</p>
            <p className="truncate text-h3">{employee.departmentName ?? 'Unassigned'}</p>
          </div>
          <button onClick={() => setTab('tasks')} className="rounded-md p-2 text-left text-small hover:bg-surface-2">
            <span className="block font-medium text-ink">{open} open tasks</span>
            <span className="text-muted">{done} completed</span>
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-small text-ink-2">
          <ProviderBadge provider={employee.provider} model={employee.model} />
          {SIMULATED_PROVIDERS.includes(employee.provider) ? <SimulatedBadge /> : null}
          <span>Employee: {employee.status === 'active' ? 'Active' : employee.status === 'paused' ? 'Paused' : 'Archived'}</span>
          <span>Session: {stale ? 'Unknown' : isQueued ? 'Queued' : live?.status ? SESSION_LABEL[live.status] : 'Not started'}</span>
          {stale || !live ? null : <ActivityPill activity={live.activity} queued={isQueued} />}
        </div>
        <ControlBar employee={employee} status={stale ? undefined : live?.status} provider={provider} stale={stale}
          onMessage={onMessage} onAssign={onAssign} onOpenEmployee={onOpenEmployee} />
      </div>
      <Tabs tabs={TABS} active={tab} onChange={setTab}>
        {tab === 'profile' ? <ProfileTab employee={employee} provider={provider} />
          : tab === 'live' ? <LiveTab employeeId={employee.id} />
          : tab === 'inbox' ? <InboxTab employee={employee} />
          : tab === 'history' ? <HistoryTab employee={employee} />
          : tab === 'tasks' ? <TasksTab employee={employee} />
          : tab === 'files' ? <FilesTab employee={employee} />
          : tab === 'memory' ? <MemoryTab employee={employee} />
          : tab === 'permissions' ? <PermissionsTab employee={employee} />
          : tab === 'usage' ? <UsageTab employee={employee} provider={provider} />
          : tab === 'errors' ? <ErrorsTab employee={employee} />
          : <MetricsTab employee={employee} />}
      </Tabs>
    </>
  );
}
