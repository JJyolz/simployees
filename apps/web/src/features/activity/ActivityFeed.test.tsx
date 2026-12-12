import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import type { SimployeesEvent } from '@simployees/shared';
import { ActivityFeed, feedRow } from './ActivityFeed';
import { useEvents } from '../../lib/store';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';

const names = (id: string | null | undefined) => ({ emp_a: 'Ada', emp_b: 'Ben', ceo: 'CEO', system: 'System' } as Record<string, string>)[id ?? ''] ?? String(id);
let seq = 0;
const ev = (type: SimployeesEvent['type'], payload: Record<string, unknown>, employeeId?: string): SimployeesEvent =>
  ({ id: `evt_${++seq}`, seq, ts: '2026-12-11T10:00:00.000Z', type, payload, ...(employeeId ? { employeeId } : {}) });

beforeEach(() => useEvents.setState({ events: [], lastSeq: null }));
afterEach(() => vi.unstubAllGlobals());

describe('feedRow', () => {
  it('an agent-to-agent message is an agent row "Sender → Recipient" with the body', () => {
    const r = feedRow(ev('message.created', { senderId: 'emp_a', recipientId: 'emp_b', preview: 'Please write notes.md' }, 'emp_a'), names);
    expect(r).toMatchObject({ kind: 'agent', title: 'Ada → Ben', body: 'Please write notes.md' });
  });
  it('a CEO message is a user row', () => {
    expect(feedRow(ev('message.created', { senderId: 'ceo', recipientId: 'emp_a', preview: 'hi' }), names)).toMatchObject({ kind: 'user', title: 'CEO → Ada' });
  });
  it('tool calls are tool rows, notices are system rows', () => {
    expect(feedRow(ev('turn.tool_call', { name: 'write_file', args: { path: 'notes.md' } }, 'emp_b'), names)).toMatchObject({ kind: 'tool', title: 'Ben used write_file' });
    expect(feedRow(ev('system.notice', { level: 'error', message: 'boom' }), names)).toMatchObject({ kind: 'system', body: 'boom' });
  });
  it('U11: a structured meeting summary is shown as its summary text, never as raw JSON', () => {
    const json = JSON.stringify({ summary: 'Petra and Rafael agreed to ship Friday.', decisions: ['Ship Friday'], disagreements: [], actionItems: [{ title: 'Notes', ownerName: 'Ada' }] });
    const r = feedRow(ev('turn.text', { text: json }, 'emp_a'), names)!;
    expect(r.body).toBe('Petra and Rafael agreed to ship Friday.');
    expect(r.title).toBe('Ada wrote the meeting summary');
    expect(r.body).not.toContain('{');
  });
  it('U11: any other JSON-only reply is labelled, not dumped', () => {
    const r = feedRow(ev('turn.text', { text: '{"verdict":"ok","items":[1,2,3]}' }, 'emp_a'), names)!;
    expect(r.body).toBe('Structured reply (verdict, items)');
    expect(feedRow(ev('turn.text', { text: 'Not {json} at all' }, 'emp_a'), names)!.body).toBe('Not {json} at all');
  });
  it('drops noise: activity changes and successful tool results', () => {
    expect(feedRow(ev('activity.changed', { activity: 'thinking' }, 'emp_a'), names)).toBeNull();
    expect(feedRow(ev('turn.tool_result', { name: 'read_inbox', ok: true, content: 'x' }, 'emp_a'), names)).toBeNull();
  });
});

describe('ActivityFeed', () => {
  it('shows history and live events newest first, each with a text label for its kind', async () => {
    mockFetch({
      'GET /api/employees': [{ id: 'emp_a', name: 'Ada' }, { id: 'emp_b', name: 'Ben' }],
      'GET /api/bootstrap': { seq: 1 },
      'GET /api/events?since=0': { events: [ev('message.created', { senderId: 'ceo', recipientId: 'emp_a', preview: 'Start please' })] },
    });
    renderWithQuery(<ActivityFeed />);
    const list = await screen.findByRole('list', { name: 'Live activity' });
    expect(await within(list).findByText('CEO → Ada')).toBeInTheDocument();
    act(() => useEvents.getState().apply(ev('message.created', { senderId: 'emp_a', recipientId: 'emp_b', preview: 'Ben, notes please' }, 'emp_a')));
    const rows = await within(list).findAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Agent');
    expect(rows[0]).toHaveTextContent('Ada → Ben');
    expect(rows[0]).toHaveTextContent('Ben, notes please');
    expect(rows[1]).toHaveTextContent('CEO');
  });

  it('marks rows from simulated (mock) employees with a SIMULATED badge, not the CEO rows', async () => {
    mockFetch({
      'GET /api/employees': [{ id: 'emp_a', name: 'Ada', provider: 'mock' }, { id: 'emp_b', name: 'Ben', provider: 'ollama' }],
      'GET /api/bootstrap': { seq: 3 },
      'GET /api/events?since=0': { events: [
        ev('message.created', { senderId: 'ceo', recipientId: 'emp_a', preview: 'go' }, 'emp_a'),
        ev('message.created', { senderId: 'emp_a', recipientId: 'emp_b', preview: 'from mock' }, 'emp_a'),
        ev('message.created', { senderId: 'emp_b', recipientId: 'emp_a', preview: 'from real' }, 'emp_b'),
      ] },
    });
    renderWithQuery(<ActivityFeed />);
    const list = await screen.findByRole('list', { name: 'Live activity' });
    await within(list).findByText('Ada → Ben');
    await waitFor(() => expect(within(list).getByText('Ada → Ben').closest('li')).toHaveTextContent('SIMULATED'));
    expect(within(list).getByText('Ben → Ada').closest('li')).not.toHaveTextContent('SIMULATED');
    expect(within(list).getByText('CEO → Ada').closest('li')).not.toHaveTextContent('SIMULATED');
  });
});

it('explains refusals and uncertain effects with employee and next action', () => {
  const budget = feedRow(ev('limits.hit', { limit: 'budget', scope: 'company', reason: 'Allowance used' }, 'emp_a'), names);
  expect(budget?.title).toContain('Ada');
  expect(budget?.body).toMatch(/Check the company budget.*Allowance used/);
  expect(feedRow(ev('limits.hit', { limit: 'taskHandoffs' }, 'emp_a'), names)?.body).toContain('CEO must choose');
  expect(feedRow(ev('system.notice', { opId: 'o' }, 'emp_a'), names)?.body).toContain('before retrying');
});
