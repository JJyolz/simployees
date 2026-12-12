import { MODE_INFO } from '@simployees/shared';
import { contractsFor } from '../../lib/contracts';
import { ObjectiveBrief } from './ObjectiveBrief';
import { ServerContracts } from '../../lib/contracts';
import { useMode } from '../demo/mode';
import { TaskActions } from './TaskActions';
import { RestoreWorktree } from './RestoreWorktree';
import { Evidence } from './Deliverables';
import type { WorktreeView } from './useProjects';
import { Link, MemoryRouter } from 'react-router';
import { Deliverables } from './Deliverables';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockFetch } from '../../test/fetch';
import { renderWithQuery } from '../../test/render';
import type { TaskView } from '../../lib/types';
import { CodeTab } from './CodeTab';
import { DiffViewer } from './DiffViewer';
import { Kanban } from './Kanban';
import type { ProjectView } from './useProjects';

afterEach(() => vi.unstubAllGlobals());

const task = (over: Partial<TaskView> = {}): TaskView => ({
  id: 'tsk_1', projectId: 'prj_1', title: 'Login form', description: '', status: 'in_progress', priority: 'normal', assigneeId: 'emp_a',
  reviewerId: null, createdBy: 'ceo', requiresApproval: true, createdAt: '2026-12-11T10:00:00Z', updatedAt: '2026-12-11T10:00:00Z', ...over,
});
const project = (over: Partial<ProjectView> = {}): ProjectView => ({
  id: 'prj_1', name: 'Shop', description: '', objective: '', kind: 'code', repoPath: null, defaultBranch: 'main', testCommand: null,
  status: 'active', createdAt: '', archivedAt: null, remoteUrl: null, protectedBranches: ['main'], members: [{ employeeId: 'emp_a', role: 'member' }], ...over,
});
const conflict = (message: string) => new Response(JSON.stringify({ error: { code: 'conflict', message } }), { status: 409 });

describe('Kanban', () => {
  it('shows tasks by status and the server reason for an illegal move', async () => {
    const calls = mockFetch({
      'GET /api/employees': [{ id: 'emp_a', name: 'Ada' }],
      'POST /api/tasks/tsk_1/status': () => conflict('Cannot move a task from in_progress to backlog.'),
    });
    const user = userEvent.setup();
    renderWithQuery(<Kanban tasks={[task()]} />);
    expect(within(screen.getByRole('region', { name: 'In progress' })).getByText('Login form')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Move Login form'), 'backlog');
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot move a task from in_progress to backlog.');
    expect(calls.find((c) => c.url === '/api/tasks/tsk_1/status')?.body).toEqual({ status: 'backlog' });
  });
});

describe('DiffViewer', () => {
  it('renders diff text as text, never as markup', () => {
    renderWithQuery(<DiffViewer diff={{ branch: 'simployees/ada', base: 'main', stat: '', tooLarge: false, diff: '+<img src=x onerror=alert(1)>\n-old' }} />);
    expect(screen.getByText('+<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });

  it('says when the diff is too large', () => {
    renderWithQuery(<DiffViewer diff={{ branch: 'b', base: 'main', stat: ' big.txt | 400000 +', tooLarge: true, diff: '' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('too large');
  });
});

describe('CodeTab', () => {
  it('connects a repository and shows the server error when it is not one', async () => {
    const calls = mockFetch({
      'GET /api/employees': [{ id: 'emp_a', name: 'Ada' }],
      'POST /api/projects/prj_1/connect': (b: any) => (b.path === 'C:\\code\\shop' ? project({ repoPath: b.path }) : new Response(JSON.stringify({ error: { code: 'invalid', message: 'That folder is not inside a git repository with a working tree.' } }), { status: 400 })),
    });
    const user = userEvent.setup();
    renderWithQuery(<CodeTab project={project()} />);
    await user.type(screen.getByLabelText('Repository folder'), 'C:\\nope');
    await user.click(screen.getByRole('button', { name: 'Connect repository' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not inside a git repository');
    await user.clear(screen.getByLabelText('Repository folder'));
    await user.type(screen.getByLabelText('Repository folder'), 'C:\\code\\shop');
    await user.click(screen.getByRole('button', { name: 'Connect repository' }));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/projects/prj_1/connect')).toHaveLength(2));
  });

  it('lists worktrees and asks for a merge; the merge waits for an approval', async () => {
    const calls = mockFetch({
      'GET /api/employees': [{ id: 'emp_a', name: 'Ada' }],
      'GET /api/approvals?status=pending': [],
      'GET /api/projects/prj_1/worktrees': [{ id: 'ws_1', projectId: 'prj_1', employeeId: 'emp_a', path: 'C:\\d\\w', branch: 'simployees/ada-123456', baseBranch: 'main', createdAt: '', ahead: 2, dirty: false, lastMerge: { status: 'conflicts', note: 'conflicts in: a.txt', at: '2026-12-11T10:00:00Z' } }],
      'GET /api/projects/prj_1/history?branch=main': [{ sha: 'abcdef1234', author: 'Owner', date: '', subject: 'initial' }],
      'GET /api/projects/prj_1/test-runs': [],
      'POST /api/projects/prj_1/worktrees/emp_a/merge-request': { id: 'apr_1', kind: 'merge', status: 'pending' },
    });
    const user = userEvent.setup();
    renderWithQuery(<CodeTab project={project({ repoPath: 'C:\\code\\shop' })} />);
    const list = await screen.findByRole('list', { name: 'Worktrees' });
    expect(within(list).getByText('simployees/ada-123456')).toBeTruthy();
    expect(within(list).getByText('2 ahead')).toBeTruthy();
    expect(within(list).getByLabelText("Last merge of Ada's branch")).toHaveTextContent('Conflicts');
    expect(within(list).getByText('conflicts in: a.txt')).toBeTruthy();
    expect(await screen.findByText('initial')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Request merge' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/merge-request'))).toBe(true));
  });
});

it('previews evidence as inert text and searches tasks by owner', async () => {
  mockFetch({
    'GET /api/tasks': [task({ status: 'completed' })],
    'GET /api/projects': [project()],
    'GET /api/employees': [{ id: 'emp_a', name: 'Ana' }],
    'GET /api/tasks/tsk_1': { evidence: [{ id: 'one', kind: 'artifact', summary: 'Report', data: { content: '<script>demo</script>' } }] },
  });
  renderWithQuery(<MemoryRouter><Deliverables /></MemoryRouter>);
  expect(await screen.findByText('<script>demo</script>')).toBeInTheDocument();
  const user = userEvent.setup();
  const input = screen.getByLabelText('Find a deliverable');
  await user.type(input, 'Ana');
  expect(screen.getByText('Report')).toBeInTheDocument();
  await user.type(input, 'xxx');
  expect(screen.queryByText('Report')).toBeNull();
});

it('opens the requested inbox task even when filters exclude it and never substitutes a different task', async () => {
  mockFetch({
    'GET /api/tasks': [task({ status: 'completed' }), task({ id: 'tsk_b', title: 'Deploy', status: 'blocked' })],
    'GET /api/projects': [], 'GET /api/employees': [],
    'GET /api/tasks/tsk_1': { evidence: [] }, 'GET /api/tasks/tsk_b': { evidence: [] },
  });
  renderWithQuery(<MemoryRouter>
    <Link to="/deliverables?task=tsk_b">Open blocker</Link>
    <Link to="/deliverables?task=missing">Open deleted</Link>
    <Deliverables />
  </MemoryRouter>);
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Login form' });
  await user.type(screen.getByLabelText('Find a deliverable'), 'Login');
  await user.click(screen.getByText('Open blocker'));
  expect(await screen.findByRole('heading', { name: 'Deploy' })).toBeInTheDocument();
  await user.click(screen.getByText('Open deleted'));
  expect(screen.queryByLabelText('Task preview')).toBeNull();
  await user.click(screen.getByText('Show all tasks'));
  expect(await screen.findByLabelText('Task preview')).toBeInTheDocument();
});

it('names unfinished prerequisites on the board', () => {
  mockFetch({ 'GET /api/employees': [] });
  renderWithQuery(<Kanban tasks={[task(), task({ id: 'tsk_2', title: 'Ship' })]}
    deps={[{ taskId: 'tsk_2', dependsOnId: 'tsk_1' }]} />);
  expect(screen.getByText('Waiting on Login form')).toBeInTheDocument();
});

const features = { objectivePlan: true, correctedStats: true, monthlyBudgets: true, restore: true, requiredEvidence: true, nudge: true };
const people = [{ id: 'emp_a', name: 'Ada', status: 'active' }, { id: 'emp_b', name: 'Ben', status: 'active' }];
const ws: WorktreeView = {
  id: 'w', projectId: 'prj_1', employeeId: 'emp_a', path: 'temp', branch: 'ada', baseBranch: 'main', createdAt: '',
  ahead: 1, dirty: true, lastMerge: { status: 'refused', note: 'Base moved', at: '' },
};

it.each([false, true])('previews and edits before dispatch, evidence support %s', async supported => {
  const calls = mockFetch({
    'GET /api/employees': people, 'GET /api/tasks': [task()],
    'GET /api/projects': [project({ repoPath: 'sample', members: people.map(e => ({ employeeId: e.id, role: 'member' })) })],
    'POST /api/tasks': task(),
  });
  const user = userEvent.setup();
  const draft = <ObjectiveBrief projectId="prj_1" initial="Ship" close={() => {}} />;
  renderWithQuery(supported ? <ServerContracts.Provider value={features}>{draft}</ServerContracts.Provider> : draft);
  await screen.findByText(/Login form/);
  await user.selectOptions(screen.getByLabelText('Proposed owner'), 'emp_a');
  await user.selectOptions(screen.getByLabelText('Reviewer'), 'emp_b');
  await user.type(screen.getByLabelText('Acceptance criteria'), 'Works on mobile');
  await user.click(screen.getByLabelText(/Login form/));
  if (supported) await user.click(screen.getByLabelText('Commit and passing test run'));
  else expect(screen.getByText(/Enforcement unavailable/)).toBeVisible();
  await user.click(screen.getByText('Preview task'));
  expect(calls.some(c => c.method === 'POST')).toBe(false);
  await user.click(screen.getByText('Edit draft'));
  await user.type(screen.getByLabelText('Objective'), ' today');
  await user.click(screen.getByText('Preview task'));
  await user.click(screen.getByText('Dispatch task'));
  expect(calls.filter(c => c.method === 'POST').map(c => c.body)).toEqual([{
    title: 'Ship today', description: '', projectId: 'prj_1', assigneeId: 'emp_a', reviewerId: 'emp_b',
    acceptanceCriteria: ['Works on mobile'], dependsOn: ['tsk_1'], requiresApproval: true,
    ...(supported ? { requiredEvidence: ['file_change', 'test_result'] } : {}),
  }]);
});

it('never infers verification from a submitted passing test, and shows rejected branch merges', async () => {
  mockFetch({
    'GET /api/tasks/tsk_1': { task: task(), evidence: [{ id: 'x', kind: 'test_result', data: { exitCode: 0 }, summary: 'All green' }] },
    'GET /api/tasks': [task()], 'GET /api/projects': [project()], 'GET /api/projects/prj_1/worktrees': [ws], 'GET /api/employees': people,
  });
  renderWithQuery(<Evidence id="tsk_1" />);
  expect(await screen.findByText('Unverified')).toBeVisible();
  expect(await screen.findByText(/Last branch merge refused/)).toHaveTextContent('Base moved');
  expect(screen.queryByText('Remind about this task')).toBeNull();
});

it.each(['verified', 'failed'])('renders the server verdict %s and its provenance', async status => {
  mockFetch({
    'GET /api/tasks/tsk_1': { task: task(), evidence: [], verification: { status, requiredEvidence: ['test_result'],
      reasons: status === 'failed' ? ['Stale run', 'Missing commit'] : [], commitSha: 'abc123', testRunId: 'r2' } },
    'GET /api/tasks': [task()], 'GET /api/projects': [], 'GET /api/employees': people,
  });
  renderWithQuery(<Evidence id="tsk_1" />);
  expect(await screen.findByText('Commit abc123')).toBeVisible();
  if (status === 'verified') {
    expect(screen.getByText('Verified')).toBeVisible();
    expect(screen.getByText('Passing run r2')).toBeVisible();
  } else {
    expect(screen.getByText('Stale run')).toBeVisible();
    expect(screen.getByText('Missing commit')).toBeVisible();
    expect(screen.queryByText(/Passing run/)).toBeNull();
  }
});

it('retries a task reminder with the same id, then blocks duplicates', async () => {
  let first = true;
  const calls = mockFetch({ 'GET /api/employees': people, 'POST /api/tasks/tsk_1/nudge': () => {
    if (first) { first = false; return conflict('Pending'); }
    return { status: 'already_queued', employeeId: 'emp_b' };
  } });
  renderWithQuery(<ServerContracts.Provider value={features}><TaskActions task={task({ status: 'in_review', reviewerId: 'emp_b' })} /></ServerContracts.Provider>);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Task note'), 'Please review');
  const button = screen.getByText('Remind about this task');
  await user.click(button);
  await screen.findByText('Pending');
  await user.dblClick(button);
  expect(await screen.findByText('Already queued · Ben')).toBeVisible();
  const posts = calls.filter(c => c.method === 'POST');
  expect(posts).toHaveLength(2);
  expect(posts[0]?.body).toEqual({ note: 'Please review', requestId: expect.any(String) });
  expect(posts[1]?.body).toEqual(posts[0]?.body);
  expect(button).toBeDisabled();
});

it('sends the requested corrections to the task rejection route', async () => {
  const calls = mockFetch({ 'GET /api/employees': people, 'POST /api/tasks/tsk_1/reject': {} });
  renderWithQuery(<TaskActions task={task({ status: 'awaiting_approval' })} />);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Task note'), 'Rerun tests');
  await user.click(screen.getByText('Send back for corrections'));
  expect(calls.find(c => c.method === 'POST')).toMatchObject({ url: '/api/tasks/tsk_1/reject', body: { note: 'Rerun tests' } });
});

it('requires confirmation, explains busy refusals and shows the backup ref and SHA', async () => {
  let busy = true;
  const calls = mockFetch({ 'POST /api/projects/prj_1/worktrees/emp_a/restore': () => busy ? conflict('Employee busy') :
    { backupRef: 'refs/simployees/backups/ada/now', sha: 'abcdef', files: ['file'] } });
  renderWithQuery(<ServerContracts.Provider value={features}><RestoreWorktree project={project()} ws={ws} who="Ada" /></ServerContracts.Provider>);
  const user = userEvent.setup();
  await user.click(screen.getByText('Restore worktree'));
  expect(screen.getByText(/Shop · Ada/)).toBeVisible();
  expect(calls).toHaveLength(0);
  await user.click(screen.getByText('Confirm restore'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Stop the employee');
  busy = false;
  await user.click(screen.getByText('Confirm restore'));
  expect(await screen.findByRole('status')).toHaveTextContent('refs/simployees/backups/ada/now · SHA abcdef');
});

it('keeps restore unavailable on legacy and demo connections', () => {
  const action = <RestoreWorktree project={project()} ws={ws} who="Ada" />;
  const view = renderWithQuery(action);
  expect(screen.queryByText('Restore worktree')).toBeNull();
  view.unmount();
  useMode.setState({ mode: 'demo' });
  try {
    renderWithQuery(<ServerContracts.Provider value={features}>{action}</ServerContracts.Provider>);
    expect(screen.getByText(/unavailable in demo/)).toBeVisible();
    expect(screen.queryByText('Restore worktree')).toBeNull();
  } finally { useMode.setState({ mode: 'live' }); }
});

it('uses explicit capabilities even when a provider advertises billing', () => {
  expect(contractsFor(true, {})).toEqual({ correctedStats: false, restore: false, monthlyBudgets: false, requiredEvidence: false, nudge: false, objectivePlan: false, proposals: false, overnight: false, isolation: undefined, cliConnector: false });
  expect(contractsFor(false, { p0: true, objectivePlan: true })).toMatchObject({ restore: true, objectivePlan: true, nudge: false });
});

const planRoutes = {
  'GET /api/employees': people, 'GET /api/tasks': [],
  'GET /api/projects': [project({ repoPath: 'sample', members: people.map(e => ({ employeeId: e.id, role: 'member' })) })],
  'GET /api/workflows/modes': Object.entries(MODE_INFO).map(([mode,info]) => ({ ...info, mode, available: true })),
  'POST /api/workflows': { id: 'run' },
};

it.each(['Manager-led', 'Step by step', 'Engineering review'])('requires preview before starting %s', async label => {
  const calls = mockFetch(planRoutes);
  const user = userEvent.setup();
  renderWithQuery(<MemoryRouter><ObjectiveBrief projectId="prj_1" initial="Ship" close={() => {}} /></MemoryRouter>);
  await user.click(screen.getByText(label));
  await user.type(screen.getByLabelText('Acceptance criteria'), 'Tests pass');
  await user.click(screen.getByText('Set up plan'));
  await user.click(await screen.findByText('Preview plan'));
  await screen.findByLabelText('Dispatch summary');
  expect(calls.some(c => c.method === 'POST')).toBe(false);
  await user.click(screen.getByText('Dispatch plan'));
  const posts = calls.filter(c => c.method === 'POST');
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ url: '/api/workflows', body: { definition: { projectId: 'prj_1',
    completion: label === 'Manager-led' ? 'ceo_approves' : 'all_tasks_done', acceptanceCriteria: ['Tests pass'] } } });
});

it('rejects a proposed pipeline for the wrong project without starting a run', async () => {
  const calls = mockFetch({ ...planRoutes, 'POST /api/objectives/plan': {
    name: 'Foreign', warnings: [], definition: { projectId: 'other', mode: 'pipeline', objective: 'Ship',
      roles: [{ key: 'spec', employeeId: 'emp_a' }], steps: [{ roleKey: 'spec', instruction: 'Plan' }],
      limits: { maxMessages: 5, timeoutMs: 60000 }, completion: 'all_tasks_done' },
  } });
  const user = userEvent.setup();
  renderWithQuery(<ServerContracts.Provider value={features}><ObjectiveBrief projectId="prj_1" initial="Ship" close={() => {}} /></ServerContracts.Provider>);
  await user.click(screen.getByText('Draft for me'));
  await user.selectOptions(screen.getByLabelText('Planning manager'), 'emp_a');
  await user.click(screen.getByText('Draft plan'));
  expect(await screen.findByRole('alert')).toHaveTextContent('does not match');
  expect(calls.filter(c => c.method === 'POST').map(c => c.url)).toEqual(['/api/objectives/plan']);
});

it('only rolls back the selected snapshot after confirmation and reports the kept files', async () => {
  const base = '/api/projects/prj_1/worktrees/emp_a';
  const sha = '1'.repeat(40);
  const calls = mockFetch({
    ['GET ' + base + '/snapshots']: [{ ref: 'refs/simployees/snapshot', sha, kind: 'turn', at: '2026-12-12T00:00:00Z' }],
    ['POST ' + base + '/rollback']: { restoredTo: sha, backupRef: 'refs/simployees/backups/safe', backupSha: '2'.repeat(40) },
  });
  const user = userEvent.setup();
  renderWithQuery(<ServerContracts.Provider value={features}><RestoreWorktree project={project()} ws={ws} who="Ada" /></ServerContracts.Provider>);
  await user.click(screen.getByText('Snapshots'));
  await user.click(await screen.findByText('Review rollback'));
  expect(screen.getByText(/Shop · Ada/)).toBeVisible();
  await user.click(screen.getByText('Back'));
  expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
  await user.click(screen.getByText('Review rollback'));
  await user.click(screen.getByText('Confirm rollback'));
  expect(await screen.findByRole('status')).toHaveTextContent('refs/simployees/backups/safe');
  expect(calls.filter(c => c.method === 'POST')).toMatchObject([{ url: base + '/rollback', body: { sha } }]);
});
