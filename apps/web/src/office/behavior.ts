import type { Activity, TaskStatus } from '@simployees/shared';

export type SpotKind = 'desk' | 'meeting' | 'qa' | 'research' | 'idle' | 'away';
export type Anim = 'type' | 'read' | 'talk' | 'wait' | 'alert' | 'warn' | 'done' | 'error' | 'none';

export interface Behavior {
  spot: SpotKind;
  anim: Anim;
  badge?: string;
  /** Status light colour: the activity's token, or 'unknown' while the live connection is down. */
  light: Activity | 'unknown';
}

/** Activities that mean a turn is running right now (lit monitor, live ring, counted as working). */
export const WORKING: ReadonlySet<Activity | 'unknown'> = new Set<Activity | 'unknown'>([
  'thinking', 'coding', 'reading', 'researching', 'testing', 'debugging', 'communicating', 'meeting',
]);

export interface BehaviorContext {
  /** Statuses of the employee's tasks. A blocked one shows the warning badge whatever the live activity says. */
  taskStatuses: readonly TaskStatus[];
  /** The live connection dropped: the real state is unknown. */
  stale?: boolean;
}

const TABLE: Record<Activity, Omit<Behavior, 'light'>> = {
  idle: { spot: 'idle', anim: 'none' },
  thinking: { spot: 'desk', anim: 'read' },
  coding: { spot: 'desk', anim: 'type' },
  reading: { spot: 'desk', anim: 'read' },
  researching: { spot: 'research', anim: 'read' },
  testing: { spot: 'qa', anim: 'type' },
  debugging: { spot: 'desk', anim: 'type' },
  communicating: { spot: 'desk', anim: 'talk', badge: '…' },
  meeting: { spot: 'meeting', anim: 'talk' },
  awaiting_approval: { spot: 'desk', anim: 'wait', badge: '!' },
  blocked: { spot: 'desk', anim: 'alert', badge: '⚠' },
  rate_limited: { spot: 'desk', anim: 'warn', badge: '⏳' },
  provider_unreachable: { spot: 'desk', anim: 'warn', badge: '⏳' },
  completed: { spot: 'desk', anim: 'done', badge: '✓' },
  failed: { spot: 'desk', anim: 'error', badge: '✕' },
  offline: { spot: 'away', anim: 'none' },
};

/** What an employee's sprite does for a real activity. Pure: the scene only ever shows what this returns. */
export function behaviorFor(activity: Activity, ctx: BehaviorContext): Behavior {
  if (ctx.stale) return { spot: 'desk', anim: 'none', badge: '?', light: 'unknown' };
  const b: Behavior = { ...TABLE[activity], light: activity };
  if (ctx.taskStatuses.includes('blocked')) b.badge = '⚠';
  return b;
}
