import { ObjectiveBrief } from './ObjectiveBrief';
import { useId, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { FolderKanban, Plus } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useNames, useTasks } from '../../lib/queries';
import { PageHeader } from '../../components/PageHeader';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { Dialog, DialogContent } from '../../components/ui/dialog';
import { EmptyState } from '../../components/ui/empty-state';
import { Field, Input, Textarea } from '../../components/ui/field';
import { toast } from '../../components/ui/toast';
import { Tabs } from '../inspector/Tabs';
import { AssignTaskDialog } from '../tasks/AssignTaskDialog';
import { CodeTab } from './CodeTab';
import { DependencyGraph } from './DependencyGraph';
import { Kanban } from './Kanban';
import { TaskList } from './TaskList';
import { TeamTab } from './TeamTab';
import { useDependencies, useProjectList, useProjectMutation, type ProjectView } from './useProjects';

function NewProjectDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (p: ProjectView) => void }) {
  const id = useId();
  const [name, setName] = useState('');
  const [objective, setObjective] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useProjectMutation(() => api<ProjectView>('POST', '/api/projects', { name: name.trim(), objective: objective.trim() }), (p) => {
    setName(''); setObjective(''); setError(null);
    onOpenChange(false);
    onCreated(p);
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate(undefined, { onError: (x) => setError(x instanceof ApiError ? x.message : String(x)) });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New project" description="Add members and connect a git repository after creating it.">
        <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
          <Field id={`${id}-name`} label="Name"><Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" required /></Field>
          <Field id={`${id}-obj`} label="Objective"><Textarea id={`${id}-obj`} value={objective} onChange={(e) => setObjective(e.target.value)} maxLength={4000} /></Field>
          {error ? <p role="alert" className="text-small text-danger">{error}</p> : null}
          <div className="flex justify-end border-t border-line pt-5"><Button type="submit" variant="primary" disabled={!name.trim() || create.isPending}>Create project</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type View = 'board' | 'list' | 'graph';

function TasksTab({ project }: { project: ProjectView }) {
  const tasks = (useTasks().data ?? []).filter((t) => t.projectId === project.id);
  const deps = useDependencies(project.id);
  const scope = tasks.filter(t => t.status !== 'cancelled');
  const complete = scope.filter(t => t.status === 'completed').length;
  const blocked = scope.filter(t => t.status === 'blocked' || t.status === 'failed').length;
  const pct = scope.length ? Math.round(100 * complete / scope.length) : 0;
  const [view, setView] = useState<View>('board');
  const [planning, plan] = useState(false);
  const [assigning, setAssigning] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Task view" className="flex gap-1 rounded-sm border border-line p-0.5">
          {(['board', 'list', 'graph'] as View[]).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}
              className={cn('btn rounded-sm px-3 py-1 text-small', view === v ? 'bg-surface-2 text-ink' : 'text-muted hover:text-ink-2')}>
              {v === 'board' ? 'Board' : v === 'list' ? 'List' : 'Dependencies'}
            </button>
          ))}
        </div>
        {planning && <ObjectiveBrief projectId={project.id} close={() => plan(false)} />}
        {project.status === 'active' ? <div className="flex gap-2"><Button size="sm" onClick={() => plan(true)}>Plan objective</Button>
          <Button size="sm" variant="primary" onClick={() => setAssigning(true)}><Plus aria-hidden className="size-4" />New task</Button></div> : null}
      </div>
      {scope.length > 0 && <section aria-label="Project progress" className="rounded-lg border border-line bg-surface p-4">
        <div className="mb-3 flex flex-wrap items-center gap-3 text-small">
          <strong className="text-ink">{pct}% complete</strong>
          <span className="text-muted">{complete} of {scope.length} tasks</span>
          {blocked > 0 && <span className="text-danger">{blocked} blocked or failed</span>}
          <span className="ml-auto text-ink-2">{deps.isError ? 'Dependencies unavailable' : deps.isLoading ? 'Checking dependencies…' : (deps.data?.length ?? 0) + ' dependencies'}</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-bg-sunken"><div className="h-full bg-action" style={{width: pct + '%'}} /></div>
      </section>}
      {!tasks.length ? <p className="text-small text-muted">No tasks in this project yet.</p>
        : view === 'board' ? <Kanban tasks={tasks} deps={deps.data} />
        : view === 'list' ? <TaskList tasks={tasks} />
        : <DependencyGraph tasks={tasks} deps={deps.data ?? []} />}
      <AssignTaskDialog open={assigning} onOpenChange={setAssigning} projectId={project.id} memberIds={project.members.map((m) => m.employeeId)} />
    </div>
  );
}

function ProjectDetail({ project }: { project: ProjectView }) {
  const [tab, setTab] = useState('tasks');
  const archive = useProjectMutation(() => api<ProjectView & { worktrees?: { kept: unknown[] } }>('PATCH', `/api/projects/${project.id}`, { status: 'archived' }), (r) => {
    const kept = r.worktrees?.kept.length ?? 0;
    toast({ tone: 'ok', title: `Archived ${project.name}`, detail: kept ? `${kept} worktree(s) with uncommitted work were kept.` : 'Clean worktrees were removed; branches stay in the repository.' });
  });
  return (
    <section aria-label={project.name} className="flex w-full min-w-0 flex-col rounded-md lg:flex-1 border border-line bg-surface">
      <header className="flex items-start justify-between gap-4 border-b border-line px-6 py-5">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="flex items-center gap-2 text-h2">{project.name}{project.status === 'archived' ? <Chip>archived</Chip> : null}{project.repoPath ? <Chip>git</Chip> : null}</h2>
          {project.objective ? <p className="text-small text-ink-2">{project.objective}</p> : null}
        </div>
        {project.status === 'active' ? <Button size="sm" variant="quiet" disabled={archive.isPending} onClick={() => archive.mutate()}>Archive project</Button> : null}
      </header>
      <Tabs label="Project sections" tabs={[{ id: 'tasks', label: 'Tasks' }, { id: 'code', label: 'Code' }, { id: 'team', label: 'Team' }]} active={tab} onChange={setTab}>
        {tab === 'tasks' ? <TasksTab project={project} /> : tab === 'code' ? <CodeTab project={project} /> : <TeamTab project={project} />}
      </Tabs>
    </section>
  );
}

/** Projects: their tasks (board, list, dependency graph), code (worktrees, diffs, merges) and team. */
export function ProjectsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const name = useNames();
  const projects = useProjectList();
  const [creating, setCreating] = useState(false);
  const list = projects.data ?? [];
  const current = list.find((p) => p.id === id) ?? list.find((p) => p.status === 'active') ?? list[0];

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader title="Projects" lead="Tasks on a board, a git worktree per employee, and merges that wait for you."
        actions={<Button variant="primary" onClick={() => setCreating(true)}><Plus aria-hidden className="size-4" />New project</Button>} />
      {list.length ? (
        <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
          <nav aria-label="Projects list" className="flex w-full shrink-0 gap-1 overflow-x-auto lg:w-56 lg:flex-col">
            {list.map((p) => (
              <button key={p.id} type="button" aria-current={p.id === current?.id ? 'page' : undefined} onClick={() => navigate(`/projects/${p.id}`)}
                className={cn('btn flex flex-col items-start rounded-sm px-3 py-2 text-left', p.id === current?.id ? 'bg-surface-2 text-ink' : 'text-ink-2 hover:bg-surface')}>
                <span className="text-small font-medium">{p.name}</span>
                <span className="text-label text-muted">{p.status === 'archived' ? 'archived' : `${p.members.length} member(s)`}{p.members[0] ? ` · ${name(p.members[0].employeeId)}` : ''}</span>
              </button>
            ))}
          </nav>
          {current ? <ProjectDetail key={current.id} project={current} /> : null}
        </div>
      ) : projects.isLoading ? null : (
        <EmptyState icon={FolderKanban} title="No projects yet" action={<Button onClick={() => setCreating(true)}>New project</Button>}>
          A project groups tasks and, when you connect a git repository, gives each member their own worktree.
        </EmptyState>
      )}
      <NewProjectDialog open={creating} onOpenChange={setCreating} onCreated={(p) => navigate(`/projects/${p.id}`)} />
    </div>
  );
}
