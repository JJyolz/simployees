// `npm run doctor`: a checklist of what Simployees needs. Installs nothing, downloads nothing, and only
// talks to 127.0.0.1. Exit code 1 only when a required item fails.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Plain JS on purpose: doctor-lib.ts needs Node's type stripping (Node 24), so on an older Node the import below
// would crash. Say what is wrong first. SIMPLOYEES_DOCTOR_NODE_VERSION lets a test pretend to be an old Node.
const nodeVersion = process.env.SIMPLOYEES_DOCTOR_NODE_VERSION || process.version;
if (Number(/^v?(\d+)/.exec(nodeVersion)?.[1] ?? 0) < 24) {
  console.log('Simployees doctor\n');
  console.log(`[FAIL] Node.js 24 or newer: ${nodeVersion}`);
  console.log('       Fix: Install Node 24 or newer from https://nodejs.org, then open a new terminal.');
  console.log('\n1 required item(s) failed.');
  process.exit(1);
}
const {
  checkAnthropicKey, checkClaudeCli, checkDataDir, checkDeps, checkGit, checkNode, checkOllama, checkPort,
  DEFAULT_MODEL, DEFAULT_OLLAMA_URL, exitCode, fetchOllamaTags, formatReport, isSimployeesRunning, isPortFree,
} = await import('./doctor-lib.ts');

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const port = Number(process.env.SIMPLOYEES_PORT || 4317);
const dataDir = resolve(process.env.SIMPLOYEES_DATA_DIR || resolve(repo, 'data'));

// fixed commands only; a shell is needed on Windows to find .cmd shims such as claude.cmd
const run = (cmd, args) => () => {
  const r = spawnSync([cmd, ...args].join(' '), { encoding: 'utf8', timeout: 8000, shell: true });
  return r.status === 0 ? (r.stdout || '').trim().split('\n')[0] || 'ok' : null;
};

const results = [
  checkNode(process.version),
  checkGit(run('git', ['--version'])),
  // `--before-install` (used by setup.ps1): the packages are what setup is about to install, so only a note
  checkDeps(repo, { required: !process.argv.includes('--before-install') }),
  await checkPort(port, { isFree: isPortFree, isSimployees: isSimployeesRunning }),
  checkDataDir(dataDir),
  checkClaudeCli(run('claude', ['--version'])),
  await checkOllama(DEFAULT_OLLAMA_URL, DEFAULT_MODEL, fetchOllamaTags),
  checkAnthropicKey(dataDir, process.env),
];
console.log(`Simployees doctor\n`);
console.log(formatReport(results));
process.exit(exitCode(results));
