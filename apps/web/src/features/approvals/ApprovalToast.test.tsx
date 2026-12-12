import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApprovalToasts } from './ApprovalToast';
import { Toaster } from '../../components/ui/toast';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';

const approval = {
  id: 'apr_1', employeeId: 'emp_b', sessionId: 'ses_1', kind: 'tool', summary: 'write 20 bytes to notes.md in its workspace',
  detail: { tool: 'write_file', risk: 'write' }, status: 'pending', createdAt: '2026-12-11T10:00:00.000Z', resolvedAt: null, resolutionNote: null,
};
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

describe('ApprovalToasts', () => {
  it('shows a pending approval and approves it with a note', async () => {
    let pending = [approval];
    const calls = mockFetch({
      'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }],
      'GET /api/approvals?status=pending': () => pending,
      'POST /api/approvals/apr_1': () => { pending = []; return { ...approval, status: 'approved' }; },
    });
    const user = userEvent.setup();
    renderWithQuery(<ApprovalToasts />);
    const card = await screen.findByRole('group', { name: 'Approval request from Ben' });
    expect(card).toHaveTextContent('write 20 bytes to notes.md');
    expect(card).toHaveTextContent('write_file');
    await user.type(screen.getByLabelText('Note (optional)'), 'Go ahead');
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: '/api/approvals/apr_1', body: { decision: 'approve', note: 'Go ahead' } }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Approval request from Ben' })).not.toBeInTheDocument());
  });

  it('SEC-3: a write or exec approval says approved commands run with no sandbox; a message approval does not', async () => {
    const exec = { ...approval, id: 'apr_2', summary: 'run `node build.js`', detail: { tool: 'run_command', risk: 'exec' } };
    const msg = { ...approval, id: 'apr_3', employeeId: 'emp_c', summary: 'send a message', detail: { tool: 'send_message', risk: 'message' } };
    mockFetch({ 'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }, { id: 'emp_c', name: 'Cy' }], 'GET /api/approvals?status=pending': [approval, exec, msg] });
    renderWithQuery(<ApprovalToasts />);
    const cards = await screen.findAllByRole('group', { name: 'Approval request from Ben' });
    for (const card of cards) expect(card).toHaveTextContent('Approved commands run as your Windows user with no sandbox');
    expect(await screen.findByRole('group', { name: 'Approval request from Cy' })).not.toHaveTextContent(/no sandbox/);
  });

  it('denies without a note', async () => {
    const calls = mockFetch({
      'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }],
      'GET /api/approvals?status=pending': [approval],
      'POST /api/approvals/apr_1': { ...approval, status: 'denied' },
    });
    const user = userEvent.setup();
    renderWithQuery(<ApprovalToasts />);
    await user.click(await screen.findByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ decision: 'deny' }));
  });

  it('a double click on Approve sends one request', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const calls = mockFetch({
      'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }],
      'GET /api/approvals?status=pending': [approval],
      'POST /api/approvals/apr_1': { ...approval, status: 'approved' },
    });
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') await gate;
      return real(url, init);
    });
    renderWithQuery(<ApprovalToasts />);
    const approve = await screen.findByRole('button', { name: 'Approve' });
    fireEvent.click(approve); // two clicks before React re-renders the disabled state
    fireEvent.click(approve);
    release();
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('a 409 (already decided) is shown as an error toast and the list refetches', async () => {
    let gets = 0;
    mockFetch({
      'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }],
      'GET /api/approvals?status=pending': () => (gets++ === 0 ? [approval] : []),
      'POST /api/approvals/apr_1': () => new Response(JSON.stringify({ error: { code: 'conflict', message: 'approval is no longer pending' } }), { status: 409 }),
    });
    const user = userEvent.setup();
    renderWithQuery(<><ApprovalToasts /><Toaster /></>);
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Could not record the decision')).toBeInTheDocument();
    expect(screen.getByText('It was already decided, or it expired.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Approval request from Ben' })).not.toBeInTheDocument());
  });
  it('U2: "Later" is remembered for that approval across a reload; a new approval still shows', async () => {
    const second = { ...approval, id: 'apr_2', summary: 'run `node a.js`' };
    let list = [approval];
    mockFetch({ 'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }], 'GET /api/approvals?status=pending': () => list });
    const user = userEvent.setup();
    const first = renderWithQuery(<ApprovalToasts />);
    await user.click(await screen.findByRole('button', { name: 'Later' }));
    expect(screen.queryByRole('group', { name: 'Approval request from Ben' })).not.toBeInTheDocument();
    first.unmount(); // a reload: new components, same browser storage
    list = [approval, second];
    renderWithQuery(<ApprovalToasts />);
    const cards = await screen.findAllByRole('group', { name: 'Approval request from Ben' });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveTextContent('node a.js');
  });

  it('U2: the dock is compact, capped in height, scrolls, and is in the layout flow', async () => {
    const many = [1, 2, 3, 4].map((n) => ({ ...approval, id: `apr_${n}`, summary: `step ${n}` }));
    mockFetch({ 'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }], 'GET /api/approvals?status=pending': many });
    renderWithQuery(<ApprovalToasts />);
    const region = await screen.findByRole('region', { name: 'Approval requests' });
    expect(region.className).not.toMatch(/\b(fixed|absolute)\b/); // in the layout: it takes its own space and covers nothing
    expect(region.className).toMatch(/max-h-/);
    expect(region.className).toMatch(/overflow-y-auto/);
  });

  it('SEC-1: "View full content" shows detail.args in full, and says when it was partly masked', async () => {
    const long = 'x'.repeat(9000);
    const big = { ...approval, id: 'apr_9', detail: { tool: 'write_file', risk: 'write', args: { path: 'notes.md', content: long }, masked: { originalLength: 9100 } } };
    mockFetch({ 'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }], 'GET /api/approvals?status=pending': [big] });
    const user = userEvent.setup();
    renderWithQuery(<ApprovalToasts />);
    const card = await screen.findByRole('group', { name: 'Approval request from Ben' });
    expect(card).not.toHaveTextContent(long.slice(0, 50));
    const toggle = within(card).getByRole('button', { name: 'View full content' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(within(card).getByRole('button', { name: 'Hide full content' })).toHaveAttribute('aria-expanded', 'true');
    expect(card.querySelector('pre')!.textContent).toContain(long); // not cut at 6000 characters
    expect(card).toHaveTextContent('partly masked');
    expect(card).toHaveTextContent('9100');
  });

  it('SEC-1: an approval with no arguments (a merge request) has no full-content toggle', async () => {
    mockFetch({ 'GET /api/employees': [{ id: 'emp_b', name: 'Ben' }], 'GET /api/approvals?status=pending': [{ ...approval, kind: 'merge', detail: { branch: 'x' } }] });
    renderWithQuery(<ApprovalToasts />);
    await screen.findByRole('group');
    expect(screen.queryByRole('button', { name: 'View full content' })).not.toBeInTheDocument();
  });
});
