// Starts the Simployees server for Playwright: a fresh temp data dir, the mock runtime and a scripted scenario.
// Never touches <repo>/data. The temp folder is removed when the server exits.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const dataDir = mkdtempSync(join(tmpdir(), 'simployees-e2e-'));
const child = spawn(process.execPath, [join(repo, 'node_modules/tsx/dist/cli.mjs'), join(repo, 'apps/server/src/main.ts')], {
  cwd: repo,
  stdio: 'inherit',
  env: {
    ...process.env,
    SIMPLOYEES_DATA_DIR: dataDir,
    SIMPLOYEES_PORT: process.env.SIMPLOYEES_PORT ?? '4390',
    SIMPLOYEES_TEST_PROVIDER: 'mock',
    SIMPLOYEES_MOCK_SCRIPT: process.env.SIMPLOYEES_MOCK_SCRIPT ?? join(repo, 'tests/e2e/fixtures/two-agents.json'),
  },
});
const cleanup = () => { try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* still locked */ } };
child.on('exit', (code) => { cleanup(); process.exit(code ?? 0); });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill());
