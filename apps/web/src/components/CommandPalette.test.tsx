import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { mockFetch } from '../test/fetch';
import { usePalette } from '../features/command/palette';
import { CommandPalette } from './CommandPalette';
import { Toaster, useToasts } from './ui/toast';

afterEach(() => { vi.unstubAllGlobals(); usePalette.setState({ open: false }); useToasts.setState({ toasts: [] }); });

const hire2 = {
  planId: 'pln_1', requiresConfirm: true, reason: 'expensive', summary: 'Hire 2 QA Testers from the QA Engineer template.',
  actions: [
    { type: 'hire', name: 'QA Tester 1', role: 'QA Tester', templateId: 'qa_engineer', escalations: [] },
    { type: 'hire', name: 'QA Tester 2', role: 'QA Tester', templateId: 'qa_engineer', escalations: [] },
  ],
};
const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><CommandPalette /><Toaster /></MemoryRouter>
  </QueryClientProvider>,
);

describe('CommandPalette', () => {
  it('Ctrl+K opens a labelled dialog with the command field focused; Escape closes it', async () => {
    mockFetch({});
    const user = userEvent.setup();
    mount();
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    await waitFor(() => expect(screen.getByLabelText('Command')).toHaveFocus());
    expect(dialog).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows the plan live, asks for confirmation, and runs only after Confirm', async () => {
    const calls = mockFetch({
      'POST /api/commands/plan': hire2,
      'POST /api/commands/execute': { ok: true, results: [{ type: 'hire', ok: true, message: 'Hired QA Tester 1' }, { type: 'hire', ok: true, message: 'Hired QA Tester 2' }] },
    });
    const user = userEvent.setup();
    usePalette.setState({ open: true });
    mount();
    await user.type(await screen.findByLabelText('Command'), 'Hire two QA testers.');
    expect(await screen.findByText('Hire QA Tester 2 (QA Tester)')).toBeInTheDocument(); // live, before any key to run
    expect(calls.filter((c) => c.url === '/api/commands/execute')).toHaveLength(0);
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(/creates 2 employees/i);
    expect(calls.filter((c) => c.url === '/api/commands/execute')).toHaveLength(0); // nothing ran yet
    await user.click(screen.getByRole('button', { name: 'Confirm and run' }));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/commands/execute')?.body).toEqual({ planId: 'pln_1', confirm: true }));
    expect(await screen.findByText('Hired QA Tester 1. Hired QA Tester 2')).toBeInTheDocument(); // result toast
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a plan that needs no confirmation runs on Enter, without a confirm flag', async () => {
    const calls = mockFetch({
      'POST /api/commands/plan': { planId: 'pln_2', requiresConfirm: false, summary: 'Create the Research department.', actions: [{ type: 'create_department', name: 'Research' }] },
      'POST /api/commands/execute': { ok: true, results: [{ type: 'create_department', ok: true, message: 'Created the Research department' }] },
    });
    const user = userEvent.setup();
    usePalette.setState({ open: true });
    mount();
    await user.type(await screen.findByLabelText('Command'), 'Create a research department.{Enter}');
    await waitFor(() => expect(calls.find((c) => c.url === '/api/commands/execute')?.body).toEqual({ planId: 'pln_2' }));
  });

  it('text it does not understand shows suggestions that fill the field', async () => {
    mockFetch({ 'POST /api/commands/plan': { error: 'Not understood — try: "Hire two QA testers."', suggestions: ['Hire two QA testers.', 'b', 'c'] } });
    const user = userEvent.setup();
    usePalette.setState({ open: true });
    mount();
    await user.type(await screen.findByLabelText('Command'), 'sandwich');
    await user.click(await screen.findByRole('button', { name: 'Hire two QA testers.' }));
    expect(screen.getByLabelText('Command')).toHaveValue('Hire two QA testers.');
    expect(screen.getByRole('button', { name: 'Run' })).toBeEnabled();
  });

  it('an expired plan says so and plans the text again', async () => {
    let plans = 0;
    mockFetch({
      'POST /api/commands/plan': () => ({ ...hire2, requiresConfirm: false, planId: `pln_${++plans}` }),
      'POST /api/commands/execute': new Response(JSON.stringify({ error: { code: 'gone', message: 'That plan expired after five minutes. Type the command again.' } }), { status: 410 }),
    });
    const user = userEvent.setup();
    usePalette.setState({ open: true });
    mount();
    await user.type(await screen.findByLabelText('Command'), 'hire two qa testers{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(/expired/i);
    await waitFor(() => expect(plans).toBeGreaterThan(1));
  });

  it('a plan with no actions is shown as an error and cannot be run', async () => {
    const calls = mockFetch({ 'POST /api/commands/plan': { planId: 'pln_0', requiresConfirm: false, summary: 'Hire undefined Developers.', actions: [] } });
    const user = userEvent.setup();
    usePalette.setState({ open: true });
    mount();
    await user.type(await screen.findByLabelText('Command'), 'hire python developers{Enter}');
    expect(await screen.findByText(/nothing to do/i)).toBeInTheDocument();
    expect(calls.filter((c) => c.url === '/api/commands/execute')).toHaveLength(0);
  });

  it('a failed run says the plan was used up', async () => {
    mockFetch({
      'POST /api/commands/plan': { planId: 'pln_3', requiresConfirm: false, summary: 's', actions: [{ type: 'create_department', name: 'Research' }] },
      'POST /api/commands/execute': { ok: false, results: [{ type: 'create_department', ok: false, message: 'Failed', error: 'already exists' }] },
    });
    const user = userEvent.setup();
    usePalette.setState({ open: true });
    mount();
    await user.type(await screen.findByLabelText('Command'), 'create a research department{Enter}');
    expect(await screen.findByText(/already exists.*used up.*retype/i)).toBeInTheDocument();
  });
  it('U9: a single hire shows the plan and its own confirmation, with the cost of nothing running yet', async () => {
    const calls = mockFetch({
      'POST /api/commands/plan': { planId: 'pln_2', requiresConfirm: true, reason: 'hire', summary: 'Hire 1 Designer.', actions: [{ type: 'hire', name: 'Mira', role: 'Designer', templateId: 'custom', escalations: [] }] },
      'POST /api/commands/execute': { ok: true, results: [{ type: 'hire', ok: true, message: 'Hired Mira' }] },
    });
    const user = userEvent.setup();
    usePalette.setState({ open: true });
    mount();
    await user.type(await screen.findByLabelText('Command'), 'hire Mira as a designer');
    expect(await screen.findByText('Hire Mira (Designer)')).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: 'Confirm and run' })).toBeInTheDocument();
    expect(screen.getByText(/Hiring is free/i)).toBeInTheDocument();
    expect(calls.filter((c) => c.url === '/api/commands/execute')).toHaveLength(0);
  });
});
