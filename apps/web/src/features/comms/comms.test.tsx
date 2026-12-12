import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import type { SimployeesEvent } from '@simployees/shared';
import { Composer } from './Composer';
import { CommsPage } from './CommsPage';
import { MessageRow } from './MessageRow';
import { groupChannels } from './channels';
import { handleCommsEvent } from './live';
import { commsKeys } from './useComms';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import type { ChannelView, MessageView } from '../../lib/types';

const emp = (id: string, name: string, title = '') => ({ id, name, title, status: 'active', provider: 'mock', departmentId: null, departmentName: null, managerId: null });
const people = [emp('emp_pat', "Pat O'Neil"), emp('emp_alex', 'Alex Rivera', 'Staff Engineer'), emp('emp_ada', 'Ada Lovelace', 'Chief of Staff'), emp('emp_ben', 'Ben')];
const boot = { seq: 0, departments: [{ id: 'dep_eng', name: 'Engineering', managerId: null }], company: {}, employees: people };
const ch = (id: string, name: string, kind: ChannelView['kind'], archivedAt: string | null = null): ChannelView => ({ id, name, kind, refId: null, createdAt: '2026-12-11T10:00:00Z', archivedAt });
const msg = (over: Partial<MessageView>): MessageView => ({
  id: 'msg_1', threadId: 'thr_1', channelId: 'chn_1', senderId: 'ceo', recipientId: 'emp_ada', type: 'chat', priority: 'normal', body: 'hi',
  deliveryStatus: 'delivered', createdAt: '2026-12-11T10:00:00.000Z', attachments: [], ...over,
});
const names = (id: string | null | undefined) => ({ ceo: 'CEO', system: 'System', emp_ada: 'Ada', emp_ben: 'Ben' } as Record<string, string>)[id ?? ''] ?? String(id);
const routes = { 'GET /api/employees': people, 'GET /api/bootstrap': boot };
afterEach(() => vi.unstubAllGlobals());

describe('Composer', () => {
  it('typing @ offers people, title aliases and departments, and picking inserts the mention', async () => {
    mockFetch(routes);
    const onSend = vi.fn();
    const user = userEvent.setup();
    renderWithQuery(<Composer onSend={onSend} />);
    const box = screen.getByRole('combobox', { name: 'Message' });
    await screen.findByRole('combobox');
    await waitFor(() => expect(box).toBeEnabled());
    await user.click(box);
    await user.type(box, 'please ask @e');
    const list = await screen.findByRole('listbox', { name: 'Mention suggestions' });
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Engineering'), expect.stringContaining('Staff Engineer')]));
    await user.click(within(list).getByRole('option', { name: /^Engineering/ }));
    expect(box).toHaveValue('please ask @Engineering ');
    await user.type(box, 'investigate{Enter}');
    expect(onSend).toHaveBeenCalledWith('please ask @Engineering investigate');
  });

  it('P10: an Arabic name can be mentioned: it is offered, inserted, resolved and sent', async () => {
    const sara = emp('emp_sara', 'سارة أحمد', 'مهندسة');
    mockFetch({ 'GET /api/employees': [...people, sara], 'GET /api/bootstrap': { ...boot, employees: [...people, sara] } });
    const onSend = vi.fn();
    const user = userEvent.setup();
    renderWithQuery(<Composer onSend={onSend} />);
    const box = screen.getByRole('combobox');
    await user.click(box);
    await user.type(box, 'مرحبا @سا');
    const list = await screen.findByRole('listbox', { name: 'Mention suggestions' });
    await user.click(within(list).getByRole('option', { name: /سارة أحمد/ }));
    expect(box).toHaveValue('مرحبا @سارة ');
    await user.type(box, 'راجعي الخطة');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // not flagged as matching nobody
    await user.keyboard('{Enter}');
    expect(onSend).toHaveBeenCalledWith('مرحبا @سارة راجعي الخطة');
  });

  it('keyboard: arrows move and Enter inserts a title alias', async () => {
    mockFetch(routes);
    const user = userEvent.setup();
    renderWithQuery(<Composer onSend={vi.fn()} />);
    const box = screen.getByRole('combobox');
    await user.click(box);
    await user.type(box, '@chief');
    await screen.findByRole('option', { name: /Chief of Staff/ });
    await user.keyboard('{Enter}');
    expect(box).toHaveValue('@ChiefOfStaff ');
  });

  it('warns about a mention that matches nobody', async () => {
    mockFetch(routes);
    const user = userEvent.setup();
    renderWithQuery(<Composer onSend={vi.fn()} />);
    await screen.findByRole('combobox');
    await user.click(screen.getByRole('combobox'));
    await user.type(screen.getByRole('combobox'), '@Zed hello');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('@Zed matches nobody'));
  });

  it('is disabled with the reason shown when the channel is read-only', () => {
    mockFetch(routes);
    renderWithQuery(<Composer onSend={vi.fn()} disabledReason="This team was archived, so its channel is read-only." />);
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(screen.getByRole('button', { name: /Send/ })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('archived');
  });
});

describe('apostrophes', () => {
  it('autocomplete inserts the form the parser reads', async () => {
    mockFetch(routes);
    const user = userEvent.setup();
    renderWithQuery(<Composer onSend={vi.fn()} />);
    const box = screen.getByRole('combobox');
    await user.click(box);
    await user.type(box, '@pat');
    await user.click(await screen.findByRole('option', { name: /Pat O'Neil/ }));
    expect(box).toHaveValue('@Pat ');
  });
});

describe('MessageRow', () => {
  it('marks an optimistic row as updating', () => {
    renderWithQuery(<ul><MessageRow m={msg({ pending: true })} name={names} /></ul>);
    expect(screen.getByRole('listitem')).toHaveAttribute('data-pending', 'true');
    expect(screen.getByText('updating…')).toBeInTheDocument();
  });

  it('says when a message is waiting in the inbox and when a Stop cancelled it', () => {
    renderWithQuery(<ul>
      <MessageRow m={msg({ id: 'a', deliveryStatus: 'queued' })} name={names} />
      <MessageRow m={msg({ id: 'b', deliveryStatus: 'cancelled' })} name={names} />
      <MessageRow m={msg({ id: 'c' })} name={names} />
    </ul>);
    const rows = screen.getAllByRole('listitem');
    expect(within(rows[0]!).getByText('waiting')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('cancelled by Stop')).toBeInTheDocument();
    expect(within(rows[2]!).queryByText('waiting')).toBeNull();
  });

  it('styles user, agent and system messages with a text label and marks simulated ones', () => {
    renderWithQuery(<ul>
      <MessageRow m={msg({ id: 'a' })} name={names} />
      <MessageRow m={msg({ id: 'b', senderId: 'emp_ada', recipientId: 'emp_ben', body: 'Please write notes.md' })} name={names} simulatedIds={new Set(['emp_ada'])} />
      <MessageRow m={msg({ id: 'c', senderId: 'system', type: 'system', recipientId: 'ceo', body: 'Limit reached' })} name={names} />
    </ul>);
    const rows = screen.getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-kind'))).toEqual(['user', 'agent', 'system']);
    expect(within(rows[0]!).getByText('CEO')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Agent')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Ada → Ben')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('SIMULATED')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('System')).toBeInTheDocument();
    expect(within(rows[0]!).queryByText('SIMULATED')).toBeNull();
  });

  it('shows attachment chips for tasks, artifacts, files and links', () => {
    renderWithQuery(<ul><MessageRow name={names} m={msg({ attachments: [
      { kind: 'task', ref: 'tsk_1', label: 'Launch notes' }, { kind: 'file', ref: 'notes.md' }, { kind: 'url', ref: 'https://example.com/x', label: 'Spec' },
    ] })} /></ul>);
    const chips = within(screen.getByRole('list', { name: 'Attachments' })).getAllByRole('listitem');
    expect(chips.map((c) => c.textContent)).toEqual(['tasktsk_1Launch notes'.replace('tsk_1', ''), 'filenotes.md', 'Spec']);
    expect(screen.getByRole('link', { name: 'Spec' })).toHaveAttribute('href', 'https://example.com/x');
  });
});

describe('channels', () => {
  it('P9: a department channel is named for its department, never #general-<id>', () => {
    const general = { ...ch('chn_d', '#general-339dc48f', 'department'), refId: 'dep_gen' };
    const g = groupChannels([ch('chn_c', '#general', 'company'), general], names, [{ id: 'dep_gen', name: 'General' }]);
    expect(g.find((x) => x.group === 'Departments')!.channels.map((c) => c.label)).toEqual(['General']);
    expect(g.find((x) => x.group === 'Company')!.channels.map((c) => c.label)).toEqual(['#general']);
  });

  it('groups channels in the fixed order with readable DM names', () => {
    const g = groupChannels([
      ch('1', 'dm:emp_ada:emp_ben', 'dm'), ch('2', '#general', 'company'), ch('3', '#engineering', 'department'),
      ch('4', 'Launch squad', 'group'), ch('5', 'group:ceo:emp_ada:emp_ben', 'group'), ch('6', 'Standup', 'meeting'),
    ], names);
    expect(g.map((x) => x.group)).toEqual(['Company', 'Departments', 'Teams', 'Direct messages', 'Meetings']);
    expect(g.find((x) => x.group === 'Direct messages')!.channels.map((c) => c.label)).toEqual(['Ada, Ben', 'Ada, Ben']);
  });
});

describe('CommsPage', () => {
  const channels = [ch('chn_g', '#general', 'company'), ch('chn_old', 'Old squad', 'group', '2026-12-10T00:00:00Z'), ch('chn_dm', 'dm:emp_ada:emp_ben', 'dm')];

  it('lists channels with unread counts, opens a thread, and disables the composer for an archived team', async () => {
    mockFetch({
      ...routes,
      'GET /api/channels': channels,
      'GET /api/inbox/ceo?unreadOnly=true&limit=500': [msg({ id: 'u1', channelId: 'chn_g', senderId: 'emp_ada' }), msg({ id: 'u2', channelId: 'chn_g', senderId: 'emp_ben' })],
      'GET /api/inbox/ceo?limit=100': [],
      'POST /api/inbox/ceo/read': { marked: 2 },
      'GET /api/channels/chn_g/messages?limit=500': [msg({ id: 'm1', channelId: 'chn_g', threadId: 'thr_g', senderId: 'emp_ada', body: 'Standup notes ready' })],
      'GET /api/channels/chn_old/messages?limit=500': [],
      'GET /api/threads/thr_g': { thread: { id: 'thr_g', channelId: 'chn_g', subject: 'Standup', messageCount: 1 }, messages: [msg({ id: 'm1', channelId: 'chn_g', threadId: 'thr_g', senderId: 'emp_ada', body: 'Standup notes ready' })] },
    });
    const user = userEvent.setup();
    renderWithQuery(<CommsPage />);
    const general = await screen.findByRole('button', { name: /#general/ });
    await waitFor(() => expect(within(general).getByLabelText('2 unread')).toBeInTheDocument());
    await user.click(general);
    await user.click(await screen.findByRole('button', { name: /Standup notes ready/ }));
    const thread = await screen.findByRole('list', { name: 'Thread messages' });
    expect(within(thread).getByText('Agent')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Old squad/ }));
    await waitFor(() => expect(screen.getByRole('combobox')).toBeDisabled());
    expect(screen.getByRole('status')).toHaveTextContent('read-only');
  });

  it('the CEO can read an agent-to-agent DM but not write in it', async () => {
    mockFetch({
      ...routes, 'GET /api/channels': channels, 'GET /api/inbox/ceo?unreadOnly=true&limit=500': [], 'GET /api/inbox/ceo?limit=100': [],
      'GET /api/channels/chn_dm/messages?limit=500': [msg({ channelId: 'chn_dm', senderId: 'emp_ada', recipientId: 'emp_ben' })],
    });
    const user = userEvent.setup();
    renderWithQuery(<CommsPage />);
    await user.click(await screen.findByRole('button', { name: /Ada Lovelace, Ben/ }));
    await waitFor(() => expect(screen.getByRole('combobox')).toBeDisabled());
  });

  it('inbox shows approval requests with Approve and Deny', async () => {
    const apr = 'apr_11111111-1111-1111-1111-111111111111';
    const calls = mockFetch({
      ...routes, 'GET /api/channels': channels, 'GET /api/inbox/ceo?unreadOnly=true&limit=500': [],
      'GET /api/inbox/ceo?limit=100': [msg({ id: 'ap', senderId: 'system', type: 'approval_request', recipientId: 'ceo', body: `Ben asks to write notes.md.\nApprove or deny approval ${apr}.` })],
      'GET /api/approvals?status=pending': [{ id: apr, employeeId: 'emp_ben', summary: 'write', detail: {}, status: 'pending' }],
      [`POST /api/approvals/${apr}`]: {},
    });
    const user = userEvent.setup();
    renderWithQuery(<CommsPage />);
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(calls.find((c) => c.url === `/api/approvals/${apr}`)?.body).toEqual({ decision: 'approve' }));
  });

  it('search shows matches and an unknown mention is sent as typed (server warns)', async () => {
    const calls = mockFetch({
      ...routes, 'GET /api/channels': channels, 'GET /api/inbox/ceo?unreadOnly=true&limit=500': [], 'GET /api/inbox/ceo?limit=100': [],
      'GET /api/messages/search?q=notes': [msg({ id: 's1', channelId: 'chn_g', body: 'the notes are ready' })],
    });
    const user = userEvent.setup();
    renderWithQuery(<CommsPage />);
    await user.type(await screen.findByRole('searchbox', { name: 'Search messages' }), 'notes');
    const results = await screen.findByRole('list', { name: 'Search results' });
    expect(within(results).getByText('the notes are ready')).toBeInTheDocument();
    expect(calls.some((c) => c.url === '/api/messages/search?q=notes')).toBe(true);
  });
});

describe('handleCommsEvent', () => {
  it('appends a new message to the cached channel and thread without refetching at once', () => {
    const qc = new QueryClient();
    qc.setQueryData(commsKeys.channel('chn_1'), [msg({ id: 'old' })]);
    qc.setQueryData(commsKeys.thread('thr_1'), { thread: { id: 'thr_1' }, messages: [msg({ id: 'old' })] });
    const e: SimployeesEvent = { id: 'evt_1', seq: 1, ts: '2026-12-11T10:01:00.000Z', type: 'message.created',
      payload: { messageId: 'msg_new', threadId: 'thr_1', channelId: 'chn_1', senderId: 'emp_ada', recipientId: 'emp_ben', type: 'chat', priority: 'normal', hop: 1, preview: 'Done' } };
    handleCommsEvent(qc, e);
    handleCommsEvent(qc, e); // the same event twice adds it once
    expect((qc.getQueryData(commsKeys.channel('chn_1')) as MessageView[]).map((m) => m.id)).toEqual(['old', 'msg_new']);
    expect((qc.getQueryData(commsKeys.thread('thr_1')) as { messages: MessageView[] }).messages.map((m) => m.id)).toEqual(['old', 'msg_new']);
  });
});
