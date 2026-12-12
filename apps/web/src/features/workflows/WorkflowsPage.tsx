import { SimulatedBadge } from '../../components/SimulatedBadge';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Plus, Workflow } from 'lucide-react';
import { MODE_INFO } from '@simployees/shared';
import { PageHeader } from '../../components/PageHeader';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { CreateWorkflowDialog } from './CreateWorkflowDialog';
import { RunView } from './RunView';
import { BudgetMeter, RunStatusChip } from './status';
import { useRuns } from './useWorkflows';

const COLS = 'grid-cols-[minmax(0,1.5fr)_130px_120px_130px_120px]';

export function WorkflowsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const runs = useRuns();
  const [creating, setCreating] = useState(false);
  const list = runs.data ?? [];

  if (id) return <RunView id={id} onBack={() => navigate('/workflows')} />;
  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 min-[900px]:px-8 min-[900px]:py-10">
      <PageHeader title="Workflows" lead="Ways of working together, run on real tasks, meetings and findings. Every run has a message budget and a time limit, and pauses with Stop all."
        actions={<Button variant="primary" onClick={() => setCreating(true)}><Plus aria-hidden className="size-4" />New workflow</Button>} />
      {list.length ? (
        <section className="rounded-md border border-line bg-surface">
          <div aria-hidden className={`grid ${COLS} gap-4 border-b border-line px-5 py-2 text-label text-muted`}>
            <span>Run</span><span>Mode</span><span>Progress</span><span>Budget</span><span className="justify-self-end">Status</span>
          </div>
          <ul aria-label="Workflow runs">
            {list.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => navigate(`/workflows/${r.id}`)} className={`grid w-full ${COLS} items-center gap-4 border-b border-line px-5 py-3 text-left transition-colors duration-150 last:border-b-0 hover:bg-surface-2`}>
                  <span className="truncate text-body font-medium text-ink">{r.name}</span>
                  {r.simulated ? <SimulatedBadge /> : null}
                  <span className="text-small text-ink-2">{MODE_INFO[r.mode].label}</span>
                  <span className="font-mono text-label text-ink-2">{r.progress.done}/{r.progress.total}</span>
                  <BudgetMeter used={r.budget.used} limit={r.budget.limit} />
                  <span className="justify-self-end"><RunStatusChip status={r.status} /></span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : runs.isLoading ? null : (
        <EmptyState icon={Workflow} title="No workflows yet" action={<Button onClick={() => setCreating(true)}>New workflow</Button>}>
          Pick a mode: a team with a manager, a pipeline of steps, a swarm, a meeting or debate, a gauntlet of reviewers, research, engineering, or your own.
        </EmptyState>
      )}
      <CreateWorkflowDialog open={creating} onOpenChange={setCreating} onStarted={(r) => navigate(`/workflows/${r.id}`)} />
    </div>
  );
}
