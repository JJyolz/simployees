import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './api/app';
import { bootErrorMessage, checkPortFree, prepareCompany } from './boot';
import { loadConfig, type Config } from './config';
import { closeContext, openContext, type AppContext } from './context';
import { acquireDataDirLock } from './dataLock';
import { readMode } from './demo/mode';

let cfg: Config | undefined;
let releaseLock = () => {};
let ctx: AppContext;
let app: FastifyInstance;
try {
  cfg = loadConfig();
  // one server per data folder, taken before anything reads or changes it; the port is checked before recovery too
  releaseLock = acquireDataDirLock(cfg.dataDir);
  await checkPortFree(cfg.host, cfg.port);
  const c = cfg;
  ctx = await openContext(c, { mode: readMode(c.dataDir) });
  mkdirSync(join(c.dataDir, 'claude'), { recursive: true });
  /** After every context opens (boot and each live/demo switch): providers, recovery, watchdog. */
  ctx.modeHost.prepare = (company) => prepareCompany(company, { dataDir: c.dataDir });
  await ctx.modeHost.prepare(ctx.modeHost.current!);
  app = await buildApp(ctx);
  await app.listen({ host: c.host, port: c.port });
} catch (e) {
  console.error(bootErrorMessage(e, cfg));
  releaseLock();
  process.exit(1);
}
process.on('exit', () => releaseLock());
console.log(`Simployees listening on http://${cfg.host}:${cfg.port} (token: ${join(cfg.dataDir, '.local-token')})`);

const stop = async () => {
  await app.close();
  await closeContext(ctx);
  releaseLock();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
