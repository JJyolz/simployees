import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { HireDialog } from '../../components/HireDialog';
import { PageHeader } from '../../components/PageHeader';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import { DEMO_BANNER_TEXT, DemoBanner } from '../demo/DemoBanner';
import { useMode } from '../demo/mode';
import { Wizard } from './Wizard';

const settings = {
  maxConcurrentAgents: 2, maxStepsPerTurn: 12, turnTimeoutMs: 300000, maxThreadHops: 8, maxMessagesPerThread: 40, maxNewThreadsPerPairPerHour: 6, maxFanoutRecipients: 20,
  maxActivationsPerEmployeePerHour: 30, meetingMaxRounds: 3, meetingTimeoutMs: 900000, approvalTimeoutMs: 1800000,
  activationMaxAttempts: 3, defaultProvider: 'ollama', defaultModel: 'qwen2.5:7b', ollamaUrl: 'http://127.0.0.1:11434',
  commandAllowlist: ['node'], defaultTestCommand: ['npm', 'test'], wizardStep: 1, wizardDone: false,
};
const caps = { resume: true, interrupt: true, usage: 'measured' };
const boot = (mode: 'live' | 'demo', name = 'My Company') => ({ company: { name }, settings, departments: [], employees: [], seq: 0, mode });

afterEach(() => {
  vi.unstubAllGlobals();
  act(() => useMode.getState().setMode('live'));
});

describe('demo labelling', () => {
  it('shows the amber banner and a SIMULATED page badge only in demo mode', () => {
    const { rerender } = renderWithQuery(<><DemoBanner /><PageHeader title="Tasks" /></>);
    expect(screen.queryByText(DEMO_BANNER_TEXT)).toBeNull();
    expect(screen.queryByText('SIMULATED')).toBeNull();
    act(() => useMode.getState().setMode('demo'));
    rerender(<><DemoBanner /><PageHeader title="Tasks" /></>);
    expect(screen.getByRole('status', { name: 'Demo company' })).toHaveTextContent('DEMO COMPANY — simulated activity, no AI is running');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('SIMULATED');
  });

  it('hires on the demo provider only when the demo company is open', async () => {
    const calls = mockFetch({
      'GET /api/providers': [{ id: 'demo', label: 'Demo (simulated)', available: true, detail: 'Simulated', models: ['demo'], capabilities: caps }],
      'GET /api/settings': { ...settings, defaultProvider: 'demo', defaultModel: 'demo' },
      'POST /api/employees': (b: any) => ({ id: 'emp_1', ...b }),
    });
    const user = userEvent.setup();
    renderWithQuery(<HireDialog open onOpenChange={() => {}} />);
    await screen.findByRole('option', { name: 'Demo (simulated) · demo' });
    const picker = screen.getByLabelText('Provider and model') as HTMLSelectElement;
    expect([...picker.options].filter((o) => !o.disabled).map((o) => o.text)).toEqual(['Demo (simulated) · demo']);
    await waitFor(() => expect(picker.value).toBe('demo::demo'));
    await user.type(screen.getByLabelText('Name'), 'Dana');
    await user.type(screen.getByLabelText('Role'), 'QA tester');
    await user.click(screen.getByRole('button', { name: 'Hire agent' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ provider: 'demo', model: 'demo' }));
  });
});

describe('first-run wizard', () => {
  it('names the company, saves the step, then gates Continue on an available provider and shows the pull command', async () => {
    let step = 1;
    let available = false;
    const calls = mockFetch({
      'GET /api/wizard': () => ({ show: true, step, done: false }),
      'GET /api/bootstrap': boot('live'),
      'GET /api/settings': settings,
      'GET /api/providers': () => [
        { id: 'ollama', label: 'Ollama', available, detail: available ? 'Ollama ready' : 'model qwen2.5:7b not pulled', models: available ? ['qwen2.5:7b'] : [], capabilities: caps },
      ],
      'PATCH /api/company': (b: any) => ({ name: b.name }),
      'POST /api/wizard': (b: any) => { step = b.step ?? step; return { show: true, step, done: false }; },
    });
    const user = userEvent.setup();
    renderWithQuery(<MemoryRouter><Wizard /></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Name your company', level: 1 })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Explore the demo company instead' })).toBeVisible();
    const cont = screen.getByRole('button', { name: 'Continue' });
    expect(cont).toBeDisabled();
    await user.type(screen.getByLabelText('Company name'), 'Acme Labs');
    await user.click(cont);

    expect(await screen.findByRole('heading', { name: 'Choose a provider', level: 1 })).toBeVisible();
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name: 'Acme Labs' });
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/wizard')?.body).toEqual({ step: 2 });
    expect(screen.getByRole('list', { name: 'Setup steps' }).querySelector('[aria-current="step"]')).toHaveTextContent('Choose a provider');
    expect(await screen.findByText('ollama pull qwen2.5:7b')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();

    available = true;
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { name: 'Hire your first employee', level: 1 })).toBeVisible();
  });

  it('resumes at the saved step after a reload', async () => {
    mockFetch({
      'GET /api/wizard': { show: true, step: 4, done: false },
      'GET /api/bootstrap': boot('live', 'Acme Labs'),
    });
    renderWithQuery(<MemoryRouter><Wizard /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Connect a project', level: 1 })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Skip for now' })).toBeEnabled();
  });
});
