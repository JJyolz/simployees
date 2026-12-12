// A fake Claude Code CLI for tests. Its behaviour comes from fake.json next to this file (the real child gets a
// stripped environment, so environment variables cannot steer it). Every call is appended to calls.jsonl.
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cfgFile = join(here, 'fake.json');
const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
const args = process.argv.slice(2);
const FLAGS = ['--print', '--restricted', '--safe-mode', '--tools', '--strict-mcp-config', '--disable-slash-commands',
  '--no-session-persistence', '--output-format', '--json-schema', '--system-prompt', '--model'];  // like 2.1.346: --max-turns works but is not listed

if (args[0] === '--version') { console.log(`${cfg.version ?? '2.1.346'} (Claude Code)`); process.exit(0); }
if (args[0] === '--help') { console.log(FLAGS.filter((f) => !(cfg.missingFlags ?? []).includes(f)).map((f) => `  ${f}  something`).join('\n')); process.exit(0); }
if (args[0] === 'auth') {
  const a = cfg.auth ?? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro' };
  // the real output also carries identifying fields: Simployees must drop them
  console.log(JSON.stringify({ ...a, email: 'PRIVACY-MARKER-mail@example.invalid', orgId: 'PRIVACY-MARKER-org', orgName: 'PRIVACY-MARKER-orgname', configDirectory: 'C:\\Users\\PRIVACY-MARKER\\.claude' }));
  process.exit(a.loggedIn ? 0 : 1);
}

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { stdin += d; });
process.stdin.on('end', () => {
  appendFileSync(join(here, 'calls.jsonl'), JSON.stringify({ args, cwd: process.cwd(), cwdFiles: readdirSync(process.cwd()), envKeys: Object.keys(process.env).sort(), stdin, at: Date.now() }) + '\n');
  const queue = cfg.answers ?? [];
  const next = queue.shift() ?? { kind: 'ok', output: { reply: 'ready', action: null } };
  writeFileSync(cfgFile, JSON.stringify({ ...cfg, answers: queue }));
  const usage = { input_tokens: 120, output_tokens: 30 };
  const modelUsage = { 'claude-fake-model': {} };
  switch (next.kind) {
    case 'ok': console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: next.output, usage, modelUsage, total_cost_usd: 0.42 })); process.exit(0);
    case 'quota': console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your usage limit · resets 5pm", usage, modelUsage })); process.exit(1);
    case 'auth': console.log(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in · Please run /login', usage })); process.exit(1);
    case 'offline': console.error('API Error: Connection error. fetch failed'); process.exit(1);
    case 'refusal': console.log(JSON.stringify({ type: 'result', is_error: false, stop_reason: 'refusal', result: 'I cannot help with that.', usage, modelUsage })); process.exit(0);
    case 'garbage': console.log('this is { not json'); process.exit(0);
    case 'nostruct': console.log(JSON.stringify({ type: 'result', is_error: false, result: 'plain text only', usage, modelUsage })); process.exit(0);
    case 'leak': console.log(JSON.stringify({ type: 'result', is_error: true, result: 'Failed at C:\\Users\\PRIVACY-MARKER\\secret.txt for PRIVACY-MARKER-mail@example.invalid org 123e4567-e89b-12d3-a456-426614174000', usage })); process.exit(1);
    case 'huge': process.stdout.write('x'.repeat(400 * 1024)); setTimeout(() => process.exit(0), 50); break;
    case 'slow': setTimeout(() => { appendFileSync(join(here, 'calls.jsonl'), JSON.stringify({ end: Date.now() }) + '\n'); console.log(JSON.stringify({ type: 'result', is_error: false, structured_output: { reply: 'slow', action: null }, usage, modelUsage })); process.exit(0); }, 400); break;
    case 'hang': setInterval(() => {}, 1000); break;
    case 'crash': process.exit(3);
  }
});
