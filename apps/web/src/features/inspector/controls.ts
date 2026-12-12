import type { EmployeeStatus, SessionStatus } from '@simployees/shared';
import type { ProviderInfo } from '../../lib/types';

export type ControlId =
  | 'assign' | 'message' | 'start' | 'pause' | 'resume_work' | 'resume_session' | 'stop' | 'restart' | 'edit' | 'duplicate' | 'department';

export const CONTROL_LABEL: Record<ControlId, string> = {
  assign: 'Assign task', message: 'Send message', start: 'Start', pause: 'Pause', resume_work: 'Resume work', resume_session: 'Resume session',
  stop: 'Stop', restart: 'Restart', edit: 'Edit', duplicate: 'Duplicate', department: 'Change department',
};

export interface ControlInput {
  employeeStatus: EmployeeStatus;
  /** Live status of the current session; undefined when there is none. */
  sessionStatus: SessionStatus | undefined;
  /** The runtime's capabilities; undefined while unknown (providers not loaded, or the provider is gone). */
  caps: ProviderInfo['capabilities'] | undefined;
  /** Activations waiting for a turn; they can be cancelled with Stop. */
  queued: number;
  runtime: string;
  /** The socket dropped: live session state is unknown. */
  stale: boolean;
}

export interface ControlPlan { shown: ControlId[]; hidden: { id: ControlId; label: string; reason: string }[] }

/**
 * Which controls to render. Each one is shown only when the runtime can do it and the current state allows it;
 * every other one is listed with its reason, never rendered disabled.
 */
export function planControls(i: ControlInput): ControlPlan {
  const s = i.sessionStatus;
  const archived = i.employeeStatus === 'archived';
  const running = s === 'running' || s === 'waiting_approval';
  const ended = s === 'stopped' || s === 'failed' || s === 'disconnected';
  const live = !i.stale;
  // The first reason that applies; null means the control is available.
  const why: Record<ControlId, string | null> = {
    assign: archived ? 'This employee is archived.' : null,
    message: archived ? 'This employee is archived.' : null,
    start: archived ? 'This employee is archived.'
      : !live ? 'Live state is unknown while the connection reconnects.'
      : s === undefined ? null
      : running ? 'A session is already running.'
      : ended ? 'The session already exists. Resume it or restart it.'
      : 'The session is already started; it runs when it gets work.',
    pause: archived ? 'This employee is archived.' : i.employeeStatus === 'paused' ? 'Already paused.' : null,
    resume_work: i.employeeStatus === 'paused' ? null : 'Only a paused employee can resume work.',
    resume_session: archived ? 'This employee is archived.'
      : !live ? 'Live state is unknown while the connection reconnects.'
      : !ended ? 'Only a stopped, failed or disconnected session can be resumed.'
      : !i.caps ? 'The runtime\'s abilities are not known right now.'
      : !i.caps.resume ? `${i.runtime} cannot resume a session. Restart gives a fresh one.`
      : null,
    stop: !live ? 'Live state is unknown while the connection reconnects.'
      : !running && i.queued === 0 ? 'Nothing is running or queued.'
      : running && !i.caps ? 'The runtime\'s abilities are not known right now.'
      : running && !i.caps!.interrupt ? `${i.runtime} cannot interrupt a running turn.`
      : null,
    restart: archived ? 'This employee is archived.'
      : !live ? 'Live state is unknown while the connection reconnects.'
      : s === undefined ? 'There is no session to restart.'
      : null,
    edit: null,
    duplicate: null,
    department: archived ? 'This employee is archived.' : null,
  };
  const ids = Object.keys(CONTROL_LABEL) as ControlId[];
  return {
    shown: ids.filter((id) => why[id] === null),
    hidden: ids.filter((id) => why[id] !== null).map((id) => ({ id, label: CONTROL_LABEL[id], reason: why[id]! })),
  };
}
