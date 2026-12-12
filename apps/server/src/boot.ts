import { createServer } from 'node:net';
import { join } from 'node:path';
import type { Config } from './config';
import type { AppContext } from './context';
import { DataDirLockedError } from './dataLock';
import { redact } from './events/redact';
import { recoverOnBoot } from './orchestrator/reconcile';
import { ClaudeSdkAdapter, DbUsageTotals, readLiveVerifiedAt } from './runtime/claude-sdk/claude';
import { readAnthropicKey } from './runtime/claude-sdk/secrets';
import { loadTestScenario } from './runtime/mock/testScenario';
import { OllamaAdapter } from './runtime/ollama/ollama';
import { ClaudeCodeCliAdapter } from './connectors/claudeCode/adapter';
import { ClaudeCodeConnector, machineDir } from './connectors/claudeCode/service';
import { getSettings } from './settings';

/** After every company opens (boot and each live/demo switch). The demo company gets no real provider and no test scenario. */
export function prepareCompany(c: AppContext, opts: { dataDir: string; log?: (line: string) => void }): void {
  const log = opts.log ?? console.log;
  if (c.mode === 'live') {
    c.adapters.register(new OllamaAdapter(() => getSettings(c.db).ollamaUrl));
    // Claude: an Anthropic API key (Settings, else ANTHROPIC_API_KEY) or Bedrock/Vertex env flags; never a claude.ai login.
    // LOCAL edition: not registered unless the owner enables it (SIMPLOYEES_ENABLE_CLAUDE=1); employees then have only
    // local inference, and nothing can fall back to a paid or remote provider
    if (process.env.SIMPLOYEES_ENABLE_CLAUDE === '1') c.adapters.register(new ClaudeSdkAdapter({
      getApiKey: () => readAnthropicKey(opts.dataDir) ?? process.env.ANTHROPIC_API_KEY,
      configDir: join(opts.dataDir, 'claude'),
      usageTotals: new DbUsageTotals(c.db),
      liveVerifiedAt: () => readLiveVerifiedAt(opts.dataDir),
    }));
    // private trial: the user's own Claude Code CLI; off until the CEO connects it (Settings › Providers)
    c.claudeCode = new ClaudeCodeConnector(c, { dir: machineDir() });
    c.adapters.register(new ClaudeCodeCliAdapter(c.claudeCode));
    // test only: a no-op unless SIMPLOYEES_TEST_PROVIDER=mock
    if (loadTestScenario(c, process.env)) log('TEST MODE: the mock runtime is the default provider');
  } else {
    log('DEMO MODE: the labelled demo company is open (demo.db); no AI runs');
  }
  // both companies: a crash can leave demo.db rows running or queued too
  const rec = recoverOnBoot(c);
  if (rec.disconnected || rec.interrupted || rec.expired || rec.meetingsPaused || rec.workflowsPaused) {
    log(`Recovered from an unclean stop: ${rec.disconnected} sessions disconnected, ${rec.interrupted} activations interrupted, ${rec.expired} approvals expired, ${rec.meetingsPaused} meetings paused, ${rec.workflowsPaused} workflow runs paused`);
  }
  if (rec.resumed) log(`Resumed pending work: ${rec.resumed} employee${rec.resumed === 1 ? '' : 's'} with queued messages or assigned tasks`);
  c.overnight.recoverOnBoot();
  c.orchestrator.startWatchdog();
}

/** Resolves when the port can be bound now; rejects with EADDRINUSE (and the like) before anything else starts. */
export function checkPortFree(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(port, host, () => probe.close(() => resolve()));
  });
}

/** One plain sentence, with the fix, for a failure while the server starts. Never a stack trace. */
export function bootErrorMessage(e: unknown, cfg: Config | undefined): string {
  if (e instanceof DataDirLockedError) return e.message;
  const err = e as NodeJS.ErrnoException;
  const msg = String(err?.message ?? e).split('\n')[0]!.trim();
  const dir = cfg?.dataDir ?? 'the data folder';
  let line: string;
  if (err?.code === 'EADDRINUSE') {
    line = `Port ${cfg?.port ?? ''} is already in use (another program, or Simployees itself). Close it, or set SIMPLOYEES_PORT to another port.`;
  } else if (['ENOTDIR', 'ENOENT', 'EACCES', 'EPERM', 'EEXIST', 'EINVAL', 'EROFS'].includes(err?.code ?? '')) {
    line = `Cannot use the data folder ${dir} (${err.code}). Set SIMPLOYEES_DATA_DIR to a folder you can write to.`;
  } else if (/file is not a database/i.test(msg)) {
    line = `A database file in ${dir} is not a Simployees database (it may be damaged). Move it away to start fresh, or restore a backup.`;
  } else if (/database is locked/i.test(msg)) {
    line = `The database in ${dir} is locked by another program. Close that program and start Simployees again.`;
  } else {
    line = msg;
  }
  return `Simployees could not start: ${String(redact(line))}`.replace(/\s+/g, ' ').trim();
}
