import type { WorkflowRunStatus } from '@simployees/shared';
import { Chip, type ChipTone } from '../../components/ui/chip';

export const RUN_STATUS_LABEL: Record<WorkflowRunStatus, string> = {
  running: 'Running', paused: 'Paused', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled',
};
const TONE: Record<WorkflowRunStatus, ChipTone> = { running: 'working', paused: 'waiting', completed: 'good', failed: 'bad', cancelled: 'neutral' };

export function RunStatusChip({ status }: { status: WorkflowRunStatus }) {
  return <Chip tone={TONE[status]}>{RUN_STATUS_LABEL[status]}</Chip>;
}

/** Spent / limit of the run's message budget, as a number and a thin bar. */
export function BudgetMeter({ used, limit }: { used: number; limit: number }) {
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  return (
    <span className="flex min-w-0 items-center gap-2" aria-label={`Budget: ${used} of ${limit} messages and activations used`}>
      <span className="h-1 w-16 overflow-hidden rounded-full bg-[var(--line-strong)]" aria-hidden>
        <span className="block h-full bg-ink-2" style={{ width: `${pct}%` }} />
      </span>
      <span className="font-mono text-label text-ink-2">{used}/{limit}</span>
    </span>
  );
}
