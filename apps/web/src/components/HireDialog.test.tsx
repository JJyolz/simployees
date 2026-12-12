import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HireDialog } from './HireDialog';
import { mockFetch } from '../test/fetch';
import { renderWithQuery } from '../test/render';

const settings = {
  maxConcurrentAgents: 2, maxStepsPerTurn: 12, turnTimeoutMs: 300000, maxThreadHops: 8, maxMessagesPerThread: 40, maxNewThreadsPerPairPerHour: 6, maxFanoutRecipients: 20,
  maxActivationsPerEmployeePerHour: 30, meetingMaxRounds: 3, meetingTimeoutMs: 900000, approvalTimeoutMs: 1800000,
  activationMaxAttempts: 3, defaultProvider: 'ollama', defaultModel: 'not-pulled:1b', ollamaUrl: 'http://127.0.0.1:11434',
  commandAllowlist: ['node'], defaultTestCommand: ['npm', 'test'], wizardStep: 1, wizardDone: true,
};
const providers = [
  { id: 'ollama', label: 'Ollama', available: true, detail: 'Ollama ready (2 models)', models: ['qwen2.5:7b', 'llama3.2:3b'], capabilities: { resume: true, interrupt: true, usage: 'measured' } },
  { id: 'claude-sdk', label: 'Claude', available: false, detail: 'No API key saved', models: [], capabilities: { resume: true, interrupt: true, usage: 'measured' } },
];

afterEach(() => vi.unstubAllGlobals());

describe('HireDialog', () => {
  it('keeps Hire disabled until name, role and model are all chosen, then posts exactly those', async () => {
    const calls = mockFetch({
      'GET /api/providers': providers,
      'GET /api/settings': settings,
      'POST /api/employees': (b: any) => ({ id: 'emp_1', ...b, departmentName: 'Engineering' }),
    });
    const user = userEvent.setup();
    renderWithQuery(<HireDialog open onOpenChange={() => {}} />);

    const hire = screen.getByRole('button', { name: 'Hire agent' });
    expect(hire).toBeDisabled();
    await user.type(screen.getByLabelText('Name'), 'Alex');
    expect(hire).toBeDisabled();
    await user.type(screen.getByLabelText('Role'), 'Senior Python engineer');
    expect(hire).toBeDisabled();
    await screen.findByRole('option', { name: /llama3\.2:3b/ });
    await user.selectOptions(screen.getByLabelText('Provider and model'), 'ollama::llama3.2:3b');
    expect(hire).toBeEnabled();

    await user.click(hire);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/employees');
    expect(post.body).toEqual({ name: 'Alex', role: 'Senior Python engineer', provider: 'ollama', model: 'llama3.2:3b' });
  });

  it('shows an unavailable provider as a disabled option with its reason', async () => {
    mockFetch({ 'GET /api/providers': providers, 'GET /api/settings': settings });
    renderWithQuery(<HireDialog open onOpenChange={() => {}} />);
    const claude = await screen.findByRole('option', { name: /Claude.*No API key saved/ });
    expect(claude).toBeDisabled();
    expect(screen.getByRole('option', { name: /qwen2\.5:7b/ })).toBeEnabled();
  });

  it('offers templates as an optional extra and sends the chosen templateId', async () => {
    const calls = mockFetch({
      'GET /api/providers': providers,
      'GET /api/settings': settings,
      'GET /api/templates': [{ id: 'security_engineer', title: 'Security Engineer', department: 'Quality Assurance', instructions: 'x', permissionProfile: 'readonly', autonomy: 'assisted', suggestedSkills: ['a'] }],
      'POST /api/employees': (b: any) => ({ id: 'emp_1', ...b, departmentName: 'Quality Assurance' }),
    });
    const user = userEvent.setup();
    renderWithQuery(<HireDialog open onOpenChange={() => {}} />);
    await screen.findByRole('option', { name: 'Security Engineer' });
    await user.selectOptions(screen.getByLabelText('Start from a template (optional)'), 'security_engineer');
    expect(screen.getByLabelText('Role')).toHaveValue('Security Engineer');
    await user.type(screen.getByLabelText('Name'), 'Sam');
    await screen.findByRole('option', { name: /llama3\.2:3b/ });
    await user.selectOptions(screen.getByLabelText('Provider and model'), 'ollama::llama3.2:3b');
    await user.click(screen.getByRole('button', { name: 'Hire agent' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      name: 'Sam', role: 'Security Engineer', provider: 'ollama', model: 'llama3.2:3b', templateId: 'security_engineer',
    }));
  });

  it('a template above the safe default asks first and then sends confirmEscalation', async () => {
    const calls = mockFetch({
      'GET /api/providers': providers,
      'GET /api/settings': settings,
      'GET /api/templates': [{ id: 'backend_engineer', title: 'Backend Engineer', department: 'Engineering', instructions: 'x', permissionProfile: 'builder', autonomy: 'assisted', suggestedSkills: [] }],
      'POST /api/employees': (b: any) => ({ id: 'emp_1', ...b, departmentName: 'Engineering' }),
    });
    const user = userEvent.setup();
    renderWithQuery(<HireDialog open onOpenChange={() => {}} />);
    await screen.findByRole('option', { name: 'Backend Engineer' });
    await user.selectOptions(screen.getByLabelText('Start from a template (optional)'), 'backend_engineer');
    await user.type(screen.getByLabelText('Name'), 'Bo');
    await screen.findByRole('option', { name: /llama3\.2:3b/ });
    await user.selectOptions(screen.getByLabelText('Provider and model'), 'ollama::llama3.2:3b');
    await user.click(screen.getByRole('button', { name: 'Hire agent' }));
    const confirm = await screen.findByRole('dialog', { name: 'Give more access?' });
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Confirm and hire' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ templateId: 'backend_engineer', confirmEscalation: true }));
  });
  it('U10: while Hire is disabled it says what is missing', async () => {
    mockFetch({ 'GET /api/providers': providers, 'GET /api/settings': { ...settings, defaultProvider: 'claude-sdk' } });
    const user = userEvent.setup();
    renderWithQuery(<HireDialog open onOpenChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'Hire agent' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Add a name and a role');
    await user.type(screen.getByLabelText('Name'), 'Alex');
    expect(screen.getByRole('status')).toHaveTextContent('Add a role');
    await user.type(screen.getByLabelText('Role'), 'Engineer');
    expect(screen.getByRole('status')).toHaveTextContent('Choose a model');
    await screen.findByRole('option', { name: /llama3\.2:3b/ });
    await user.selectOptions(screen.getByLabelText('Provider and model'), 'ollama::llama3.2:3b');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

it('sends the chosen department instead of relying on the role suggestion', async () => {
  const calls = mockFetch({
    'GET /api/bootstrap': { departments: [{ id: 'dep_1', name: 'Quality' }] },
    'GET /api/providers': providers,
    'GET /api/settings': settings,
    'POST /api/employees': { id: 'emp_1', name: 'Alex', departmentName: 'Quality' },
  });
  const user = userEvent.setup();
  renderWithQuery(<HireDialog open onOpenChange={() => {}} />);
  await screen.findByRole('option', { name: 'Quality' });
  await user.selectOptions(screen.getByLabelText('Department'), 'dep_1');
  await user.type(screen.getByLabelText('Name'), 'Alex');
  await user.type(screen.getByLabelText('Role'), 'Engineer');
  await user.selectOptions(screen.getByLabelText('Provider and model'), 'ollama::llama3.2:3b');
  await user.click(screen.getByRole('button', { name: 'Hire agent' }));
  await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body).toMatchObject({ departmentId: 'dep_1' }));
});
