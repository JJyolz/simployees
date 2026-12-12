import { CeoInbox } from '../features/command/CeoInbox';
import { useEffect } from 'react';
import { Navigate, Outlet } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { connectEvents } from '../lib/ws';
import { refresh } from '../lib/refresh';
import { contractsFor, ServerContracts } from '../lib/contracts';
import { keys, useBootstrap, useProviders } from '../lib/queries';
import { ApprovalToasts } from '../features/approvals/ApprovalToast';
import { handleCommsEvent } from '../features/comms/live';
import { InspectorProvider } from '../features/inspector/InspectorProvider';
import { DemoBanner } from '../features/demo/DemoBanner';
import { useMode } from '../features/demo/mode';
import { useWizard } from '../features/onboarding/useWizard';
import { meetingKeys } from '../features/meetings/useMeetings';
import { workflowKeys } from '../features/workflows/useWorkflows';
import { statsKeys } from '../features/command/useStats';
import { CommandPalette } from './CommandPalette';
import { Nav } from './Nav';
import { TopBar } from './TopBar';
import { Toaster } from './ui/toast';

function ServerDown() {
  return (
    <div role="alert" className="border-b border-[rgb(242_109_109/0.35)] bg-danger-soft px-6 py-2 text-small text-danger">
      Cannot reach the Simployees server. Start it with <code className="font-mono">npm run dev</code>, then reload this page.
    </div>
  );
}

export function AppShell() {
  const qc = useQueryClient();
  const boot = useBootstrap();
  const wizard = useWizard();
  const mode = boot.data?.mode ?? 'live';
  // An old server may still be running after a web rebuild. Its runtime predates billing caps.
  const providers = useProviders();
  const currentRuntime = !!providers.data?.some(p => p.capabilities.billing === 'per_turn_cap');
  useEffect(() => useMode.getState().setMode(mode), [mode]);
  useEffect(() => connectEvents((e) => {
    handleCommsEvent(qc, e);
    // employee rows carry the server's work state, which sessions, approvals and limits change
    if (/^(employee|department|org|session|approval)\./.test(e.type) || e.type === 'limits.hit') {
      refresh(qc, keys.employees);
      refresh(qc, keys.bootstrap);
    }
    if (/^(session|turn|task)\./.test(e.type) || e.type === 'message.created') refresh(qc, keys.queued);
    if (e.type.startsWith('session.') && e.employeeId) refresh(qc, keys.sessions(e.employeeId));
    if (/^(employee|session|task|approval|meeting)\./.test(e.type)) refresh(qc, statsKeys.all);
    if (e.type.startsWith('approval.')) refresh(qc, keys.approvals);
    if (e.type.startsWith('task.')) refresh(qc, keys.tasks);
    if (e.type.startsWith('task.') || e.type === 'git.merged' || e.type === 'approval.resolved' || e.type === 'turn.ended') refresh(qc, ['task']);
    if (e.type.startsWith('task.') || e.type.startsWith('approval.') || e.type === 'git.merged') refresh(qc, ['projects']);
    if (e.type === 'message.created') refresh(qc, ['inbox']);
    if (e.type.startsWith('meeting.')) refresh(qc, meetingKeys.all);
    if (/^(workflow|task|meeting)\./.test(e.type) || e.type === 'limits.hit') refresh(qc, workflowKeys.all);
  }, () => {
    // Connected (the first time, or back after a drop): events from before now were not heard, so read the current state again.
    refresh(qc, keys.bootstrap);
    refresh(qc, statsKeys.all);
    refresh(qc, ['sessions']);
    refresh(qc, keys.queued);
    refresh(qc, keys.employees);
    refresh(qc, keys.approvals);
    refresh(qc, keys.tasks);
    refresh(qc, ['task']);
    refresh(qc, ['projects']);
    refresh(qc, ['comms']);
    refresh(qc, meetingKeys.all);
    refresh(qc, workflowKeys.all);
  }), [qc]);

  // first run of the live company: the setup wizard comes first (it resumes at the saved step)
  if (wizard.data?.show) return <Navigate to="/welcome" replace />;
  if (wizard.isLoading) return null; // no flash of the shell before a first-run redirect

  return (
    <ServerContracts.Provider value={contractsFor(currentRuntime, boot.data?.capabilities)}>
    <InspectorProvider>
    <div className="flex h-full">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-sm focus:bg-surface focus:px-3 focus:py-2">Skip to content</a>
      <Nav />
      <div className="flex min-w-0 flex-1 flex-col">
        <DemoBanner />
        <TopBar inbox={<CeoInbox />} />
        {boot.isError ? <ServerDown /> : null}
        <main id="main" className="shell-light min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
        <ApprovalToasts />
      </div>
      <CommandPalette />
      <Toaster />
    </div>
    </InspectorProvider>
    </ServerContracts.Provider>
  );
}
