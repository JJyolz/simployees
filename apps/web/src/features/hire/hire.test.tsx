import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import { HireWithAiDialog } from './HireWithAiDialog';

afterEach(() => vi.unstubAllGlobals());

const proposal = (o: Record<string, unknown> = {}) => ({
  name: 'Priya', title: 'QA Engineer', role: 'Tests the app', department: 'Quality', departmentId: null, instructions: 'Be clear.',
  permissionProfile: 'builder', autonomy: 'assisted', skills: ['Bug reports'], matchedSkills: [{ id: 'skl_1', name: 'Bug reports' }], unknownSkills: [],
  escalated: true, reasons: ['Builder profile: may write files (with approval while assisted) and use the network with approval'], ...o,
});
const base = {
  'GET /api/providers': [{ id: 'mock', label: 'Mock', available: true, detail: '', models: ['mock'], capabilities: { resume: true, interrupt: true, usage: 'estimated' } }],
  'GET /api/settings': { defaultProvider: 'mock', defaultModel: 'mock' },
  'POST /api/employees': (b: any) => ({ id: 'emp_p', ...b, departmentName: b.departmentName }),
};

async function ask(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Who do you need?'), 'A tester');
  await user.click(screen.getByRole('button', { name: 'Suggest a profile' }));
  return screen.findByRole('form', { name: 'Proposal' });
}

describe('HireWithAiDialog', () => {
  it('an escalated proposal cannot be hired until the checkbox is ticked; hiring sends the edited values', async () => {
    const calls = mockFetch({ ...base, 'POST /api/hire/propose': proposal() });
    const user = userEvent.setup();
    renderWithQuery(<HireWithAiDialog open onOpenChange={() => {}} />);
    const form = await ask(user);
    const alert = within(form).getByRole('alert', { name: 'Escalations' });
    expect(alert).toHaveTextContent(/Builder profile/);
    const hire = within(form).getByRole('button', { name: 'Hire Priya' });
    await waitFor(() => expect(within(form).getByLabelText('Provider and model')).toHaveValue('mock::mock'));
    expect(hire).toBeDisabled();
    expect(calls.some((c) => c.url === '/api/employees')).toBe(false);
    await user.click(within(alert).getByRole('checkbox'));
    expect(hire).toBeEnabled();
    await user.clear(within(form).getByLabelText('Title'));
    await user.type(within(form).getByLabelText('Title'), 'Test lead');
    await user.click(hire);
    await waitFor(() => expect(calls.find((c) => c.url === '/api/employees')?.body).toMatchObject({
      name: 'Priya', title: 'Test lead', permissionProfile: 'builder', autonomy: 'assisted', departmentName: 'Quality', skillIds: ['skl_1'], provider: 'mock', confirmEscalation: true,
    }));
  });

  it('lowering the profile clears the escalation; raising autonomy needs a fresh tick', async () => {
    mockFetch({ ...base, 'POST /api/hire/propose': proposal() });
    const user = userEvent.setup();
    renderWithQuery(<HireWithAiDialog open onOpenChange={() => {}} />);
    const form = await ask(user);
    await waitFor(() => expect(within(form).getByLabelText('Provider and model')).toHaveValue('mock::mock'));
    await user.selectOptions(within(form).getByLabelText('Permission profile'), 'standard');
    expect(within(form).queryByRole('alert', { name: 'Escalations' })).toBeNull();
    expect(within(form).getByRole('button', { name: 'Hire Priya' })).toBeEnabled();
    await user.selectOptions(within(form).getByLabelText('Autonomy'), 'autonomous');
    expect(within(form).getByRole('alert', { name: 'Escalations' })).toHaveTextContent(/Autonomous/);
    expect(within(form).getByRole('button', { name: 'Hire Priya' })).toBeDisabled();
  });

  it('shows the provider error when the model is unavailable', async () => {
    mockFetch({
      ...base,
      'POST /api/hire/propose': new Response(JSON.stringify({ error: { code: 'provider_unavailable', message: 'Ollama is unavailable: not reachable' } }), { status: 503 }),
    });
    const user = userEvent.setup();
    renderWithQuery(<HireWithAiDialog open onOpenChange={() => {}} />);
    await user.type(screen.getByLabelText('Who do you need?'), 'A tester');
    await user.click(screen.getByRole('button', { name: 'Suggest a profile' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not reachable/);
  });
});
