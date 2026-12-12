import type { Employee } from '@simployees/shared';
import type { AppContext } from '../context';

/**
 * P0 item 2: an employee's work state, computed in one place for every view (employee list and detail, stats, the
 * office). `reason` says why in plain words; `next` is what the CEO can do, when there is something to do.
 */
export type WorkState = 'idle' | 'running' | 'queued' | 'blocked' | 'stopped' | 'failed' | 'recovering' | 'paused' | 'offline' | 'archived';
export interface WorkStateView { state: WorkState; reason: string | null; next: string | null }

type Row = Record<string, any>;
const NOT_STOPPED = (alias: string) => `COALESCE((SELECT s.status FROM sessions s WHERE s.employee_id = ${alias}.employee_id AND s.ended_at IS NULL ORDER BY s.started_at DESC, s.rowid DESC LIMIT 1), '') <> 'stopped'`;

export function workState(ctx: AppContext, e: Employee): WorkStateView {
  const v = (state: WorkState, reason: string | null = null, next: string | null = null): WorkStateView => ({ state, reason, next });
  if (e.status === 'archived') return v('archived');
  if (e.status === 'paused') return v('paused', 'Paused by the CEO.', 'Resume them to let their queued work run.');
  const one = (sql: string, ...p: string[]) => ctx.db.raw.prepare(sql).get(...p) as Row | undefined;
  const s = one('SELECT status, activity, last_error FROM sessions WHERE employee_id = ? AND ended_at IS NULL ORDER BY started_at DESC, rowid DESC LIMIT 1', e.id);
  if (s?.status === 'stopped') return v('stopped', 'Stopped by the CEO. Their work waits.', 'Resume their session to continue.');
  if (s?.status === 'waiting_approval') return v('blocked', 'Waiting for your approval.', 'Approve or deny the request in Approvals.');
  const running = one("SELECT reason FROM activations WHERE employee_id = ? AND status = 'running' LIMIT 1", e.id);
  if (running) return v('running', running.reason === 'recovery' ? 'Continuing the turn a restart interrupted.' : null);
  const queued = one(`SELECT a.reason, a.not_before, a.error FROM activations a WHERE a.employee_id = ? AND a.status = 'queued' AND ${NOT_STOPPED('a')}
    ORDER BY a.created_at, a.rowid LIMIT 1`, e.id);
  if (s?.status === 'disconnected') {
    return queued?.reason === 'recovery' ? v('recovering', 'The server restarted during their turn; it will be continued.')
      : v('offline', 'The server restarted during their last turn.', queued ? null : 'Remind them about a task, or send a message, to continue.');
  }
  if (queued) {
    if (queued.not_before && Date.parse(queued.not_before) > Date.now()) {
      const why = s?.activity === 'rate_limited' ? 'The model is rate limited' : 'The model provider is unreachable';
      return v('blocked', `${why}; retrying at ${queued.not_before}. Last error: ${queued.error ?? 'none'}.`, 'Check that Ollama is running on this computer.');
    }
    return v('queued', 'Waiting for a free slot (the concurrency limit) or for paid budget held by running turns.');
  }
  if (s?.status === 'failed') return v('failed', s.last_error ?? 'The last turn failed.', 'Read the error, then remind them about the task or reassign it.');
  if (s && ['provider_unreachable', 'rate_limited'].includes(s.activity)) return v('blocked', 'The model provider was unreachable at the last try.', 'Check that Ollama is running on this computer.');
  if (!s) return v('idle', 'No work yet.');
  return v('idle');
}
