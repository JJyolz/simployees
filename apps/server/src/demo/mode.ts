import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiError } from '../api/errors';
import { closeContext, openContext, type AppContext } from '../context';
import type { OrchestratorOptions } from '../orchestrator/scheduler';
import type { RuntimeAdapter } from '../runtime/types';

/** `live`: the real company in live.db. `demo`: the labelled demo company in demo.db. Never both at once. */
export type Mode = 'live' | 'demo';

/** A connected websocket, as far as a mode switch needs it. */
export interface WsClient { send(data: string): void; close(code?: number, reason?: string): void }

/** What outlives a company: the server keeps one of these while companies are swapped underneath it. */
export interface ModeHost {
  switching: boolean;
  clients: Set<WsClient>;
  /** The adapters every live company starts with (tests: the mock). */
  liveAdapters: RuntimeAdapter[];
  orchestrator?: OrchestratorOptions;
  /** Runs after a company opens on a switch (main: live providers, test scenario, reconcile, watchdog). */
  prepare?: (ctx: AppContext) => void | Promise<void>;
  /** How often the demo activity moves while a browser watches. */
  demoIntervalMs: number;
  /** How long a switch waits for requests already running; the rest are answered 503 and fail on the closed database. */
  drainMs: number;
  /** The company open now (its own context object). */
  current?: AppContext;
  /** What routes hold: reads the request's own company (see `requestCompany`). */
  view: AppContext;
}

/** Refuses what would reach outside the demo company (real repositories, the machine's API key). */
export function refuseInDemo(ctx: AppContext, what: string): void {
  if (ctx.mode === 'demo') throw new ApiError(409, 'conflict', `${what} is not available in the demo company. Switch to your live company first.`);
}

const modeFile = (dataDir: string) => join(dataDir, 'mode.json');

export function readMode(dataDir: string): Mode {
  const f = modeFile(dataDir);
  if (!existsSync(f)) return 'live';
  try {
    return (JSON.parse(readFileSync(f, 'utf8')) as { mode?: unknown }).mode === 'demo' ? 'demo' : 'live';
  } catch {
    return 'live';
  }
}

export function writeMode(dataDir: string, mode: Mode): void {
  writeFileSync(modeFile(dataDir), `${JSON.stringify({ mode })}\n`);
}

async function drain(company: AppContext, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (company.requests > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
}

/**
 * Swaps the company: retires the open one (its long calls are aborted, requests still running get 503), stops all
 * its work (turns, meetings, workflows), waits briefly for its requests, closes it (timers, database), tells
 * connected browsers (they reload), then opens the other database on a new context object with its own adapters.
 * Anything of the old company that still runs afterwards only reaches its own closed database, so it fails there
 * and never lands in the other company. Refuses with 409 while a switch is running.
 */
export async function switchMode(ctx: AppContext, target: Mode): Promise<{ mode: Mode }> {
  const host = ctx.modeHost;
  if (host.switching) throw new ApiError(409, 'conflict', 'A mode switch is already in progress.');
  const old = host.current!;
  if (old.mode === target) return { mode: target };
  host.switching = true;
  try {
    old.lifetime.abort();
    // the work stops, but the messages it was handling wait in the inbox for when the CEO resumes the employee
    await old.orchestrator.stopAll(`switching to ${target === 'demo' ? 'the demo company' : 'the live company'}`, 'requeue');
    await drain(old, host.drainMs);
    await closeContext(old);
    for (const c of [...host.clients]) {
      try {
        c.send(JSON.stringify({ type: 'mode.changed', mode: target }));
        c.close(4000, 'mode changed');
      } catch {
        // already gone
      }
    }
    host.clients.clear();
    try {
      await openContext(old.cfg, { mode: target, host });
      await host.prepare?.(host.current!);
    } catch (e) {
      // leave the server usable on the mode it had: close whatever of the target opened, reopen the old one
      if (host.current !== old) await closeContext(host.current!).catch(() => {});
      await openContext(old.cfg, { mode: old.mode, host });
      await host.prepare?.(host.current!);
      throw e;
    }
    writeMode(old.dataDir, target);
    return { mode: target };
  } finally {
    host.switching = false;
  }
}
