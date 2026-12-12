import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import { KnowledgePage } from './KnowledgePage';

afterEach(() => vi.unstubAllGlobals());

const entry = (o: Record<string, unknown>) => ({
  id: 'kn_1', scope: 'company', scopeId: null, kind: 'policy', title: 'Refunds', body: 'Refund within 30 days.', tags: '', sourceRef: null,
  createdBy: 'ceo', version: 1, createdAt: '2026-12-11T10:00:00.000Z', updatedAt: '2026-12-11T10:00:00.000Z', deletedAt: null, ...o,
});
const base = {
  'GET /api/bootstrap': { seq: 0, company: {}, departments: [{ id: 'dep_ops', name: 'Ops', archivedAt: null }], employees: [] },
  'GET /api/employees': [{ id: 'emp_a', name: 'Ada' }],
  'GET /api/projects': [{ id: 'prj_1', name: 'Alpha' }],
};
const page = () => renderWithQuery(<MemoryRouter><KnowledgePage /></MemoryRouter>);

describe('KnowledgePage', () => {
  it('lists entries with kind and scope chips and a meeting source link', async () => {
    mockFetch({
      ...base,
      'GET /api/knowledge': [entry({}), entry({ id: 'kn_2', kind: 'meeting_summary', title: 'Meeting: Lisbon', createdBy: 'emp_a', sourceRef: 'meeting:mtg_1' })],
    });
    page();
    const list = await screen.findByRole('list', { name: 'Knowledge entries' });
    expect(within(list).getByText('Refunds')).toBeInTheDocument();
    expect(within(list).getByText('Meeting summary')).toBeInTheDocument();
    expect(within(list).getByText('From a meeting')).toBeInTheDocument();
    expect(within(list).getByText(/Written by Ada \(agent\)/)).toBeInTheDocument();
  });

  it('sends the search text and filters to the server', async () => {
    const calls = mockFetch({
      ...base, 'GET /api/knowledge': [], 'GET /api/knowledge?q=refund': [entry({})],
      'GET /api/knowledge?q=refund&kind=policy': [entry({})], 'GET /api/knowledge?scope=project': [], 'GET /api/knowledge?scope=project&projectId=prj_1': [],
    });
    const user = userEvent.setup();
    page();
    await user.type(await screen.findByLabelText('Search knowledge'), 'refund');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/knowledge?q=refund')).toBe(true));
    await user.selectOptions(screen.getByLabelText('Kind'), 'policy');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/knowledge?q=refund&kind=policy')).toBe(true));
    await user.selectOptions(screen.getByLabelText('Scope'), 'project');
    await user.selectOptions(screen.getByLabelText('Which one'), 'prj_1');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/knowledge?q=refund&scope=project&kind=policy&projectId=prj_1')).toBe(true));
  });

  it('creates a policy', async () => {
    const calls = mockFetch({ ...base, 'GET /api/knowledge': [], 'POST /api/knowledge': entry({}) });
    const user = userEvent.setup();
    page();
    await user.click((await screen.findAllByRole('button', { name: 'New entry' }))[0]!);
    const dlg = await screen.findByRole('dialog', { name: 'New entry' });
    await user.type(within(dlg).getByLabelText('Title'), 'Refunds');
    await user.type(within(dlg).getByLabelText('Text'), 'Refund within 30 days.');
    await user.click(within(dlg).getByRole('button', { name: 'Create entry' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ title: 'Refunds', body: 'Refund within 30 days.', tags: '', kind: 'policy', scope: 'company', scopeId: null }));
  });

  it('shows version history of an entry', async () => {
    mockFetch({
      ...base, 'GET /api/knowledge': [entry({ version: 2, body: 'Refund within 30 days.' })],
      'GET /api/knowledge/kn_1/versions': [{ knowledgeId: 'kn_1', version: 1, title: 'Refunds', body: 'Refund within 14 days.', tags: '', changedBy: 'ceo', createdAt: '2026-12-11T11:00:00.000Z' }],
    });
    const user = userEvent.setup();
    page();
    await user.click(await screen.findByText('Refunds'));
    await user.click(await screen.findByRole('button', { name: 'Version history' }));
    expect(await screen.findByText('Refund within 14 days.')).toBeInTheDocument();
  });
});
