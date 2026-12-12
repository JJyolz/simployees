import { BRAND, TAGLINE } from '../../lib/brand';
import { BrandMark } from '../../components/BrandMark';
import skyline from '../../office/waterfront.png';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, FlaskConical, RefreshCw } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { keys, useBootstrap, useEmployees, useProviders, useSettings, useTasks } from '../../lib/queries';
import { HireDialog } from '../../components/HireDialog';
import { Button } from '../../components/ui/button';
import { Chip } from '../../components/ui/chip';
import { Field, Input } from '../../components/ui/field';
import { Toaster } from '../../components/ui/toast';
import { ApiKeyPanel } from '../settings/ApiKeyPanel';
import { AssignTaskDialog } from '../tasks/AssignTaskDialog';
import { switchMode } from '../demo/mode';
import type { ProjectView } from '../projects/useProjects';
import { useWizard, useWizardProgress } from './useWizard';

/** The six first-run steps, in the order of the directive (§25). */
export const STEPS = ['Name your company', 'Choose a provider', 'Hire your first employee', 'Connect a project', 'Assign the first task', 'Watch them work'];
const UNNAMED = 'My Company';
const errText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));

function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  return <p role="alert" className="rounded-sm border border-[rgb(242_109_109/0.35)] bg-danger-soft px-3 py-2 text-small text-danger">{errText(error)}</p>;
}

function StepShell({ step, title, lead, children, footer }: { step: number; title: string; lead: ReactNode; children?: ReactNode; footer: ReactNode }) {
  return (
    <section aria-labelledby="wizard-step-title" className="flex max-w-[640px] flex-col gap-6">
      <div className="flex flex-col gap-2">
        {step === 1 && <img alt="" src={skyline} className="mb-3 h-36 w-full rounded-lg object-cover" />}
        <div className="mb-1 flex gap-1.5" aria-hidden>
          {STEPS.map((s, i) => <span key={s} className={cn('h-1 flex-1 rounded-full', i < step ? 'bg-action' : 'bg-surface-2')} />)}
        </div>
        <p className="font-mono text-label text-muted">Step {step} of {STEPS.length}</p>
        <h1 id="wizard-step-title" className="text-h1">{title}</h1>
        <p className="max-w-[60ch] text-read text-ink-2">{lead}</p>
      </div>
      {children}
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">{footer}</div>
    </section>
  );
}

function CompanyStep({ next }: { next: () => void }) {
  const id = useId();
  const qc = useQueryClient();
  const boot = useBootstrap();
  const current = boot.data?.company.name;
  const [name, setName] = useState('');
  useEffect(() => { if (current && current !== UNNAMED) setName((n) => n || current); }, [current]);
  const save = useMutation({
    mutationFn: () => api('PATCH', '/api/company', { name: name.trim() }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: keys.bootstrap }); next(); },
  });
  const demo = useMutation({ mutationFn: () => switchMode('demo') });
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim()) save.mutate(); };
  return (
    <form onSubmit={submit} noValidate>
      <StepShell step={1} title="Name your company" lead="Start with a name, choose a model, then hire your first employee. You can rename your company later."
        footer={<>
          <Button type="submit" variant="primary" disabled={!name.trim() || save.isPending}>{save.isPending ? 'Saving…' : 'Continue'}</Button>
          <Button variant="secondary" onClick={() => demo.mutate()} disabled={demo.isPending}>
            <FlaskConical className="size-4" aria-hidden />
            {demo.isPending ? 'Opening the demo…' : 'Explore the demo company instead'}
          </Button>
        </>}>
        <Field id={`${id}-name`} label="Company name">
          <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Acme Labs" autoComplete="off" autoFocus />
        </Field>
        <p className="rounded-md border border-line bg-surface p-4 text-small text-ink-2"><strong className="text-ink">Want a tour first?</strong> The demo has a staffed office, projects and sample decisions. It runs without an AI provider.</p>
        <Problem error={save.error ?? demo.error} />
      </StepShell>
    </form>
  );
}

function ProviderStep({ next, back, error }: { next: () => void; back: () => void; error: unknown }) {
  const providers = useProviders();
  const settings = useSettings();
  const list = providers.data ?? [];
  const anyAvailable = list.some((p) => p.available);
  const model = settings.data?.defaultModel ?? 'qwen2.5:7b';
  return (
    <StepShell step={2} title="Choose a provider" lead="Employees think with a model. Ollama runs free on this computer; Claude needs an Anthropic API key. You need at least one that works."
      footer={<>
        <Button variant="primary" onClick={next} disabled={!anyAvailable}>Continue</Button>
        <Button variant="quiet" onClick={back}>Back</Button>
        <Button variant="secondary" onClick={() => void providers.refetch()} disabled={providers.isFetching}>
          <RefreshCw className={cn('size-4', providers.isFetching && 'animate-spin')} aria-hidden />
          {providers.isFetching ? 'Checking…' : 'Check again'}
        </Button>
        {!anyAvailable && !providers.isLoading ? <p className="text-small text-muted">No provider works yet. Set one up below, then check again.</p> : null}
      </>}>
      <ul aria-label="Providers" className="flex flex-col gap-3">
        {providers.isLoading ? <li className="text-small text-muted">Checking providers…</li> : null}
        {list.map((p) => (
          <li key={p.id} className="flex flex-col gap-2 rounded-sm border border-line bg-surface px-4 py-3">
            <span className="flex items-center justify-between gap-3">
              <span className="text-body font-medium text-ink">{p.label}</span>
              <Chip tone={p.available ? 'good' : 'bad'}>{p.available ? 'Available' : 'Unavailable'}</Chip>
            </span>
            <span className="text-small text-ink-2">{p.detail}</span>
            {p.id === 'ollama' && !p.available ? (
              <span className="text-small text-ink-2">
                Install Ollama from ollama.com and start it, then get the model with{' '}
                <code className="rounded-sm bg-bg-sunken px-1.5 py-0.5 font-mono text-label text-ink">ollama pull {model}</code>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {list.some((p) => p.id === 'claude-sdk') ? <ApiKeyPanel /> : null}
      <Problem error={error} />
    </StepShell>
  );
}

function HireStep({ next, back, error }: { next: () => void; back: () => void; error: unknown }) {
  const employees = useEmployees();
  const [open, setOpen] = useState(false);
  const hired = employees.data ?? [];
  return (
    <StepShell step={3} title="Hire your first employee" lead="Choose a role, department and model. Work starts when you assign a task."
      footer={<>
        <Button variant="primary" onClick={next} disabled={!hired.length}>Continue</Button>
        <Button variant="quiet" onClick={back}>Back</Button>
      </>}>
      <div className="flex flex-col items-start gap-3">
        <Button variant={hired.length ? 'secondary' : 'primary'} onClick={() => setOpen(true)}>{hired.length ? 'Hire another' : 'Hire an employee'}</Button>
        {hired.length ? (
          <ul aria-label="Hired" className="flex flex-col gap-1.5">
            {hired.map((e) => <li key={e.id} className="flex items-center gap-2 text-small text-ink"><Check aria-hidden className="size-4 text-[var(--act-completed)]" />{e.name} · <span className="text-ink-2">{e.role}</span></li>)}
          </ul>
        ) : null}
      </div>
      <HireDialog open={open} onOpenChange={setOpen} />
      <Problem error={error} />
    </StepShell>
  );
}

function ProjectStep({ next, back }: { next: () => void; back: () => void }) {
  const id = useId();
  const [path, setPath] = useState('');
  const [projectId, setProjectId] = useState<string | null>(null);
  const connect = useMutation({
    mutationFn: async () => {
      const folder = path.trim();
      let pid = projectId;
      if (!pid) {
        const name = folder.split(/[\\/]/).filter(Boolean).pop() ?? 'First project';
        pid = (await api<ProjectView>('POST', '/api/projects', { name })).id;
        setProjectId(pid);
      }
      return api<ProjectView>('POST', `/api/projects/${pid}/connect`, { path: folder });
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (path.trim()) connect.mutate(); };
  const done = connect.data;
  return (
    <form onSubmit={submit} noValidate>
      <StepShell step={4} title="Connect a project" lead="Point Simployees at a git repository on this computer. Each employee then works in their own copy (a worktree) and nothing is merged without you. You can skip this."
        footer={<>
          {done ? <Button variant="primary" onClick={next}>Continue</Button> : <Button variant="secondary" onClick={next}>Skip for now</Button>}
          <Button variant="quiet" onClick={back}>Back</Button>
        </>}>
        <Field id={`${id}-path`} label="Repository folder" hint="The full path, like C:\code\my-app. Simployees checks that it is a git repository.">
          <Input id={`${id}-path`} value={path} onChange={(e) => setPath(e.target.value)} maxLength={500} placeholder="C:\code\my-app" autoComplete="off" spellCheck={false} />
        </Field>
        <div><Button type="submit" variant={done ? 'secondary' : 'primary'} disabled={!path.trim() || connect.isPending}>{connect.isPending ? 'Checking…' : 'Connect repository'}</Button></div>
        {done ? (
          <p role="status" className="flex items-center gap-2 text-small text-ink">
            <Check aria-hidden className="size-4 text-[var(--act-completed)]" />
            Connected <code className="font-mono text-label">{done.repoPath}</code> on branch <code className="font-mono text-label">{done.defaultBranch}</code>
          </p>
        ) : null}
        <Problem error={connect.error} />
      </StepShell>
    </form>
  );
}

function TaskStep({ next, back }: { next: () => void; back: () => void }) {
  const tasks = useTasks();
  const [open, setOpen] = useState(false);
  const assigned = tasks.data ?? [];
  return (
    <StepShell step={5} title="Assign the first task" lead="Say what you want done. The employee starts a turn right away; you approve the result."
      footer={<>
        {assigned.length ? <Button variant="primary" onClick={next}>Continue</Button> : <Button variant="secondary" onClick={next}>Skip for now</Button>}
        <Button variant="quiet" onClick={back}>Back</Button>
      </>}>
      <div className="flex flex-col items-start gap-3">
        <Button variant={assigned.length ? 'secondary' : 'primary'} onClick={() => setOpen(true)}>{assigned.length ? 'Assign another task' : 'Assign a task'}</Button>
        {assigned.length ? (
          <ul aria-label="Assigned tasks" className="flex flex-col gap-1.5">
            {assigned.map((t) => <li key={t.id} className="flex items-center gap-2 text-small text-ink"><Check aria-hidden className="size-4 text-[var(--act-completed)]" />{t.title}</li>)}
          </ul>
        ) : null}
      </div>
      <AssignTaskDialog open={open} onOpenChange={setOpen} />
    </StepShell>
  );
}

function DoneStep({ finish, back, busy }: { finish: () => void; back: () => void; busy: boolean }) {
  return (
    <StepShell step={6} title="Watch them work" lead="Headquarters shows every employee live: who is coding, reading, talking or waiting for you. Approvals pop up as they come in."
      footer={<>
        <Button variant="primary" onClick={finish} disabled={busy}>Go to Headquarters</Button>
        <Button variant="quiet" onClick={back}>Back</Button>
      </>} />
  );
}

/** First-run setup for the live company. Progress is saved on the server, so a reload resumes the same step. */
export function Wizard() {
  const navigate = useNavigate();
  const boot = useBootstrap();
  const wizard = useWizard();
  const progress = useWizardProgress();
  const step = wizard.data?.step ?? 1;
  if (boot.data?.mode === 'demo') return <Navigate to="/hq" replace />;

  const go = (to: number) => progress.mutate({ step: to });
  const finish = () => progress.mutate({ done: true }, { onSuccess: () => navigate('/hq') });
  const stepError = progress.error;

  return (
    <div className="flex min-h-full bg-bg">
      <aside className="hidden w-[300px] shrink-0 flex-col gap-8 border-r border-line bg-bg-sunken px-8 py-10 md:flex">
        <div className="flex flex-col gap-2">
          <p className="flex items-center gap-2 text-h3 font-medium tracking-[-0.02em] text-ink"><BrandMark className="size-7" color="var(--action)" />{BRAND}</p>
          <p className="text-small text-muted">{TAGLINE}</p>
        </div>
        <ol aria-label="Setup steps" className="flex flex-col gap-1">
          {STEPS.map((label, i) => {
            const n = i + 1;
            const state = n < step ? 'done' : n === step ? 'current' : 'todo';
            return (
              <li key={label} aria-current={state === 'current' ? 'step' : undefined}
                className={cn('flex items-center gap-3 rounded-sm px-3 py-2 text-small', state === 'current' ? 'bg-surface text-ink' : state === 'done' ? 'text-ink-2' : 'text-muted')}>
                <span aria-hidden className={cn('grid size-6 shrink-0 place-items-center rounded-full border font-mono text-label',
                  state === 'current' ? 'border-action text-action' : state === 'done' ? 'border-[var(--act-completed)] text-[var(--act-completed)]' : 'border-line-strong')}>
                  {state === 'done' ? <Check className="size-3.5" /> : n}
                </span>
                {label}
              </li>
            );
          })}
        </ol>
      </aside>
      <main id="main" className="flex-1 overflow-y-auto px-8 py-12 md:px-16">
        {wizard.isLoading ? <p className="text-small text-muted">Loading…</p> : null}
        {wizard.isError ? <Problem error={wizard.error} /> : null}
        {wizard.data ? (
          step === 1 ? <CompanyStep next={() => go(2)} />
          : step === 2 ? <ProviderStep next={() => go(3)} back={() => go(1)} error={stepError} />
          : step === 3 ? <HireStep next={() => go(4)} back={() => go(2)} error={stepError} />
          : step === 4 ? <ProjectStep next={() => go(5)} back={() => go(3)} />
          : step === 5 ? <TaskStep next={() => go(6)} back={() => go(4)} />
          : <DoneStep finish={finish} back={() => go(5)} busy={progress.isPending} />
        ) : null}
      </main>
      <Toaster />
    </div>
  );
}
