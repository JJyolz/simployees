import { MorningReport } from './MorningReport';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import { AnalyticsPage } from '../analytics/AnalyticsPage';
import { CommandCenter } from './CommandCenter';
import type { Analytics, Stats } from './useStats';

afterEach(() => vi.unstubAllGlobals());

const stats: Stats = {
  since: '24h',
  employees: { total: 7, active: 2, idle: 3, blocked: 1, offline: 1 },
  projects: { running: 2 }, meetings: { active: 1 }, approvals: { pending: 3, tasksAwaiting: 1 },
  tasks: { completed: 9, failed: 0 }, failures24h: 2,
  recentFailures: [{ activationId: 'act_1', employeeId: 'emp_1', employeeName: 'Maya', error: 'Ollama not reachable', endedAt: '2026-12-11T10:00:00.000Z' }],
  usage: { measured: { tokens: 12345, costUsd: 0.5, turns: 4 }, estimated: { tokens: 800, turns: 1 }, unavailableCount: 3 }, recent: [],
};
const base = {
  'GET /api/bootstrap': { company: { name: 'Co' }, settings: {}, departments: [], employees: [], seq: 0, testMode: false },
  'GET /api/employees': [], 'GET /api/approvals?status=pending': [], 'GET /api/tasks': [],
  'GET /api/events?since=0': { events: [] },
};

const wrap = (ui: React.ReactElement) => renderWithQuery(<MemoryRouter>{ui}</MemoryRouter>);
const tile = (label: string) => screen.getByText(label).closest('li') as HTMLElement;

describe('CommandCenter', () => {
  it('renders every directive figure with its label, and usage kinds on separate lines', async () => {
    mockFetch({ ...base, 'GET /api/stats?since=24h': stats });
    wrap(<CommandCenter />);
    await screen.findByLabelText('Key figures');
    const expected: [string, string][] = [
      ['Total employees', '7'], ['Active employees', '2'], ['Idle employees', '3'], ['Blocked employees', '1'],
      ['Running projects', '2'], ['Active meetings', '1'], ['Pending approvals', '4'], ['Completed tasks', '9'], ['Execution failures', '2'],
    ];
    for (const [label, value] of expected) expect(within(tile(label)).getByText(value)).toBeInTheDocument();
    const usage = within(screen.getByLabelText('Key figures')).getByText(/Usage and cost/).closest('li') as HTMLElement;
    expect(within(usage).getByText('Measured')).toBeInTheDocument();
    expect(within(usage).getByText('12,345 tokens')).toBeInTheDocument();
    expect(within(usage).getByText('$0.5000 reported')).toBeInTheDocument();
    expect(within(usage).getByText('800 tokens')).toBeInTheDocument();
    expect(within(usage).getByText('3 turns')).toBeInTheDocument(); // unavailable is a count, not zero tokens
    expect(usage).not.toHaveTextContent('13,145'); // the kinds are never summed
    expect(await screen.findByText('Ollama not reachable')).toBeInTheDocument();
  });

  it('U4: a zero blocked count is not captioned with the offline count', async () => {
    mockFetch({ ...base, 'GET /api/stats?since=24h': { ...stats, employees: { total: 7, active: 2, idle: 1, blocked: 0, offline: 3 } } });
    wrap(<CommandCenter />);
    await screen.findByLabelText('Key figures');
    const blocked = tile('Blocked employees');
    expect(blocked).toHaveTextContent('none blocked');
    expect(blocked).not.toHaveTextContent('offline');
    expect(tile('Total employees')).toHaveTextContent('3 not started');
  });

  it('with no usage, says so: no cost and zero turns, not an invented number', async () => {
    mockFetch({ ...base, 'GET /api/stats?since=24h': { ...stats, failures24h: 0, recentFailures: [], usage: { measured: { tokens: 0, costUsd: null, turns: 0 }, estimated: { tokens: 0, turns: 0 }, unavailableCount: 0 } } });
    wrap(<CommandCenter />);
    expect(await screen.findByText('cost n/a')).toBeInTheDocument();
    expect(screen.getByText('No failed turns in this window.')).toBeInTheDocument();
  });
});

describe('AnalyticsPage', () => {
  const analytics: Analytics = {
    since: '7d', bucket: 'day',
    tasksOverTime: [{ start: '2026-12-10T00:00:00.000Z', completed: 2 }, { start: '2026-12-11T00:00:00.000Z', completed: 0 }],
    usageByEmployee: [{ employeeId: 'emp_1', name: 'Maya', measured: { tokens: 1000, turns: 2 }, estimated: { tokens: 200, turns: 1 }, unavailableTurns: 4 }],
    turnDurations: { n: 3, buckets: [{ label: '< 5 s', count: 3 }] },
    meetings: { total: 1, ended: 1, failed: 0, active: 0 }, workflows: { total: 0, completed: 0, failed: 0, running: 0 },
  };

  it('distinguishes measured from estimated with a legend and a table', async () => {
    mockFetch({ 'GET /api/analytics?since=7d': analytics });
    wrap(<AnalyticsPage />);
    const legend = await screen.findByLabelText('Legend');
    expect(legend).toHaveTextContent('Measured tokens');
    expect(legend).toHaveTextContent('Estimated tokens');
    const table = screen.getByRole('table', { name: /usage by employee/i });
    const row = within(table).getByRole('row', { name: /Maya/ });
    expect(row).toHaveTextContent('1,000');
    expect(row).toHaveTextContent('200');
    expect(row).toHaveTextContent('4');
    expect(screen.getByRole('img', { name: /Maya: 1,000 measured tokens, 200 estimated tokens/ })).toBeInTheDocument();
  });

  it('empty windows are honest', async () => {
    mockFetch({ 'GET /api/analytics?since=7d': { ...analytics, tasksOverTime: [], usageByEmployee: [], turnDurations: { n: 0, buckets: [] }, meetings: { total: 0, ended: 0, failed: 0, active: 0 } } });
    wrap(<AnalyticsPage />);
    expect(await screen.findByText('No usage was recorded in this window.')).toBeInTheDocument();
    expect(screen.getByText('No task was completed in this window.')).toBeInTheDocument();
    expect(screen.getByText('Nothing to chart yet')).toBeInTheDocument();
  });
});

it('separates current blockers from recent work and links to task evidence', async () => {
  const recent = { id: 'new', title: 'Release notes', status: 'completed', updatedAt: new Date().toISOString() };
  mockFetch({ ...base, 'GET /api/stats?since=24h': stats, 'GET /api/tasks': [
    recent, { ...recent, id: 'old', title: 'Old release', updatedAt: '2020-01-01' },
    { ...recent, id: 'stuck', title: 'Waiting for access', updatedAt: '2020-01-01', status: 'blocked' },
  ] });
  wrap(<MorningReport close={vi.fn()} decisions={vi.fn()} />);
  expect(await screen.findByText('Waiting for access')).toBeVisible();
  expect(screen.queryByText('Old release')).toBeNull();
  expect(screen.getByText('Release notes').closest('a')).toHaveAttribute('href','/deliverables?task=new');
  expect(screen.queryByText('Verified')).toBeNull();
});

it('uses the server report for uncertainty, stopped staff and verification', async () => {
  const calls = mockFetch({ 'GET /api/reports/morning': {
    window: { since: '2026-12-11T12:00:00Z', until: '2026-12-12T00:00:00Z' },
    approvals: [], stopped: [{ employeeName: 'Nora' }], limits: [], escalations: [],
    uncertain: [{ opId: 'op', employeeName: 'Max', tool: 'write_file', args: { path: 'report.txt' } }],
    spend: { costUsd: 0.002, turns: 2 },
    tasks: { awaitingApproval: [], failed: [], blocked: [], completed: [
      { id: 'first', title: 'Release', status: 'completed', employeeName: 'Max', verification: { status: 'verified', reasons: [] } },
      { id: 'second', title: 'Follow-up', status: 'completed', employeeName: 'Max' },
    ] },
  } });
  wrap(<MorningReport close={vi.fn()} decisions={vi.fn()} />);
  expect(await screen.findByText(/Stopped · Nora/)).toBeVisible();
  expect(screen.getByText(/already have run/)).toBeVisible();
  expect(screen.getByText('Release').closest('a')).toHaveTextContent('Verified');
  expect(screen.getByText('Follow-up').closest('a')).toHaveTextContent('Unverified');
  expect(calls.every(c => c.method === 'GET')).toBe(true);
});
