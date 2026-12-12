import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentInspector } from './AgentInspector';
import { useEvents } from '../../lib/store';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';

const emp = {
  id: 'emp_a', name: 'Ada', title: 'Engineer', role: 'Builds things', departmentId: 'dep_1', departmentName: 'Engineering', managerId: null,
  provider: 'ollama', model: 'qwen2.5:7b', instructions: 'Be careful.', avatar: {}, permissionProfile: 'standard', permissions: {},
  autonomy: 'assisted', budgetUsd: null, maxOpenTasks: 5, status: 'active', simulated: false, createdAt: '2026-12-11T10:00:00.000Z', updatedAt: '2026-12-11T10:00:00.000Z',
};
const provider = (resume: boolean) => ({ id: 'ollama', label: 'Ollama', available: true, detail: '', models: [], capabilities: { resume, interrupt: true, usage: 'measured' } });
const session = (status: string) => ({ id: 'ses_1', employeeId: 'emp_a', provider: 'ollama', status, activity: 'idle', startedAt: '2026-12-11T10:00:00.000Z', endedAt: null, lastError: null });
const routes = (status: string, resume = true) => ({
  'GET /api/employees': [emp],
  'GET /api/providers': [provider(resume)],
  'GET /api/employees/emp_a/sessions': [session(status)],
  'GET /api/departments': [{ id: 'dep_1', name: 'Engineering' }],
  'GET /api/activations/queued': {},
});
const open = () => renderWithQuery(<AgentInspector employeeId="emp_a" onOpenChange={() => {}} onMessage={() => {}} onAssign={() => {}} />);

beforeEach(() => useEvents.setState({ events: [], stale: false, activityByEmployee: {}, sessionStatusByEmployee: {} }));
afterEach(() => vi.unstubAllGlobals());

describe('AgentInspector', () => {
  it('hides Resume session for a runtime that cannot resume, and says why', async () => {
    mockFetch(routes('stopped', false));
    const user = userEvent.setup();
    open();
    await screen.findByRole('button', { name: 'Restart' });
    expect(screen.queryByRole('button', { name: 'Resume session' })).toBeNull();
    await user.click(screen.getByText(/Why can.t I/));
    const why = screen.getByRole('list', { name: 'Controls that are not available' });
    expect(within(why).getByText('Resume session')).toBeInTheDocument();
    expect(why).toHaveTextContent(/cannot resume/i);
  });

  it('shows Resume session when the runtime can resume', async () => {
    mockFetch(routes('stopped', true));
    open();
    expect(await screen.findByRole('button', { name: 'Resume session' })).toBeInTheDocument();
  });

  it('hides Stop when idle', async () => {
    mockFetch(routes('idle'));
    open();
    await screen.findByRole('button', { name: 'Restart' });
    expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull();
  });

  it('Stop calls /stop when a turn is running', async () => {
    const calls = mockFetch({ ...routes('running'), 'POST /api/employees/emp_a/stop': { ok: true } });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /^Stop/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/employees/emp_a/stop')).toBe(true));
  });

  it('Stop is offered for queued work even when the session is idle, and calls /stop', async () => {
    const calls = mockFetch({ ...routes('idle'), 'GET /api/activations/queued': { emp_a: 2 }, 'POST /api/employees/emp_a/stop': { ok: true } });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /^Stop/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/employees/emp_a/stop')).toBe(true));
  });

  it('Permissions shows the server\'s decisions', async () => {
    mockFetch({ ...routes('idle'), 'GET /api/employees/emp_a/permissions': { profile: 'standard', autonomy: 'assisted', decisions: { safe: 'allow', write: 'ask', network: 'deny' } } });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('tab', { name: 'Permissions' }));
    const list = await screen.findByRole('list', { name: 'What this employee may do' });
    expect(within(list).getByText('Write or edit files').parentElement).toHaveTextContent('Asks you first');
    expect(within(list).getByText('Use the network').parentElement).toHaveTextContent('Denied');
  });

  it('Restart asks first, says it clears history, then calls /restart', async () => {
    const calls = mockFetch({ ...routes('stopped'), 'POST /api/employees/emp_a/restart': session('idle') });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Restart' }));
    const confirm = await screen.findByRole('dialog', { name: 'Restart this session?' });
    expect(confirm).toHaveTextContent(/clears/i);
    expect(calls.some((c) => c.url.endsWith('/restart'))).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Restart session' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/employees/emp_a/restart')).toBe(true));
  });

  it('Edit sends only the fields that changed', async () => {
    const calls = mockFetch({ ...routes('idle'), 'PATCH /api/employees/emp_a': { ...emp, title: 'Lead' } });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('dialog', { name: 'Edit Ada' });
    const title = within(form).getByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'Lead');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ title: 'Lead' }));
  });

  it('Edit asks before raising the profile, then sends the change with confirmEscalation', async () => {
    const calls = mockFetch({ ...routes('idle'), 'PATCH /api/employees/emp_a': { ...emp, permissionProfile: 'builder' } });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('dialog', { name: 'Edit Ada' });
    await user.selectOptions(within(form).getByLabelText('Permission profile'), 'builder');
    await user.click(within(form).getByRole('button', { name: 'Save changes' }));
    const confirm = await screen.findByRole('dialog', { name: 'Give more access?' });
    expect(within(confirm).getByRole('list', { name: 'Escalations' })).toHaveTextContent(/Builder profile/);
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Confirm and save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ permissionProfile: 'builder', confirmEscalation: true }));
  });

  it('Memory lists the employee\'s private notes as text, and deletes one after confirming', async () => {
    const note = { id: 'kn_1', scope: 'employee', scopeId: 'emp_a', kind: 'memory', title: 'Monday habit', body: '<b>files</b> the zebra report', tags: '', sourceRef: null,
      createdBy: 'emp_a', version: 1, createdAt: '2026-12-11T10:00:00.000Z', updatedAt: '2026-12-11T10:00:00.000Z', deletedAt: null };
    const calls = mockFetch({ ...routes('idle'), 'GET /api/knowledge?scope=employee&employeeId=emp_a&kind=memory': [note], 'DELETE /api/knowledge/kn_1': {} });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('tab', { name: 'Memory' }));
    const list = await screen.findByRole('list', { name: 'Memory' });
    expect(within(list).getByText('Monday habit')).toBeInTheDocument();
    expect(list).toHaveTextContent('<b>files</b> the zebra report');
    expect(list).toHaveTextContent('Written by Ada');
    await user.click(within(list).getByRole('button', { name: 'Delete Monday habit' }));
    await user.click(within(list).getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/knowledge/kn_1')).toBe(true));
  });

  it('Memory says so when nothing is remembered', async () => {
    mockFetch({ ...routes('idle'), 'GET /api/knowledge?scope=employee&employeeId=emp_a&kind=memory': [] });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('tab', { name: 'Memory' }));
    expect(await screen.findByText(/has not saved any memory yet/)).toBeInTheDocument();
  });
});

it('held activations do not turn a stopped session into queued work', async () => {
  mockFetch({ ...routes('stopped'), 'GET /api/activations/queued': { emp_a: 1 } });
  open();
  expect(await screen.findByText('Session: Stopped')).toBeVisible();
  expect(screen.queryByText('Queued')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull();
});
