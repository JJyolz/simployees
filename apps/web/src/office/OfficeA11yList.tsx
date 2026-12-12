import type { TaskStatus } from '@simployees/shared';
import { activityLabel, ActivityPill } from '../components/ActivityPill';
import { SIMULATED_PROVIDERS, SimulatedBadge } from '../components/SimulatedBadge';
import { useEvents } from '../lib/store';
import type { EmployeeView } from '../lib/types';
import { cn } from '../lib/cn';
import { useLiveSessions } from '../features/employees/session';

/**
 * The text alternative for the office: "<name> — <activity>" for everyone in the scene, from the same
 * live state the scene draws. Visually hidden in the expanded view; the visible roster in the compact one.
 * Not a live region: with dozens of agents that would talk over everything. Office.tsx announces a
 * throttled summary and the focused person instead.
 */
export function OfficeA11yList({ people, tasksByEmployee, visible, focusedId, onOpen }: {
  people: EmployeeView[];
  tasksByEmployee: Record<string, readonly TaskStatus[]>;
  visible: boolean;
  focusedId: string | null;
  onOpen(id: string): void;
}) {
  const live = useLiveSessions(people.map((p) => p.id));
  const stale = useEvents((s) => s.stale);
  const lines = people.map((p, i) => {
    const activity = live[i]!.activity;
    const blocked = (tasksByEmployee[p.id] ?? []).includes('blocked');
    const simulated = SIMULATED_PROVIDERS.includes(p.provider);
    const state = stale ? 'Unknown, reconnecting' : `${activityLabel(activity)}${blocked && activity !== 'blocked' ? ', has a blocked task' : ''}`;
    return { p, activity, blocked, simulated, text: `${p.name} — ${state}${simulated ? ' (simulated)' : ''}` };
  });

  if (!visible) {
    return (
      <ul aria-label="People in the office" className="sr-only">
        {lines.map((l) => <li key={l.p.id}>{l.text}</li>)}
      </ul>
    );
  }
  return (
    <ul aria-label="People in the office" className="flex flex-col">
      {lines.map((l) => (
        <li key={l.p.id}>
          <button type="button" onClick={() => onOpen(l.p.id)} aria-label={l.text}
            className={cn('row-hover flex w-full items-center justify-between gap-3 rounded-sm px-3 py-2.5 text-left',
              focusedId === l.p.id && 'bg-surface-2')}>
            <span className="flex min-w-0 flex-col">
              <span className="flex items-center gap-2 text-small font-medium text-ink">
                <span className="truncate">{l.p.name}</span>
                {l.simulated ? <SimulatedBadge /> : null}
              </span>
              <span className="truncate text-label text-muted">{l.p.departmentName ?? 'Unassigned'}</span>
            </span>
            <span className="flex shrink-0 flex-col items-end gap-0.5">
              {stale ? <span className="text-small text-muted">Unknown</span> : <ActivityPill activity={l.activity} />}
              {l.blocked && !stale && l.activity !== 'blocked' ? <span className="text-label text-[var(--act-blocked)]">Blocked task</span> : null}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
