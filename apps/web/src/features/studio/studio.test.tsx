import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import type { EmployeeView } from '../../lib/types';
import { StudioDialog } from './StudioDialog';
import { changedFields, draftEscalations } from './studio';

afterEach(() => vi.unstubAllGlobals());

const ada = {
  id: 'emp_a', name: 'Ada', title: 'Engineer', role: 'Builds things', departmentId: null, departmentName: null, managerId: null,
  provider: 'ollama', model: 'qwen2.5:7b', instructions: '', avatar: {}, permissionProfile: 'standard', permissions: {}, autonomy: 'assisted',
  budgetUsd: null, maxOpenTasks: 5, status: 'active', simulated: false, toolsDisabled: [], memoryEnabled: true, workingDir: null,
  createdAt: '2026-12-11T10:00:00.000Z', updatedAt: '2026-12-11T10:00:00.000Z',
} as unknown as EmployeeView;

const routes = (over: Record<string, unknown> = {}) => ({
  'GET /api/providers': [{ id: 'ollama', label: 'Ollama', available: true, detail: '', models: ['qwen2.5:7b'], capabilities: { resume: false, interrupt: true, usage: 'measured' } }],
  'GET /api/bootstrap': { seq: 0, company: {}, departments: [], employees: [] },
  'GET /api/employees': [ada],
  'GET /api/tools': [{ name: 'remember', description: 'Save a note', risk: 'message' }, { name: 'write_file', description: 'Write', risk: 'write' }],
  'GET /api/skills': [],
  'GET /api/employees/emp_a/skills': { own: [], department: [], effective: [] },
  'GET /api/mcp': [{ id: 'mcp_1', name: 'Files', transport: 'stdio', command: 'npx', args: [], url: null, enabled: true, notes: '' }],
  'GET /api/employees/emp_a/mcp': [],
  'GET /api/permissions/policy': { profiles: { standard: { safe: 'allow', message: 'allow', write: 'ask', exec: 'ask', network: 'deny' } } },
  'POST /api/permissions/preview': (b: any) => ({ decisions: { safe: 'allow', message: 'allow', write: b.permissionProfile === 'builder' ? 'allow' : 'ask', exec: 'ask', network: 'deny' }, escalations: [] }),
  'PATCH /api/employees/emp_a': (b: any) => ({ ...ada, ...b }),
  ...over,
});

describe('studio helpers', () => {
  it('sends only changed fields and lists only new escalations', () => {
    expect(changedFields(ada, { name: 'Ada', title: 'Lead', toolsDisabled: [] })).toEqual({ title: 'Lead' });
    expect(draftEscalations(ada, { permissionProfile: 'builder' })).toHaveLength(1);
    expect(draftEscalations(ada, { permissionProfile: 'readonly' })).toEqual([]);
    expect(draftEscalations(ada, { permissionProfile: 'custom', permissions: { write: 'allow', exec: 'allow' } })).toHaveLength(2);
  });
});

describe('StudioDialog', () => {
  it('raising the profile asks for confirmation listing the escalation, then saves only that field', async () => {
    const calls = mockFetch(routes());
    const user = userEvent.setup();
    renderWithQuery(<StudioDialog employee={ada} open onOpenChange={() => {}} />);
    await user.selectOptions(await screen.findByLabelText('Permission profile'), 'builder');
    // the server preview reflects the draft
    const preview = await screen.findByRole('list', { name: 'Effective permissions preview' });
    await waitFor(() => expect(within(preview).getByText('Files: write and edit').nextSibling).toHaveTextContent('Allowed'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    const confirm = await screen.findByRole('dialog', { name: 'Give more access?' });
    expect(within(confirm).getByRole('list', { name: 'Escalations' })).toHaveTextContent(/Builder profile/);
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Confirm and save' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ permissionProfile: 'builder', confirmEscalation: true }));
  });

  it('going back from the confirmation saves nothing; a non-escalating change saves at once', async () => {
    const calls = mockFetch(routes());
    const user = userEvent.setup();
    renderWithQuery(<StudioDialog employee={ada} open onOpenChange={() => {}} />);
    await user.selectOptions(await screen.findByLabelText('Autonomy'), 'autonomous');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Give more access?' })).getByRole('button', { name: 'Go back' }));
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    await user.selectOptions(screen.getByLabelText('Autonomy'), 'manual');
    await user.click(screen.getByLabelText(/Private memory/));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ autonomy: 'manual', memoryEnabled: false }));
    expect(screen.queryByRole('dialog', { name: 'Give more access?' })).toBeNull();
  });

  it('a partial save says what was saved and reloads the draft', async () => {
    const calls = mockFetch(routes({
      'PATCH /api/employees/emp_a/mcp': new Response(JSON.stringify({ error: { code: 'validation', message: 'MCP server gone' } }), { status: 400 }),
    }));
    const user = userEvent.setup();
    renderWithQuery(<StudioDialog employee={ada} open onOpenChange={() => {}} />);
    await user.click(await screen.findByRole('checkbox', { name: 'write_file' }));
    await user.click(screen.getByRole('checkbox', { name: /Files/ }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Give more access?' })).getByRole('button', { name: 'Confirm and save' }));
    expect(await screen.findByText(/Some changes were saved \(settings\)\. The rest was not: MCP server gone/)).toBeInTheDocument();
    expect(calls.some((c) => c.url === '/api/employees/emp_a' && c.method === 'PATCH')).toBe(true);
    // the draft is reloaded from the server: nothing left to save
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled());
  });

  it('importing an above-standard employee file asks first, sends the flag and says what was granted', async () => {
    const calls = mockFetch(routes({
      'POST /api/employees/import': (b: any) => ({ ...ada, id: 'emp_new', name: b.employee.name, permissionProfile: b.employee.permissionProfile, autonomy: 'assisted' }),
    }));
    const user = userEvent.setup();
    renderWithQuery(<StudioDialog employee={ada} open onOpenChange={() => {}} />);
    const file = new File([JSON.stringify({ name: 'Iris', role: 'r', provider: 'ollama', permissionProfile: 'builder' })], 'iris.json', { type: 'application/json' });
    await user.upload(await screen.findByLabelText('Import'), file);
    const confirm = await screen.findByRole('dialog', { name: 'Give more access?' });
    expect(within(confirm).getByRole('list', { name: 'Escalations' })).toHaveTextContent(/Builder profile/);
    expect(calls.some((c) => c.url === '/api/employees/import')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Confirm and import' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/employees/import')?.body).toMatchObject({ employee: { name: 'Iris' }, confirmEscalation: true }));
  });

  it('says MCP is not supported for an Ollama employee and saves tool and MCP choices', async () => {
    const calls = mockFetch(routes({ 'PATCH /api/employees/emp_a/mcp': [] }));
    const user = userEvent.setup();
    renderWithQuery(<StudioDialog employee={ada} open onOpenChange={() => {}} />);
    expect(await screen.findByText(/MCP not supported by this runtime/)).toBeInTheDocument();
    await user.click(await screen.findByRole('checkbox', { name: 'write_file' }));
    await user.click(screen.getByRole('checkbox', { name: /Files/ }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    // assigning an MCP server is an escalation: its tools run outside Simployees approval control
    const confirm = await screen.findByRole('dialog', { name: 'Give more access?' });
    expect(within(confirm).getByRole('list', { name: 'Escalations' })).toHaveTextContent('Can use MCP server Files (tools outside Simployees approval control)');
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Confirm and save' }));
    await waitFor(() => expect(calls.filter((c) => c.method !== 'GET').map((c) => c.url)).toContain('/api/employees/emp_a/mcp'));
    expect(calls.find((c) => c.url === '/api/employees/emp_a/mcp' && c.method === 'PATCH')?.body).toEqual({ mcpIds: ['mcp_1'], confirmEscalation: true });
    expect(calls.find((c) => c.url === '/api/employees/emp_a' && c.method === 'PATCH')?.body).toEqual({ toolsDisabled: ['write_file'] });
  });

  it('ARCH-5: the employee budget hint says it caps each Claude turn, not total spend', async () => {
    mockFetch(routes());
    renderWithQuery(<StudioDialog employee={ada} open onOpenChange={() => {}} />);
    const hint = await screen.findByText(/Caps each Claude turn/);
    expect(hint).toHaveTextContent('a retry gets the cap again');
    expect(hint).toHaveTextContent('Total spend is not capped');
    expect(hint).toHaveTextContent('Local models cost nothing');
  });
  it('typing a budget of 0 (or less) in the Studio sends no cap (null), never 0, which the server refuses', async () => {
    const calls = mockFetch(routes());
    const user = userEvent.setup();
    renderWithQuery(<StudioDialog employee={{ ...ada, budgetUsd: 2 }} open onOpenChange={() => {}} />);
    const budget = await screen.findByLabelText(/^Budget/);
    await user.clear(budget);
    await user.type(budget, '0');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ budgetUsd: null }));
  });

  it('an existing employee with a stored budget of 0 saves other edits without sending the 0 back', async () => {
    const calls = mockFetch(routes());
    const user = userEvent.setup();
    renderWithQuery(<StudioDialog employee={{ ...ada, budgetUsd: 0 }} open onOpenChange={() => {}} />);
    const title = await screen.findByLabelText('Title');
    await user.clear(title);
    await user.type(title, 'Lead');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ title: 'Lead' }));
  });
});
