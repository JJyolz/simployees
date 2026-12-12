import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApprovalsPanel } from './ApprovalsPanel';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';

const approval = {
  id: 'apr_1', employeeId: 'emp_b', sessionId: 'ses_1', kind: 'tool', summary: 'write 20 bytes to notes.md in its workspace',
  detail: { tool: 'write_file', risk: 'write' }, status: 'pending', createdAt: '2026-12-11T10:00:00.000Z', resolvedAt: null, resolutionNote: null,
};
const task = (id: string, status: string, title: string) => ({
  id, projectId: null, title, description: '', status, priority: 'normal', assigneeId: 'emp_a', reviewerId: null, createdBy: 'ceo',
  requiresApproval: true, createdAt: '2026-12-11T10:00:00.000Z', updatedAt: '2026-12-11T10:00:00.000Z',
});
afterEach(() => vi.unstubAllGlobals());

describe('ApprovalsPanel', () => {
  it('lists pending tool approvals and tasks awaiting approval, and decides each', async () => {
    const calls = mockFetch({
      'GET /api/employees': [{ id: 'emp_a', name: 'Ada' }, { id: 'emp_b', name: 'Ben' }],
      'GET /api/approvals?status=pending': [approval],
      'GET /api/tasks': [task('tsk_1', 'awaiting_approval', 'Launch notes'), task('tsk_2', 'in_progress', 'Other work')],
      'POST /api/approvals/apr_1': { ...approval, status: 'denied' },
      'POST /api/tasks/tsk_1/approve': task('tsk_1', 'completed', 'Launch notes'),
    });
    const user = userEvent.setup();
    renderWithQuery(<ApprovalsPanel />);
    const list = await screen.findByRole('list', { name: 'Waiting for your decision' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    expect(list).not.toHaveTextContent('Other work');
    const taskRow = within(list).getByText('Launch notes').closest('li')!;
    expect(taskRow).toHaveTextContent('Ada reported it done');
    await user.click(within(taskRow).getByRole('button', { name: 'Approve task' }));
    const toolRow = within(list).getByText(/notes\.md/).closest('li')!;
    expect(toolRow).toHaveTextContent('Approved commands run as your Windows user with no sandbox'); // SEC-3
    await user.click(within(toolRow).getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST').map((c) => [c.url, c.body])).toEqual([
      ['/api/tasks/tsk_1/approve', {}],
      ['/api/approvals/apr_1', { decision: 'deny' }],
    ]));
  });

  it('says so when nothing waits', async () => {
    mockFetch({ 'GET /api/employees': [], 'GET /api/approvals?status=pending': [], 'GET /api/tasks': [] });
    renderWithQuery(<ApprovalsPanel />);
    expect(await screen.findByText('Nothing needs your decision.')).toBeInTheDocument();
  });
  it('SEC-1: the panel also offers "View full content" with the full arguments', async () => {
    const long = 'y'.repeat(7000);
    const big = { ...approval, detail: { tool: 'write_file', risk: 'write', args: { content: long }, masked: { originalLength: 7100 } } };
    mockFetch({ 'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }], 'GET /api/approvals?status=pending': [big], 'GET /api/tasks': [] });
    const user = userEvent.setup();
    renderWithQuery(<ApprovalsPanel />);
    const row = (await screen.findByText(/notes\.md/)).closest('li')!;
    await user.click(within(row).getByRole('button', { name: 'View full content' }));
    expect(row.querySelector('pre')!.textContent).toContain(long);
    expect(row).toHaveTextContent('partly masked');
  });
});

it('warns before repeating a call and exposes the original arguments', async () => {
  mockFetch({
    'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }], 'GET /api/tasks': [],
    'GET /api/approvals?status=pending': [{ ...approval, detail: { risk: 'recovery', tool: 'write_file', args: { path: 'report.md', content: 'exact text' } } }],
  });
  renderWithQuery(<ApprovalsPanel />);
  expect(await screen.findByText(/This may already have run before the restart\./)).toBeVisible();
  await userEvent.setup().click(screen.getByText('View full content'));
  expect(screen.getByText(/report.md/)).toHaveTextContent('exact text');
});
