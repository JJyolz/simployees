// P1 item 22, LIVE: a short supervised overnight rehearsal with real local agents (Ollama on loopback) in a disposable
// company on port 4483. The CEO (this script) sets up work, starts the rehearsal with the opt-in and limits, hard-kills
// the server mid-run, restarts it on the same data, then lets the run end on its own and reads the reconciled report.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [ROOT, WORK] = process.argv.slice(2);
const PORT = 4483, t0 = Date.now(), DATA = join(WORK, 'data'), LOG = join(WORK, 'rehearsal.log');
rmSync(WORK, { recursive: true, force: true }); mkdirSync(DATA, { recursive: true }); writeFileSync(LOG, '');
const log = (...a) => { const l = `[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${a.join(' ')}`; console.log(l); appendFileSync(LOG, l + '\n'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server, token = '';
const start = () => { server = spawn(process.execPath, [join(ROOT, 'node_modules/tsx/dist/cli.mjs'), join(ROOT, 'apps/server/src/main.ts')], { cwd: ROOT, env: { ...process.env, SIMPLOYEES_DATA_DIR: DATA, SIMPLOYEES_PORT: String(PORT), SIMPLOYEES_TEST_PROVIDER: '', SIMPLOYEES_ENABLE_CLAUDE: '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); server.stdout.on('data', (b) => appendFileSync(LOG, `  server| ${b}`)); server.stderr.on('data', (b) => appendFileSync(LOG, `  server! ${b}`)); };
const healthy = async () => { for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) return; } catch {} await sleep(500); } throw new Error('no server'); };
const hardKill = async () => { try { execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/health`); } catch { return; } await sleep(250); } throw new Error('server still up'); };
async function api(m, p, b) { const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method: m, headers: { 'x-simployees-token': token, 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); const t = await r.text(); if (!r.ok) throw new Error(`${m} ${p} -> ${r.status} ${t.slice(0, 300)}`); return t ? JSON.parse(t) : null; }

start(); await healthy(); token = readFileSync(join(DATA, '.local-token'), 'utf8').trim();
await api('PATCH', '/api/settings', { defaultProvider: 'ollama', defaultModel: 'qwen2.5:7b', maxConcurrentAgents: 1, wizardStep: 6, wizardDone: true, turnTimeoutMs: 240000 });
const dep = await api('POST', '/api/departments', { name: 'Operations' });
const perms = { safe: 'allow', message: 'allow', write: 'deny', exec: 'deny', network: 'deny' };
const hire = async (name, role, managerId) => { const e = await api('POST', '/api/employees', { name, role, title: role, provider: 'ollama', model: 'qwen2.5:7b', departmentId: dep.id, ...(managerId ? { managerId } : {}) }); return api('PATCH', `/api/employees/${e.id}`, { autonomy: 'autonomous', permissionProfile: 'custom', permissions: perms, confirmEscalation: true }); };
const mia = await hire('Mia', 'Operations manager'), ivan = await hire('Ivan', 'Operations analyst', mia.id), vera = await hire('Vera', 'Quality reviewer', mia.id);
const gates = await api('GET', '/api/overnight');
log('gates:', JSON.stringify(gates.gates));
const run = await api('POST', '/api/overnight', { mode: 'rehearsal', confirm: 'I understand Simployees will run my employees without me until the limits are reached', maxMinutes: 15, maxTurns: 30, maxCostUsd: 0, maxConcurrent: 1 });
log('rehearsal started', run.id, 'ends', run.ends_at);
await api('POST', '/api/tasks', { title: 'Write the greeting line', description: 'Write one greeting line for new customers and submit it for review.', acceptanceCriteria: ['The line contains the word "Welcome"', 'The line mentions Simployees'], assigneeId: ivan.id, reviewerId: vera.id });
await api('POST', '/api/tasks', { title: 'Count the open supplier invoices', description: 'Mia: hand this to Ivan with delegate_task. Ivan: there are 7 open invoices; report the number with report_completion.', assigneeId: mia.id });
let killed = false;
for (;;) {
  await sleep(5000);
  const r = await api('GET', `/api/overnight/${run.id}`).catch((e) => ({ error: e.message }));
  if (r.error) { log('poll error', r.error); continue; }
  log(`status ${r.status}`, r.progress ? JSON.stringify(r.progress) : '');
  if (!killed && r.progress && r.progress.turns >= 3) {
    killed = true; log('*** HARD KILL mid-rehearsal ***'); await hardKill(); await sleep(1500); start(); await healthy(); log('*** restarted on the same data ***');
  }
  if (r.status !== 'running') break;
  if (Date.now() - t0 > 20 * 60_000) { log('driver cap reached: stopping'); await api('POST', `/api/overnight/${run.id}/stop`, {}); }
}
const done = await api('GET', `/api/overnight/${run.id}`);
const checks = await api('GET', '/api/overnight');
const tasks = await api('GET', '/api/tasks');
log('END', done.status, done.end_reason);
log('reconciliation', JSON.stringify(done.report.reconciliation));
log('report', JSON.stringify({ completed: done.report.tasks.completed.length, awaiting: done.report.tasks.awaitingApproval.length, failed: done.report.tasks.failed.length, approvals: done.report.approvals.length, uncertain: done.report.uncertain.length, missingChecks: done.report.missingChecks.length }));
log('tasks', JSON.stringify(tasks.map((t) => [t.title, t.status])));
log('unattended gate now:', JSON.stringify(checks.gates.unattended));
writeFileSync(join(WORK, 'result.json'), JSON.stringify({ run: done, unattendedGate: checks.gates.unattended, tasks: tasks.map((t) => [t.title, t.status]) }, null, 2));
await hardKill(); process.exit(0);
