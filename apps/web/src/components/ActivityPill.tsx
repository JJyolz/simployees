import type { Activity } from '@simployees/shared';

const LABEL: Record<Activity, string> = {
  idle: 'Idle', thinking: 'Thinking', coding: 'Coding', reading: 'Reading', researching: 'Researching',
  testing: 'Testing', debugging: 'Debugging', communicating: 'Communicating', meeting: 'In a meeting',
  awaiting_approval: 'Awaiting approval', blocked: 'Blocked', rate_limited: 'Rate limited',
  provider_unreachable: 'Provider unreachable',
  completed: 'Completed', failed: 'Failed', offline: 'Offline',
};

/** Activities that mean a turn is running right now: they get the live ring. */
const WORKING = new Set<Activity>(['thinking', 'coding', 'reading', 'researching', 'testing', 'debugging', 'communicating', 'meeting']);

export const activityLabel = (a: Activity) => LABEL[a];

/** Colour plus a text label, never colour alone. */
export function ActivityPill({ activity, queued }: { activity: Activity; queued?: boolean }) {
  // F4: work waiting for a free slot is not idleness
  const color = queued ? 'var(--act-rate-limited)' : `var(--act-${activity.replaceAll('_', '-')})`;
  return (
    <span className="inline-flex items-center gap-2 text-small text-ink">
      <span aria-hidden className="relative flex size-2">
        {WORKING.has(activity) ? <span className="live-ring absolute inset-0 rounded-full" style={{ background: color }} /> : null}
        <span className="relative size-2 rounded-full" style={{ background: color }} />
      </span>
      {queued ? 'Queued' : LABEL[activity]}
    </span>
  );
}
