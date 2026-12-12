import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import { InspectorProvider } from '../inspector/InspectorProvider';
import { EmployeesPage } from './EmployeesPage';

afterEach(() => vi.unstubAllGlobals());

const emp = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, title: '', role: 'Engineer', departmentName: 'Engineering', provider: 'mock', model: 'mock-model-with-a-long-name', status: 'active', ...over,
});
const session = (status: string, activity: string) => [{ id: 'ses_1', status, activity, startedAt: '2026-12-11T10:00:00Z', endedAt: null, lastError: null }];
const routes = (over: Record<string, unknown> = {}) => ({
  'GET /api/employees': [emp('emp_a', 'Ada'), emp('emp_r', 'Rex')],
  'GET /api/employees/emp_a/sessions': session('running', 'coding'),
  'GET /api/employees/emp_r/sessions': [],
  'GET /api/activations/queued': { emp_r: 1 },
  'GET /api/approvals?status=pending': [], 'GET /api/tasks': [], 'GET /api/bootstrap': { seq: 0, departments: [], employees: [], company: {} },
  'GET /api/events?since=0': { events: [] },
  ...over,
});
const wrap = () => renderWithQuery(<MemoryRouter><InspectorProvider><EmployeesPage /></InspectorProvider></MemoryRouter>);
const row = (name: string) => screen.getByRole('button', { name: `Open ${name}` }).closest('tr') as HTMLElement;

describe('EmployeesPage', () => {
  it('F4: an employee waiting for a free slot reads Queued, not Idle', async () => {
    mockFetch(routes());
    wrap();
    await screen.findByRole('button', { name: 'Open Rex' });
    expect(await within(row('Rex')).findByText('Queued', { selector: 'td:nth-child(5) *' })).toBeInTheDocument();
    expect(within(row('Rex')).getAllByText('Queued').length).toBe(2); // the session and the activity
    expect(within(row('Rex')).queryByText('Idle')).not.toBeInTheDocument();
    expect(within(row('Ada')).queryByText('Queued')).not.toBeInTheDocument();
  });

  it('U8: columns keep their widths (fixed layout), the model is never cut down, and the Stop slot is reserved on every row', async () => {
    mockFetch(routes());
    wrap();
    await screen.findByRole('button', { name: 'Open Ada' });
    const table = screen.getByRole('table');
    expect(table.className).toMatch(/table-fixed/);
    expect(table.querySelectorAll('colgroup col')).toHaveLength(6);
    // the model cell wraps instead of truncating to "mo…"
    const model = within(row('Ada')).getByText('mock-model-with-a-long-name');
    expect(model.className).not.toMatch(/truncate/);
    // every row has the same number of action slots, so Message and Assign line up
    const slots = (name: string) => row(name).querySelectorAll('[data-slot="stop"]').length;
    expect(slots('Ada')).toBe(1);
    expect(slots('Rex')).toBe(1);
  });
});

it('keeps held work off stopped and paused employee labels', async () => {
  mockFetch(routes({
    'GET /api/employees': [emp('emp_a', 'Ada', { status: 'paused' }), emp('emp_r', 'Rex')],
    'GET /api/employees/emp_a/sessions': session('idle', 'idle'),
    'GET /api/employees/emp_r/sessions': session('stopped', 'idle'),
    'GET /api/activations/queued': { emp_r: 1, emp_a: 1 },
  }));
  wrap();
  await screen.findByText('Stopped');
  expect(screen.queryAllByText('Queued')).toHaveLength(0);
  expect(screen.queryByRole('button', { name: /^Stop / })).toBeNull();
});

describe('P0 item 2: the server work state', () => {
  it('a newer server\'s workState is shown with its reason and next step, instead of a state guessed here', async () => {
    mockFetch(routes({
      'GET /api/employees': [
        emp('emp_a', 'Ada', { workState: { state: 'blocked', reason: 'Waiting for your approval of run_command.', next: 'Open the approval.' } }),
        emp('emp_r', 'Rex', { workState: { state: 'recovering', reason: 'Resuming after a restart.', next: null } }),
      ],
    }));
    wrap();
    await screen.findByRole('button', { name: 'Open Ada' });
    expect(within(row('Ada')).getByText('Blocked')).toBeInTheDocument();
    expect(within(row('Ada')).getByText('Waiting for your approval of run_command. Open the approval.')).toBeInTheDocument();
    expect(within(row('Ada')).queryByText('Running')).not.toBeInTheDocument();
    expect(within(row('Rex')).getByText('Recovering after a restart')).toBeInTheDocument();
  });
});
