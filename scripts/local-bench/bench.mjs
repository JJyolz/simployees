// LOCAL benchmark: one supervised, bounded multi-agent project on a disposable company, repo and port, with local
// inference only (Ollama on loopback). The driver acts only as the CEO through the normal HTTP API. It never writes the
// employees' work. Held-out tests (never shown to the employees) are run on the merged main at the end.
// Usage: node bench.mjs <worktree-root> <work-dir> [minutes]
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [ROOT, WORK, MIN = '20'] = process.argv.slice(2);
const PORT = 4473, LIMIT_MS = Number(MIN) * 60_000, t0 = Date.now();
const DATA = join(WORK, 'data'), REPO = join(WORK, 'repo'), LOG = join(WORK, 'bench.log');
const log = (...a) => { const l = `[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${a.join(' ')}`; console.log(l); appendFileSync(LOG, l + '\n'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gitc = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', windowsHide: true }).trim();
rmSync(WORK, { recursive: true, force: true }); mkdirSync(DATA, { recursive: true }); mkdirSync(REPO, { recursive: true }); writeFileSync(LOG, '');

gitc('init', '-q', '-b', 'main'); gitc('config', 'user.name', 'Fixture Owner'); gitc('config', 'user.email', 'owner@example.invalid'); gitc('config', 'core.autocrlf', 'false');
writeFileSync(join(REPO, 'README.md'), '# CSV exporter\n');
writeFileSync(join(REPO, 'package.json'), JSON.stringify({ name: 'csv-export', type: 'module', private: true }, null, 2) + '\n');
gitc('add', '-A'); gitc('commit', '-q', '-m', 'initial');

let server;
const start = () => {
  server = spawn(process.execPath, [join(ROOT, 'node_modules/tsx/dist/cli.mjs'), join(ROOT, 'apps/server/src/main.ts')], {
    cwd: ROOT, env: { ...process.env, SIMPLOYEES_DATA_DIR: DATA, SIMPLOYEES_PORT: String(PORT), SIMPLOYEES_TEST_PROVIDER: '', SIMPLOYEES_MOCK_SCRIPT: '', SIMPLOYEES_ENABLE_CLAUDE: '' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  server.stdout.on('data', (b) => appendFileSync(LOG, `  server| ${b}`)); server.stderr.on('data', (b) => appendFileSync(LOG, `  server! ${b}`));
};
// taskkill exits non-zero when a descendant is already gone; what matters is that the server stops answering
const hardKill = async () => {
  try { execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); }
  catch (e) { log(`  taskkill exit ${e.status}`); }
  for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/health`); } catch { return; } await sleep(250); }
  throw new Error('the server still answers after the hard kill');
};
const healthy = async () => { for (let i = 0; i < 120; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) return; } catch {} await sleep(500); } throw new Error('no server'); };
let token = '';
async function api(method, path, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { method, headers: { 'x-simployees-token': token, 'content-type': 'application/json', host: `127.0.0.1:${PORT}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

start(); await healthy(); token = readFileSync(join(DATA, '.local-token'), 'utf8').trim();
const iso = await api('GET', '/api/isolation');
log('server up; isolation:', JSON.stringify({ available: iso.available, reason: iso.reason }));
await api('PATCH', '/api/settings', { defaultProvider: 'ollama', defaultModel: 'qwen2.5:7b', maxConcurrentAgents: 1, commandAllowlist: ['node'], defaultTestCommand: ['node', '--test'], turnTimeoutMs: 240000, wizardStep: 6 });
const dep = await api('POST', '/api/departments', { name: 'Engineering' });
const perms = { safe: 'allow', message: 'allow', write: 'allow', exec: 'ask', network: 'deny' };
const hire = async (name, role, managerId) => {
  const e = await api('POST', '/api/employees', { name, role, title: role, provider: 'ollama', model: 'qwen2.5:7b', departmentId: dep.id, ...(managerId ? { managerId } : {}) });
  return api('PATCH', `/api/employees/${e.id}`, { autonomy: 'autonomous', permissionProfile: 'custom', permissions: perms, confirmEscalation: true });
};
const mia = await hire('Mia', 'Engineering manager'), ivan = await hire('Ivan', 'Software engineer', mia.id), vera = await hire('Vera', 'QA engineer', mia.id);
const names = { [mia.id]: 'Mia', [ivan.id]: 'Ivan', [vera.id]: 'Vera' };
const project = await api('POST', '/api/projects', { name: 'CSV export', kind: 'code', members: [mia, ivan, vera].map((e) => ({ employeeId: e.id, role: 'member' })) });
await api('POST', `/api/projects/${project.id}/connect`, { path: REPO });
await api('PATCH', `/api/projects/${project.id}`, { testCommand: 'node --test' });
const OBJECTIVE = 'Build toCsv(rows, columns) in src/csv.js (an ES module exporting the function). rows is an array of plain objects, columns an array of column names. '
  + 'Return CSV text: a header line with the column names, then one line per row with the values in column order, separated by commas, each line ending with \\n. '
  + 'A missing, null or undefined value is an empty field. Numbers and booleans are written with String(). A value that contains a comma, a double quote or a newline '
  + 'is wrapped in double quotes, and each double quote inside it is doubled. If rows is not an array, or columns is empty or holds anything but strings, throw a TypeError. '
  + 'No rows gives just the header line.';
const plan = await api('POST', '/api/objectives/plan', { objective: OBJECTIVE, projectId: project.id, managerId: mia.id });
log('plan:', plan.definition.roles.map((r) => `${r.key}=${names[r.employeeId]}`).join(' '), 'warnings:', JSON.stringify(plan.warnings));
const run = await api('POST', '/api/workflows', { name: plan.name, definition: plan.definition });
log('workflow run', run.id);

// a repeat of a call that may already have run before the restart is never approved by this driver
const allowed = (d) => d.risk !== 'recovery' && (['run_tests', 'commit_work'].includes(d.tool) || (d.tool === 'run_command' && Array.isArray(d.args?.argv) && d.args.argv[0] === 'node' && d.args.argv[1] === '--test'));
const decided = new Set(), done = new Set(); let killed = false, lastSeq = 0, nudgeSeq = 0, lastEventAt = Date.now();
const stats = { approved: 0, denied: 0, merges: 0, refusedReports: 0, reminders: 0, escalations: 0, stuck: 0 };
async function remind(employeeId) {
  const open = (await api('GET', `/api/tasks?project=${project.id}`)).find((t) => (t.assigneeId === employeeId && ['assigned', 'in_progress', 'waiting'].includes(t.status)) || (t.reviewerId === employeeId && t.status === 'in_review'));
  if (!open) return;
  try { const r = await api('POST', `/api/tasks/${open.id}/nudge`, { note: 'Follow the task step by step.', requestId: `bench-${nudgeSeq++}` }); stats.reminders++; log(`CEO reminder to ${names[r.employeeId]} (${open.title}): ${r.status}`); }
  catch (e) { stats.escalations++; log(`CEO reminder refused: ${e.message.slice(0, 220)}`); }
}
async function step() {
  for (const a of await api('GET', '/api/approvals?status=pending')) {
    if (decided.has(a.id) || a.kind === 'merge') continue; decided.add(a.id);
    const ok = allowed(a.detail ?? {});
    await api('POST', `/api/approvals/${a.id}`, { decision: ok ? 'approve' : 'deny', note: ok ? 'fixture action' : 'not part of this exercise' });
    stats[ok ? 'approved' : 'denied']++; log(`approval ${ok ? 'APPROVED' : 'DENIED'}: ${names[a.employeeId]} ${a.detail?.tool} ${String(a.summary).slice(0, 90)}`);
  }
  for (const t of await api('GET', `/api/tasks?project=${project.id}`)) {
    if (t.status !== 'awaiting_approval' || done.has(t.id)) continue;
    const v = (await api('GET', `/api/tasks/${t.id}`)).verification;
    log(`"${t.title}" awaiting approval; verification ${v.status}: ${v.reasons.join(' | ')}`);
    if (v.status !== 'verified') continue; // the server would refuse anyway
    done.add(t.id);
    const m = await api('POST', `/api/projects/${project.id}/worktrees/${t.assigneeId}/merge-request`, { taskId: t.id }).catch((e) => ({ error: e.message }));
    if (m.error) { log('  merge request failed:', m.error.slice(0, 200)); continue; }
    decided.add(m.id);
    const r = await api('POST', `/api/approvals/${m.id}`, { decision: 'approve', note: 'verified' });
    if (!r.merge?.ok) { log('  merge refused:', JSON.stringify(r.merge).slice(0, 200)); continue; }
    stats.merges++;
    await api('POST', `/api/tasks/${t.id}/approve`, { note: 'merged and verified' }).then(() => log(`  approved: ${t.title}`)).catch((e) => log('  approve refused:', e.message.slice(0, 200)));
  }
  const { events } = await api('GET', `/api/events?since=${lastSeq}`);
  if (events.length) lastEventAt = Date.now();
  for (const e of events) {
    lastSeq = Math.max(lastSeq, e.seq);
    const who = names[e.employeeId] ?? '';
    if (e.type === 'turn.tool_call') log(`  ${who} ${e.payload.name} ${JSON.stringify(e.payload.args).slice(0, 110)}`);
    else if (e.type === 'turn.tool_result' && !e.payload.ok) { if (e.payload.name === 'report_completion') stats.refusedReports++; log(`  ${who} ${e.payload.name} FAILED: ${String(e.payload.content).slice(0, 170).replace(/\s+/g, ' ')}`); }
    else if (e.type === 'turn.ended') { log(`  ${who} turn ended ${e.payload.status}${e.payload.error ? ` (${e.payload.error.message.slice(0, 90)})` : ''}`); if (e.employeeId) await remind(e.employeeId); }
    else if (e.type === 'limits.hit') { if (/repeated/.test(e.payload.limit)) stats.stuck++; log(`  limits.hit ${e.payload.limit}: ${String(e.payload.reason ?? '').slice(0, 150)}`); }
    if (!killed && e.type === 'turn.tool_result' && e.payload.ok && e.payload.name === 'write_file') {
      killed = true; log(`*** HARD KILL (taskkill /T /F) after ${who}'s first successful write_file ***`);
      await hardKill(); await sleep(1500); start(); await healthy(); log('*** restarted on the same data ***');
      const wr = await api('GET', `/api/workflow-runs/${run.id}`); if (wr.status === 'paused') { await api('POST', `/api/workflow-runs/${run.id}/resume`, {}); log('CEO resumed the run'); }
      lastSeq = 0; return;
    }
  }
}
let outcome = 'timeout';
while (Date.now() - t0 < LIMIT_MS) {
  try { await step(); } catch (e) { log('driver error:', e.message.slice(0, 200)); }
  const wr = await api('GET', `/api/workflow-runs/${run.id}`).catch(() => ({}));
  if (wr.status === 'completed') { outcome = 'completed'; break; }
  if (['failed', 'cancelled'].includes(wr.status)) { outcome = wr.status; break; }
  if (Date.now() - lastEventAt > 240_000) { outcome = 'stalled (no activity for 4 minutes)'; break; }
  await sleep(3000);
}
log('OUTCOME', outcome, JSON.stringify(stats));
await api('POST', '/api/stop-all', {}).catch(() => {});
const tasks = await Promise.all((await api('GET', `/api/tasks?project=${project.id}`)).map(async (t) => ({ title: t.title, status: t.status, who: names[t.assigneeId], verification: (await api('GET', `/api/tasks/${t.id}`)).verification })));
const report = await api('GET', `/api/reports/morning?since=${encodeURIComponent(new Date(t0).toISOString())}`).catch(() => null);
await hardKill();
// held-out tests on main, in a copy, written by the owner of the benchmark, never shown to the employees
let heldOut = 'not run';
try {
  const check = join(WORK, 'heldout'); mkdirSync(join(check, 'src'), { recursive: true });
  writeFileSync(join(check, 'package.json'), '{ "type": "module" }');
  writeFileSync(join(check, 'src', 'csv.js'), gitc('show', 'main:src/csv.js'));
  writeFileSync(join(check, 'heldout.test.js'), readFileSync(join(process.argv[1], '..', 'heldout.test.js'), 'utf8'));
  heldOut = execFileSync(process.execPath, ['--test', 'heldout.test.js'], { cwd: check, encoding: 'utf8' }).match(/ℹ (pass|fail) \d+/g)?.join(' ') ?? 'ran';
} catch (e) { heldOut = `FAILED: ${String(e.stdout ?? e.message).match(/ℹ (pass|fail) \d+/g)?.join(' ') ?? String(e.message).slice(0, 200)}`; }
log('HELD-OUT tests on main:', heldOut);
writeFileSync(join(WORK, 'result.json'), JSON.stringify({ outcome, killed, stats, tasks, heldOut, main: gitc('log', '--oneline', 'main').split('\n'), morning: report && { approvals: report.approvals.length, limits: report.limits.length, escalations: report.escalations.length, completed: report.tasks.completed.length }, elapsedS: Math.round((Date.now() - t0) / 1000) }, null, 2));
process.exit(0);
