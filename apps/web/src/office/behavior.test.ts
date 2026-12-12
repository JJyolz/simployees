import { describe, expect, it } from 'vitest';
import { ACTIVITIES, type Activity } from '@simployees/shared';
import { behaviorFor, type Behavior } from './behavior';

const none = { taskStatuses: [] };

const TABLE: Record<Activity, Behavior> = {
  idle: { spot: 'idle', anim: 'none', light: 'idle' },
  thinking: { spot: 'desk', anim: 'read', light: 'thinking' },
  coding: { spot: 'desk', anim: 'type', light: 'coding' },
  reading: { spot: 'desk', anim: 'read', light: 'reading' },
  researching: { spot: 'research', anim: 'read', light: 'researching' },
  testing: { spot: 'qa', anim: 'type', light: 'testing' },
  debugging: { spot: 'desk', anim: 'type', light: 'debugging' },
  communicating: { spot: 'desk', anim: 'talk', badge: '…', light: 'communicating' },
  meeting: { spot: 'meeting', anim: 'talk', light: 'meeting' },
  awaiting_approval: { spot: 'desk', anim: 'wait', badge: '!', light: 'awaiting_approval' },
  blocked: { spot: 'desk', anim: 'alert', badge: '⚠', light: 'blocked' },
  rate_limited: { spot: 'desk', anim: 'warn', badge: '⏳', light: 'rate_limited' },
  provider_unreachable: { spot: 'desk', anim: 'warn', badge: '⏳', light: 'provider_unreachable' },
  completed: { spot: 'desk', anim: 'done', badge: '✓', light: 'completed' },
  failed: { spot: 'desk', anim: 'error', badge: '✕', light: 'failed' },
  offline: { spot: 'away', anim: 'none', light: 'offline' },
};

describe('behaviorFor', () => {
  it.each(ACTIVITIES.map((a) => [a]))('%s', (a) => {
    expect(behaviorFor(a, none)).toEqual(TABLE[a]);
  });

  it('covers every activity', () => {
    expect(Object.keys(TABLE).sort()).toEqual([...ACTIVITIES].sort());
  });

  it('shows the blocked badge when a task is blocked, whatever the live activity', () => {
    expect(behaviorFor('coding', { taskStatuses: ['in_progress', 'blocked'] })).toEqual({ spot: 'desk', anim: 'type', badge: '⚠', light: 'coding' });
    expect(behaviorFor('idle', { taskStatuses: ['blocked'] }).badge).toBe('⚠');
    expect(behaviorFor('idle', { taskStatuses: ['in_progress', 'completed'] }).badge).toBeUndefined();
  });

  it('shows a neutral unknown state while the live connection is stale, never a working animation', () => {
    for (const a of ACTIVITIES) {
      expect(behaviorFor(a, { taskStatuses: [], stale: true })).toEqual({ spot: 'desk', anim: 'none', badge: '?', light: 'unknown' });
    }
  });
});
