import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config';
import { openDb, type Db } from './db/db';
import { migrate } from './db/migrate';
import { EventBus } from './events/bus';
import { configureServerGit } from './git/git';
import { GitService } from './git/service';
import { registerSecret } from './events/redact';
import { MeetingService } from './meetings/service';
import { MessagingService } from './messaging/service';
import { OrgService } from './org/service';
import { Orchestrator, type OrchestratorOptions } from './orchestrator/scheduler';
import { ProjectService } from './projects/service';
import { registerStoredSecrets } from './runtime/claude-sdk/secrets';
import { AdapterRegistry } from './runtime/registry';
import type { RuntimeAdapter } from './runtime/types';
import { ApprovalService } from './security/approvals';
import { saveMeetingSummary } from './knowledge/meeting';
import { TaskService } from './tasks/service';
import { ToolHostImpl } from './tools/host';
import { WorkflowService } from './workflows/engine';
import { OvernightService } from './overnight/service';
import { DemoActivity, DemoAdapter } from './demo/adapter';
import type { Mode, ModeHost } from './demo/mode';
import { installSimulatedTriggers, seedDemo } from './demo/seed';

/** Later tasks extend this with orchestrator, adapters registry, messaging, etc. */
export interface AppContext {
  cfg: Config;
  db: Db;
  bus: EventBus;
  dataDir: string;
  token: string;
  adapters: AdapterRegistry;
  orchestrator: Orchestrator;
  messaging: MessagingService;
  approvals: ApprovalService;
  tasks: TaskService;
  org: OrgService;
  meetings: MeetingService;
  projects: ProjectService;
  git: GitService;
  workflows: WorkflowService;
  /** P1 item 22: bounded overnight runs (off unless the CEO starts one and every gate passes). */
  overnight: OvernightService;
  /** Private trial: the user's own Claude Code CLI (live company only; absent in demo and in tests unless set). */
  claudeCode?: import('./connectors/claudeCode/service').ClaudeCodeConnector;
  /** True only when the test scenario loader is active (mock runtime, simulated agents). */
  testMode?: boolean;
  /**
   * P0 item 3: where employee commands run. 'box' (the default, and the only value the app itself uses): inside the
   * OS sandbox, refused when it is unavailable. 'host': without it; set only in code by older tests that exercise
   * the host-side git safeguards. No setting, environment variable or request can choose 'host'.
   */
  commands: 'box' | 'host';
  /** Which company is open: live.db or the labelled demo.db. */
  mode: Mode;
  /** Survives mode switches; holds the company open now. */
  modeHost: ModeHost;
  /** The scripted demo activity; only in demo mode. */
  demo?: DemoActivity;
  /** Aborted when a mode switch retires this company: long calls started for it (Hire with AI) stop. */
  lifetime: AbortController;
  /** HTTP requests of this company still running; a mode switch waits for them (up to `modeHost.drainMs`). */
  requests: number;
}

/**
 * The company a request belongs to, fixed when it arrives (security hook). A request keeps talking to that company
 * even if a mode switch opens the other one meanwhile; once its company is closed, its database calls throw.
 */
export const requestCompany = new AsyncLocalStorage<AppContext>();

/**
 * What routes and callers hold: a view that reads the request's own company, or outside a request the one open now.
 * Services never see it; each company's services are built on that company's own object.
 */
function companyView(host: ModeHost): AppContext {
  const target = () => requestCompany.getStore() ?? host.current!;
  return new Proxy({} as AppContext, {
    get: (_t, p) => Reflect.get(target(), p),
    set: (_t, p, v) => Reflect.set(target(), p, v),
    has: (_t, p) => Reflect.has(target(), p),
  });
}

/**
 * For code that keeps one part of the context across requests (a route file's `const { db } = ctx`):
 * every use reads that part of the right company at the time of use.
 */
export function companyPart<K extends keyof AppContext>(ctx: AppContext, key: K): AppContext[K] {
  return new Proxy({}, {
    get: (_t, p) => {
      const part = ctx[key] as object;
      const v = Reflect.get(part, p, part);
      return typeof v === 'function' ? v.bind(part) : v;
    },
  }) as AppContext[K];
}

function loadToken(dataDir: string): string {
  const file = join(dataDir, '.local-token');
  if (existsSync(file)) {
    const t = readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(t)) return t;
  }
  const t = randomBytes(32).toString('hex');
  writeFileSync(file, t, { mode: 0o600 });
  return t;
}

/**
 * Opens the live company (live.db with the given adapters) or the demo company (demo.db, seeded once, with only the
 * demo adapter) on a new context object, makes it the host's current company and returns the host's view of it.
 * `host` is given on a mode switch; the first call creates one.
 */
export async function openContext(
  cfg: Config,
  opts: { adapters?: RuntimeAdapter[]; orchestrator?: OrchestratorOptions; mode?: Mode; host?: ModeHost; commands?: 'box' | 'host' } = {},
): Promise<AppContext> {
  mkdirSync(cfg.dataDir, { recursive: true });
  mkdirSync(join(cfg.dataDir, 'workspaces'), { recursive: true }); // every employee workspace and working directory lives here
  configureServerGit(cfg.dataDir);
  const token = loadToken(cfg.dataDir);
  registerSecret(token);
  registerStoredSecrets(cfg.dataDir);
  let modeHost = opts.host;
  if (!modeHost) {
    modeHost = {
      switching: false, clients: new Set(), liveAdapters: opts.adapters ?? [], orchestrator: opts.orchestrator,
      demoIntervalMs: 4000, drainMs: 5000,
    } as ModeHost;
    modeHost.view = companyView(modeHost);
  }
  const mode = opts.mode ?? 'live';
  const db = openDb(join(cfg.dataDir, mode === 'demo' ? 'demo.db' : 'live.db'));
  const ctx = {
    cfg, db, dataDir: cfg.dataDir, token, mode, modeHost, lifetime: new AbortController(), requests: 0, commands: opts.commands ?? 'box',
  } as AppContext;
  try {
    migrate(db);
    if (mode === 'demo') installSimulatedTriggers(db);
    ctx.bus = new EventBus(db, { simulated: mode === 'demo' });
    ctx.adapters = new AdapterRegistry();
    for (const a of mode === 'demo' ? [new DemoAdapter()] : modeHost.liveAdapters) ctx.adapters.register(a);
    ctx.orchestrator = new Orchestrator(ctx, { toolHost: new ToolHostImpl(ctx), ...modeHost.orchestrator });
    ctx.messaging = new MessagingService(ctx);
    ctx.approvals = new ApprovalService(ctx);
    ctx.tasks = new TaskService(ctx);
    ctx.org = new OrgService(ctx);
    ctx.meetings = new MeetingService(ctx);
    ctx.projects = new ProjectService(ctx);
    ctx.git = new GitService(ctx);
    ctx.workflows = new WorkflowService(ctx);
    ctx.overnight = new OvernightService(ctx);
    ctx.orchestrator.onSettled(() => { void ctx.overnight.tick().catch(() => {}); });
    ctx.meetings.onMeetingSummarized = (m) => saveMeetingSummary(ctx, m);
    if (mode === 'demo') seedDemo(ctx);
  } catch (e) {
    db.close();
    throw e;
  }
  if (mode === 'demo') {
    ctx.demo = new DemoActivity(ctx, modeHost.demoIntervalMs);
    ctx.demo.setClients(modeHost.clients.size);
  }
  modeHost.current = ctx;
  return modeHost.view;
}

/** Stops the watchdog and aborts running turns before the database closes. */
export async function closeContext(ctx: AppContext): Promise<void> {
  ctx.lifetime.abort();
  ctx.demo?.close();
  ctx.workflows.close();
  ctx.overnight?.close();
  ctx.meetings.engine.close();
  await ctx.orchestrator.close();
  await ctx.git.idle();
  ctx.db.close();
}
