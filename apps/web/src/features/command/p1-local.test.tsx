import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import { ServerContracts } from '../../lib/contracts';
import { ObjectiveProposal, type ProposalView } from './ObjectiveProposal';
import { OPT_IN, OvernightPanel } from './OvernightPanel';
import { sandboxNote, IN_SANDBOX, NO_SANDBOX, SANDBOX_DOWN } from '../approvals/noSandbox';
import { CommandCenter } from './CommandCenter';

afterEach(() => vi.unstubAllGlobals());
const wrap = (ui: React.ReactElement) => renderWithQuery(<MemoryRouter>{ui}</MemoryRouter>);

const people = [{ id: 'e_mia', name: 'Mia' }, { id: 'e_ivan', name: 'Ivan' }, { id: 'e_vera', name: 'Vera' }];
const project = { id: 'p1', name: 'CSV export', members: people.map((p) => ({ employeeId: p.id, role: 'member' })) };
const proposal = (over: Partial<ProposalView> = {}): ProposalView => ({
  id: 'obj_1', objective: 'Ship CSV', status: 'draft', source: 'model', model: 'ollama:qwen2.5:7b', errors: [], warnings: [], runs: null,
  proposal: {
    summary: 'Spec, build, review.',
    projects: [{ projectId: 'p1', managerId: 'e_mia', reviewerId: 'e_vera', steps: [
      { key: 'spec', title: 'Specify', ownerId: 'e_mia', instruction: 'x' },
      { key: 'build', title: 'Build toCsv', ownerId: 'e_ivan', instruction: 'y', dependsOn: ['spec'], requiredEvidence: ['file_change', 'test_result'] },
    ] }],
    staffingGaps: [{ role: 'Security Engineer', skill: 'CSV injection', reason: 'Formulas.', templateId: 'security_engineer', skillId: 'skl_1', skillName: 'CSV injection review' }],
  },
  ...over,
});

describe('P1 items 11–14, 21: Chief of Staff proposal panel', () => {
  it('proposes, shows who does what and the recommendations, saves an edit, then dispatches once', async () => {
    const calls = mockFetch({
      'GET /api/projects': [project], 'GET /api/employees': people,
      'POST /api/objectives/propose': proposal(),
      'PUT /api/objectives/proposals/obj_1': (b: any) => proposal({ source: 'edited', proposal: b.proposal }),
      'POST /api/objectives/proposals/obj_1/dispatch': () => proposal({ status: 'dispatched', runs: [{ projectId: 'p1', runId: 'wfr_1' }] }),
    });
    const user = userEvent.setup();
    wrap(<ObjectiveProposal />);
    await user.type(screen.getByLabelText('Company objective'), 'Ship a CSV export');
    await user.click(screen.getByRole('button', { name: 'Ask the Chief of Staff' }));
    const plan = await screen.findByRole('article', { name: 'Plan for CSV export' });
    expect(screen.getByText(/Written by the Chief of Staff/)).toBeInTheDocument();
    expect(within(plan).getByLabelText('Owner of step build')).toHaveDisplayValue('Ivan');
    expect(within(plan).getByText(/after spec · needs file_change, test_result/)).toBeInTheDocument();
    expect(screen.getByText(/nothing is hired or switched on for you/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Skill: CSV injection review' })).toBeInTheDocument();
    // an unsaved edit blocks dispatch
    await user.selectOptions(within(plan).getByLabelText('Owner of step spec'), 'Ivan');
    expect(screen.getByRole('button', { name: 'Dispatch' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Edited by you/)).toBeInTheDocument();
    const put = calls.find((c) => c.method === 'PUT')!;
    expect((put.body as any).proposal.projects[0].steps[0].ownerId).toBe('e_ivan');
    await user.click(screen.getByRole('button', { name: 'Dispatch' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Dispatched once');
    expect(screen.queryByRole('button', { name: 'Dispatch' })).toBeNull();
    expect(calls.filter((c) => c.url.endsWith('/dispatch'))).toHaveLength(1);
  });

  it('a fallback draft says so, and server errors block dispatch', async () => {
    mockFetch({
      'GET /api/projects': [project], 'GET /api/employees': people,
      'POST /api/objectives/propose': proposal({ source: 'fallback', errors: ['Project "CSV export": Vera reviews the project, so cannot own step "spec".'] }),
    });
    const user = userEvent.setup();
    wrap(<ObjectiveProposal />);
    await user.type(screen.getByLabelText('Company objective'), 'x');
    await user.click(screen.getByRole('button', { name: 'Ask the Chief of Staff' }));
    expect(await screen.findByText(/Fallback draft: not written by a model/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Fix these before dispatch');
    expect(screen.getByRole('button', { name: 'Dispatch' })).toBeDisabled();
  });
});

describe('P1 item 22: overnight panel', () => {
  const state = (gates: string[], runs: unknown[] = []) => ({ runs, gates: { rehearsal: gates, unattended: [...gates, 'No supervised rehearsal has passed.'] } });
  it('shows why a run may not start, and needs the exact sentence', async () => {
    mockFetch({ 'GET /api/overnight': state(['OS isolation is not available: probe failed']) });
    wrap(<OvernightPanel />);
    expect(await screen.findByRole('alert')).toHaveTextContent('OS isolation is not available: probe failed');
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  });
  it('starts a rehearsal with limits after the opt-in, then can stop it, and shows the reconciled report', async () => {
    const running = { id: 'ovn_1', mode: 'rehearsal', status: 'running', started_at: '2026-12-12T20:00:00Z', ends_at: '2026-12-12T20:20:00Z', ended_at: null, end_reason: null,
      limits: { maxMinutes: 20, maxTurns: 40, maxCostUsd: 0, maxConcurrent: 1 }, progress: { turns: 3, costUsd: 0, open: 1 }, report: null };
    let now = state([]);
    const calls = mockFetch({
      'GET /api/overnight': () => now,
      'POST /api/overnight': () => { now = state([], [running]); return running; },
      'POST /api/overnight/ovn_1/stop': () => {
        const ended = { ...running, status: 'stopped', progress: null, report: { endReason: 'Stopped by the CEO.', reconciliation: { matches: true, counted: { turns: 3, costUsd: 0 }, recorded: { turns: 3, costUsd: 0 } },
          tasks: { completed: [{}], failed: [], awaitingApproval: [] }, approvals: [], uncertain: [], missingChecks: [], unfinished: [{ taskId: 't9', title: 'Count invoices', status: 'assigned', employeeName: 'Ivan' }] } };
        now = state([], [ended]); return ended;
      },
    });
    const user = userEvent.setup();
    wrap(<OvernightPanel />);
    await screen.findByText(/Every safety check passes/);
    await user.type(screen.getByLabelText('To start, type this sentence exactly'), OPT_IN);
    await user.click(screen.getByRole('button', { name: 'Start' }));
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ mode: 'rehearsal', confirm: OPT_IN, maxMinutes: 20, maxTurns: 40, maxConcurrent: 1 });
    await user.click(await screen.findByRole('button', { name: 'Stop the overnight run' }));
    const report = await screen.findByRole('article', { name: 'Overnight rehearsal report' });
    expect(report).toHaveTextContent('Counts reconcile: 3 turns recorded');
    expect(report).toHaveTextContent('1 completed · 0 failed');
    expect(report).toHaveTextContent('Left unfinished: Count invoices (assigned, Ivan)');
  });
});

describe('P0 item 3: the sandbox note follows the server', () => {
  it('in the sandbox, sandbox down, and an older server that does not say', () => {
    expect(sandboxNote(true)).toBe(IN_SANDBOX);
    expect(sandboxNote(false)).toBe(SANDBOX_DOWN);
    expect(sandboxNote(undefined)).toBe(NO_SANDBOX);
  });
});

describe('Command Center shows the new panels only when the server supports them', () => {
  const stats = { since: '24h', employees: { total: 0, active: 0, idle: 0, blocked: 0, offline: 0 }, projects: { running: 0 }, meetings: { active: 0 },
    approvals: { pending: 0, tasksAwaiting: 0 }, tasks: { completed: 0, failed: 0 }, failures24h: 0, recentFailures: [],
    usage: { measured: { tokens: 0, costUsd: 0, turns: 0 }, estimated: { tokens: 0, turns: 0 }, unavailableCount: 0 }, recent: [] };
  const routes = { 'GET /api/stats?since=24h': stats, 'GET /api/employees': [], 'GET /api/approvals?status=pending': [], 'GET /api/tasks': [],
    'GET /api/events?since=0': { events: [] }, 'GET /api/projects': [], 'GET /api/overnight': { runs: [], gates: { rehearsal: [], unattended: [] } } };
  const legacy = { objectivePlan: false, correctedStats: false, restore: false, monthlyBudgets: false, requiredEvidence: false, nudge: false };
  it('old server: no panels; new server: both', async () => {
    mockFetch(routes);
    const { unmount } = wrap(<ServerContracts.Provider value={legacy}><CommandCenter /></ServerContracts.Provider>);
    await screen.findByLabelText('Key figures');
    expect(screen.queryByText('Company objective · Chief of Staff')).toBeNull();
    expect(screen.queryByText('Overnight runs')).toBeNull();
    unmount();
    wrap(<ServerContracts.Provider value={{ ...legacy, proposals: true, overnight: true }}><CommandCenter /></ServerContracts.Provider>);
    expect(await screen.findByText('Company objective · Chief of Staff')).toBeInTheDocument();
    expect(screen.getByText('Overnight runs')).toBeInTheDocument();
  });
});
