import type { AppContext } from '../context';
import { setSessionState } from './sessions';

/** Marks `running` sessions whose heartbeat is older than staleAfterMs as disconnected. Returns how many. */
export function sweepStaleSessions(ctx: AppContext, staleAfterMs: number): number {
  const cutoff = new Date(Date.now() - staleAfterMs).toISOString();
  const rows = ctx.db.raw
    .prepare("SELECT id FROM sessions WHERE status = 'running' AND COALESCE(heartbeat_at, started_at) < ?")
    .all(cutoff) as { id: string }[];
  for (const { id } of rows) {
    setSessionState(ctx, id, { status: 'disconnected', activity: 'offline', message: 'heartbeat lost' });
    ctx.orchestrator.markDisconnected(id);
  }
  return rows.length;
}

export function startWatchdog(ctx: AppContext, opts: { intervalMs: number; staleAfterMs: number }): () => void {
  const timer = setInterval(() => {
    try {
      sweepStaleSessions(ctx, opts.staleAfterMs);
    } catch {
      // never let the watchdog crash the server
    }
  }, opts.intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
