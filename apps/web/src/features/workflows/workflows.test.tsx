import { skillSuggestions } from './PlanReview';
import type { EmployeeView, SkillView } from '../../lib/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MODE_INFO, WORKFLOW_MODES } from '@simployees/shared';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import { CreateWorkflowDialog } from './CreateWorkflowDialog';
import { RunView } from './RunView';
import type { RunDetailView } from './useWorkflows';

const emp = (id: string, name: string) => ({ id, name, title: '', status: 'active', provider: 'mock', departmentId: null, departmentName: null, managerId: null });
const people = [emp('emp_a', 'Ada'), emp('emp_b', 'Ben')];
const modes = WORKFLOW_MODES.map((mode) => ({ mode, ...MODE_INFO[mode], available: mode !== 'gauntlet', ...(mode === 'gauntlet' ? { reason: 'not in this build' } : {}) }));
afterEach(() => vi.unstubAllGlobals());
// React Flow needs a browser layout; the graph itself is covered by the e2e spec
vi.mock('./RunGraph', () => ({ RunGraph: () => <div aria-label="Workflow graph" /> }));

describe('CreateWorkflowDialog', () => {
  it('an unavailable mode is disabled with its reason; custom JSON errors show inline and block the start', async () => {
    mockFetch({ 'GET /api/workflows/modes': modes, 'GET /api/employees': people, 'GET /api/projects': [] });
    const user = userEvent.setup();
    renderWithQuery(<CreateWorkflowDialog open onOpenChange={() => {}} onStarted={() => {}} />);
    expect(await screen.findByRole('button', { name: 'Gauntlet mode' })).toBeDisabled();
    expect(screen.getByText('Unavailable: not in this build')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Custom mode' }));
    await user.type(screen.getByLabelText('Name'), 'Mine');
    const json = screen.getByLabelText('Definition (JSON)');
    // a step that names a role that does not exist
    fireEvent.change(json, { target: { value: JSON.stringify({ mode: 'custom', objective: 'x', completion: 'all_tasks_done', limits: { maxMessages: 10, timeoutMs: 600000 }, roles: [{ key: 'doer', employeeId: 'emp_a' }], steps: [{ roleKey: 'ghost', instruction: 'Do' }] }) } });
    const problems = await screen.findByRole('list', { name: 'Definition problems' });
    expect(problems).toHaveTextContent('steps.0.roleKey: no role has the key "ghost"');
    expect(screen.getByRole('button', { name: 'Start workflow' })).toBeDisabled();
    fireEvent.change(json, { target: { value: '{ broken' } });
    expect(screen.getByText(/Not valid JSON/)).toBeInTheDocument();
  });

  it('a pipeline built in the form is sent as a valid definition', async () => {
    const calls = mockFetch({ 'GET /api/workflows/modes': modes, 'GET /api/employees': people, 'GET /api/projects': [], 'POST /api/workflows': { id: 'wfr_1' } });
    const user = userEvent.setup();
    const started = vi.fn();
    renderWithQuery(<CreateWorkflowDialog open onOpenChange={() => {}} onStarted={started} />);
    await user.click(await screen.findByRole('button', { name: 'Pipeline mode' }));
    await user.type(screen.getByLabelText('Name'), 'Launch');
    await user.type(screen.getByLabelText('Objective'), 'Ship it');
    await user.click(screen.getByRole('button', { name: 'Start workflow' }));
    await waitFor(() => expect(started).toHaveBeenCalled());
    const body = calls.find((c) => c.method === 'POST')!.body as { name: string; definition: any };
    expect(body.name).toBe('Launch');
    expect(body.definition).toMatchObject({ mode: 'pipeline', objective: 'Ship it', steps: [{ key: 'draft' }, { key: 'check', dependsOn: ['draft'] }] });
  });
});

describe('RunView', () => {
  it('shows status, budget and tasks, and the CEO approves a step from it', async () => {
    const run: RunDetailView = {
      id: 'wfr_1', workflowId: 'wf_1', name: 'Launch', mode: 'pipeline', status: 'running', note: null, startedAt: '', endedAt: null,
      progress: { done: 1, total: 2 }, budget: { used: 3, limit: 60 },
      definition: { mode: 'pipeline', objective: 'Ship it', completion: 'all_tasks_done', acceptanceCriteria: [], limits: { maxMessages: 60, timeoutMs: 600000 }, roles: [{ key: 'w', employeeId: 'emp_a' }] },
      state: {}, meeting: null, findings: [],
      tasks: [
        { id: 'tsk_1', title: '1. Draft', status: 'completed', assigneeId: 'emp_a', reviewerId: null, parentId: null, dependsOn: [] },
        { id: 'tsk_2', title: '2. Check', status: 'awaiting_approval', assigneeId: 'emp_b', reviewerId: null, parentId: null, dependsOn: ['tsk_1'] },
      ],
    };
    const calls = mockFetch({ 'GET /api/employees': people, 'GET /api/workflow-runs/wfr_1': run, 'POST /api/tasks/tsk_2/approve': {} });
    const user = userEvent.setup();
    renderWithQuery(<RunView id="wfr_1" onBack={() => {}} />);
    expect(await screen.findByLabelText('Budget: 3 of 60 messages and activations used')).toBeInTheDocument();
    const tasks = screen.getByRole('region', { name: 'Run tasks' });
    expect(within(tasks).getAllByRole('listitem')).toHaveLength(2);
    await user.click(within(tasks).getByRole('button', { name: 'Approve 2. Check' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/tasks/tsk_2/approve')).toBe(true));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });
});

it('suggests relevant skills only for people who lack them and excludes unreviewed imports', () => {
  const definition = { mode: 'team', completion: 'ceo_approves', objective: 'Add a CSV export',
    roles: [{ key: 'manager', employeeId: 'emp_a' }, { key: 'worker', employeeId: 'emp_b' }],
    acceptanceCriteria: [], limits: { maxMessages: 10, timeoutMs: 60000 } } as const;
  const skill = { name: 'CSV export', enabled: true, employeeIds: ['emp_a'] } as SkillView;
  const matches = skillSuggestions({ ...definition, roles: [...definition.roles], acceptanceCriteria: [] },
    [skill, { ...skill, untrusted: true, reviewedAt: null }, { ...skill, name: 'SEO' }, { ...skill, enabled: false }], people as unknown as EmployeeView[]);
  expect(matches.map(m => m.people.map(e => e.name))).toEqual([['Ben']]);
});
