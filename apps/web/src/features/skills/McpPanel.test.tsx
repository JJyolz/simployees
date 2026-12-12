import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { McpPanel } from './McpPanel';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';

afterEach(() => vi.unstubAllGlobals());

describe('McpPanel', () => {
  it('trusting an interpreter command asks the CEO first and sends confirmEscalation', async () => {
    const calls = mockFetch({ 'GET /api/mcp': [], 'POST /api/mcp': (b: any) => ({ id: 'mcp_1', args: [], url: null, enabled: true, notes: '', ...b }) });
    const user = userEvent.setup();
    renderWithQuery(<McpPanel />);
    await user.click(await screen.findByRole('button', { name: 'Add server' }));
    const dlg = await screen.findByRole('dialog', { name: 'Add MCP server' });
    await user.type(within(dlg).getByLabelText('Name'), 'Py');
    await user.type(within(dlg).getByLabelText('Command'), 'python');
    await user.click(within(dlg).getByRole('checkbox', { name: /shell or script interpreter/ }));
    await user.click(within(dlg).getByRole('button', { name: 'Add server' }));
    const confirm = await screen.findByRole('dialog', { name: 'Give more access?' });
    expect(within(confirm).getByRole('list', { name: 'Escalations' })).toHaveTextContent('MCP server Py may start a shell or script interpreter (python)');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Confirm and save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ name: 'Py', command: 'python', allowInterpreter: true, confirmEscalation: true }));
  });

  it('a plain server saves without asking', async () => {
    const calls = mockFetch({ 'GET /api/mcp': [], 'POST /api/mcp': (b: any) => ({ id: 'mcp_1', args: [], url: null, enabled: true, notes: '', ...b }) });
    const user = userEvent.setup();
    renderWithQuery(<McpPanel />);
    await user.click(await screen.findByRole('button', { name: 'Add server' }));
    const dlg = await screen.findByRole('dialog', { name: 'Add MCP server' });
    await user.type(within(dlg).getByLabelText('Name'), 'Files');
    await user.type(within(dlg).getByLabelText('Command'), 'npx');
    await user.click(within(dlg).getByRole('button', { name: 'Add server' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Files', notes: '', transport: 'stdio', command: 'npx', args: [], allowInterpreter: false }));
    expect(screen.queryByRole('dialog', { name: 'Give more access?' })).toBeNull();
  });

  it('changing what an existing server runs asks first (it may be assigned); editing notes does not', async () => {
    const files = { id: 'mcp_1', name: 'Files', transport: 'stdio', command: 'npx', args: ['-y', 'a'], url: null, enabled: true, notes: '', allowInterpreter: false, allowPrivate: false, createdAt: '', updatedAt: '' };
    const calls = mockFetch({ 'GET /api/mcp': [files], 'PATCH /api/mcp/mcp_1': (b: any) => ({ ...files, ...b }) });
    const user = userEvent.setup();
    renderWithQuery(<McpPanel />);
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    let dlg = await screen.findByRole('dialog', { name: 'Edit Files' });
    await user.type(within(dlg).getByLabelText('Notes'), 'n');
    await user.click(within(dlg).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).not.toHaveProperty('confirmEscalation'));
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    dlg = await screen.findByRole('dialog', { name: 'Edit Files' });
    await user.clear(within(dlg).getByLabelText('Command'));
    await user.type(within(dlg).getByLabelText('Command'), 'uvx');
    await user.click(within(dlg).getByRole('button', { name: 'Save' }));
    const confirm = await screen.findByRole('dialog', { name: 'Give more access?' });
    expect(within(confirm).getByRole('list', { name: 'Escalations' })).toHaveTextContent('MCP server Files will run something else for the employees it is assigned to');
    await user.click(within(confirm).getByRole('button', { name: 'Confirm and save' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toMatchObject({ command: 'uvx', confirmEscalation: true }));
  });
});

