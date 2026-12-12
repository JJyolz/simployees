import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { registerSecret } from '../../events/redact';

/**
 * `<dataDir>/secrets.json`: the Anthropic API key, on this computer only. Written with mode 0600 (owner-only on
 * Linux/macOS; on Windows Node can only set read-only, so the file has the data folder's ACL: see README.md section 16).
 * Every stored key is registered with `redact()` when saved and at boot. No API returns it; the Claude adapter reads
 * it per turn and hands it to Claude Code through the SDK `env` option only.
 */
const FILE = 'secrets.json';

export const AnthropicKey = z.string().trim()
  .regex(/^sk-ant-[A-Za-z0-9_-]{16,300}$/, 'That does not look like an Anthropic API key (they start with sk-ant-).');

const Store = z.object({ anthropic: z.object({ apiKey: z.string(), savedAt: z.string() }).optional() }).passthrough();
type Store = z.infer<typeof Store>;

function read(dataDir: string): Store {
  const file = join(dataDir, FILE);
  if (!existsSync(file)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    raw = undefined;
  }
  const parsed = Store.safeParse(raw);
  if (!parsed.success) throw new Error(`${file} is damaged (not a valid secrets file). Delete it, then save the Anthropic API key again in Settings.`);
  return parsed.data;
}

function write(dataDir: string, s: Store): void {
  const file = join(dataDir, FILE);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

export function readAnthropicKey(dataDir: string): string | undefined {
  return read(dataDir).anthropic?.apiKey || undefined;
}

export function saveAnthropicKey(dataDir: string, apiKey: string): void {
  const key = AnthropicKey.parse(apiKey);
  registerSecret(key);
  write(dataDir, { ...read(dataDir), anthropic: { apiKey: key, savedAt: new Date().toISOString() } });
}

export function deleteAnthropicKey(dataDir: string): void {
  const { anthropic: _gone, ...rest } = read(dataDir);
  if (Object.keys(rest).length) write(dataDir, rest);
  else rmSync(join(dataDir, FILE), { force: true });
}

/** At boot: mask every stored key (and the ANTHROPIC_API_KEY variable) wherever redact() runs. */
export function registerStoredSecrets(dataDir: string, env: NodeJS.ProcessEnv = process.env): void {
  const key = readAnthropicKey(dataDir);
  if (key) registerSecret(key);
  if (env.ANTHROPIC_API_KEY) registerSecret(env.ANTHROPIC_API_KEY);
}

/** Which key the Claude adapter uses: the one saved in Settings, else the ANTHROPIC_API_KEY variable. */
export function anthropicKeySource(dataDir: string, env: NodeJS.ProcessEnv = process.env): 'settings' | 'environment' | null {
  return readAnthropicKey(dataDir) ? 'settings' : env.ANTHROPIC_API_KEY ? 'environment' : null;
}
