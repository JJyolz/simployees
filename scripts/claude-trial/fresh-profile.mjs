// Release gate: usage: node scripts/claude-trial/fresh-profile.mjs <repo root> <new scratch folder>
// Fresh-profile check: empty user folders, a new data folder, no claude on PATH. Starts Simployees, asks the connector to
// check, reads bootstrap, stops Simployees, then lists every file the run created in the profile.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const [ROOT, P] = process.argv.slice(2);
mkdirSync(P);
for (const d of ['profile/AppData/Local', 'profile/AppData/Roaming', 'data', 'tmp']) mkdirSync(join(P, d), { recursive: true });
const env = { SystemRoot: process.env.SystemRoot, PATH: `${join(process.env.SystemRoot, 'System32')};${join(process.execPath, '..')}`, USERPROFILE: join(P, 'profile'),
  LOCALAPPDATA: join(P, 'profile/AppData/Local'), APPDATA: join(P, 'profile/AppData/Roaming'), TEMP: join(P, 'tmp'), TMP: join(P, 'tmp'), SIMPLOYEES_DATA_DIR: join(P, 'data'), SIMPLOYEES_PORT: '4484' };
const srv = spawn(process.execPath, [join(ROOT, 'node_modules/tsx/dist/cli.mjs'), join(ROOT, 'apps/server/src/main.ts')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let log = ''; srv.stdout.on('data', (b) => { log += b; }); srv.stderr.on('data', (b) => { log += b; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 80; i++) { try { if ((await fetch('http://127.0.0.1:4484/api/health')).ok) break; } catch {} await sleep(500); }
const token = readFileSync(join(P, 'data/.local-token'), 'utf8').trim();
const h = { 'x-simployees-token': token, 'content-type': 'application/json' };
const check = await (await fetch('http://127.0.0.1:4484/api/connectors/claude-cli/check', { method: 'POST', headers: h, body: '{}' })).json();
const boot = await (await fetch('http://127.0.0.1:4484/api/bootstrap', { headers: h })).json();
const emps = await (await fetch('http://127.0.0.1:4484/api/employees', { headers: h })).json();
console.log('enabled', check.enabled, '| detection', JSON.stringify(check.detection), '| signIn', JSON.stringify(check.signIn));
console.log('capabilities', JSON.stringify(boot.capabilities), '| employees', emps.length);
srv.kill(); await sleep(1000);
const walk = (d) => readdirSync(d).flatMap((n) => { const f = join(d, n); return statSync(f).isDirectory() ? walk(f) : [f.slice(P.length)]; });
console.log('profile files:', JSON.stringify(walk(join(P, 'profile'))));
console.log('server log:', log.replace(/[A-Z]:\\[^\s)]*/g, '<path>').trim().split('\n').slice(-3).join(' | '));
