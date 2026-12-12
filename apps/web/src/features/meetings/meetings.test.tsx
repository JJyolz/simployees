import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import type { MeetingDetailView } from '../../lib/types';
import { CreateMeetingDialog } from './CreateMeetingDialog';
import { MeetingRoom } from './MeetingRoom';

const emp = (id: string, name: string, departmentId: string | null = null) =>
  ({ id, name, title: '', status: 'active', provider: 'mock', departmentId, departmentName: null, managerId: null });
const people = [emp('emp_a', 'Ada', 'dep_ops'), emp('emp_b', 'Ben', 'dep_ops'), ...Array.from({ length: 5 }, (_, i) => emp(`emp_o${i}`, `Ops${i}`, 'dep_ops'))];
const boot = { seq: 0, departments: [{ id: 'dep_ops', name: 'Ops', managerId: null, archivedAt: null }], company: {}, employees: people };
afterEach(() => vi.unstubAllGlobals());

const detail = (over: Partial<MeetingDetailView['meeting']> = {}): MeetingDetailView => ({
  meeting: {
    id: 'mtg_1', title: 'Beta launch', type: 'project_planning', objective: 'Pick a date', status: 'ended', chairId: 'emp_a',
    maxRounds: 2, timeoutMs: 900000, channelId: 'chn_1', currentRound: 3, nextIndex: 0, currentActivationId: null, endReason: 'all 2 rounds are done',
    createdAt: '2026-12-11T10:00:00Z', startedAt: '2026-12-11T10:00:00Z', endedAt: '2026-12-11T10:05:00Z', participants: ['emp_a', 'emp_b'],
    summaryParseFailed: false,
    summary: { summary: 'Ship Friday.', decisions: ['Ship on Friday'], disagreements: ['Old login page'], actionItems: [{ title: 'Write notes', ownerName: 'Ben' }] },
    ...over,
  },
  turns: [
    { id: 1, round: 1, speakerId: 'emp_a', kind: 'agent', text: 'Friday works.', ts: '2026-12-11T10:01:00Z' },
    { id: 2, round: 1, speakerId: 'ceo', kind: 'ceo', text: 'Decide today.', ts: '2026-12-11T10:02:00Z' },
    { id: 3, round: 2, speakerId: 'system', kind: 'system', text: 'The meeting is ending.', ts: '2026-12-11T10:03:00Z' },
  ],
  budget: { used: 2, limit: 8 },
});

describe('MeetingRoom', () => {
  it('shows the transcript by kind, the results and converts an action item into a task', async () => {
    const calls = mockFetch({
      'GET /api/employees': people, 'GET /api/bootstrap': boot, 'GET /api/tasks': [],
      'GET /api/meetings/mtg_1': detail(),
      'POST /api/meetings/mtg_1/action-items/0/to-task': { task: { id: 'tsk_1' }, meeting: detail().meeting },
    });
    const user = userEvent.setup();
    renderWithQuery(<MeetingRoom id="mtg_1" onBack={() => {}} />);
    const transcript = await screen.findByRole('list', { name: 'Transcript' });
    const rows = within(transcript).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-kind'))).toEqual(['agent', 'ceo', 'system']);
    expect(rows[0]).toHaveTextContent('Ada');
    expect(rows[0]).toHaveTextContent('SIMULATED');
    expect(rows[1]).toHaveTextContent('CEO');
    expect(screen.getByText('Ship on Friday')).toBeInTheDocument();
    expect(screen.getByText('Old login page')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create task: Write notes' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/action-items/0/to-task'))).toBe(true));
  });

  it('a running meeting shows progress and the controls it allows', async () => {
    const calls = mockFetch({
      'GET /api/employees': people, 'GET /api/bootstrap': boot, 'GET /api/tasks': [],
      'GET /api/meetings/mtg_1': detail({ status: 'running', currentRound: 1, currentActivationId: 'act_1', nextIndex: 1, summary: null }),
      'POST /api/meetings/mtg_1/pause': detail().meeting,
    });
    const user = userEvent.setup();
    renderWithQuery(<MeetingRoom id="mtg_1" onBack={() => {}} />);
    const bar = await screen.findByRole('toolbar', { name: 'Meeting controls' });
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Pause', 'Request decision', 'End']);
    expect(screen.getByLabelText('Round')).toHaveTextContent('1 of 2');
    expect(screen.getByLabelText('Message budget')).toHaveTextContent('2 of 8');
    await waitFor(() => expect(screen.getByText('Ben is speaking…')).toBeInTheDocument());
    await user.click(within(bar).getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/pause'))).toBe(true));
  });
});

describe('CreateMeetingDialog', () => {
  it('a department invite expands to its members and more than 6 is refused before sending', async () => {
    mockFetch({ 'GET /api/employees': people, 'GET /api/bootstrap': boot });
    const user = userEvent.setup();
    renderWithQuery(<CreateMeetingDialog open onOpenChange={() => {}} onCreated={() => {}} />);
    await user.type(await screen.findByLabelText('Title'), 'Ops sync');
    await user.type(screen.getByLabelText('Objective'), 'Plan the week');
    await user.click(await screen.findByRole('checkbox', { name: 'Ops' }));
    expect(screen.getByText('At most 6 people; 7 are invited.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create meeting' })).toBeDisabled();
  });
});
