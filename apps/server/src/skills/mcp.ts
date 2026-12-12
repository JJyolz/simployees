import { isIP } from 'node:net';
import { basename, posix, win32 } from 'node:path';
import { newId } from '@simployees/shared';
import { z } from 'zod';
import type { Db } from '../db/db';
import type { ExternalMcpServer } from '../runtime/types';

/**
 * The MCP server registry. Entries are data only: Simployees itself never starts, spawns or connects to them. The Claude
 * adapter (Task 21) receives a claude-sdk employee's assigned, enabled entries after `launchConfig` re-checks them,
 * and Claude Code starts or connects to them; Ollama gets none. `allowInterpreter` / `allowPrivate` are CEO-confirmed
 * exceptions to the launch rules.
 */
export interface McpServer {
  id: string; name: string; transport: 'stdio' | 'http'; command: string | null; args: string[]; url: string | null;
  enabled: boolean; notes: string; allowInterpreter: boolean; allowPrivate: boolean; createdAt: string; updatedAt: string;
}

// Characters a shell would treat specially; a stdio command is handed to a process launcher later, never to a shell.
const SHELL_META = /[&|;<>^%$`"'(){}[\]!*?~\r\n\t\0]/;
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A plain executable name (`npx`, `my-server.exe`) or an absolute path, with no shell syntax. */
export function validCommand(cmd: string): boolean {
  if (!cmd || cmd !== cmd.trim() || SHELL_META.test(cmd)) return false;
  if (PLAIN_NAME.test(cmd)) return true;
  const driveAbs = /^[A-Za-z]:[\\/]/.test(cmd) && win32.isAbsolute(cmd);
  const posixAbs = cmd.startsWith('/') && posix.isAbsolute(cmd);
  if (!driveAbs && !posixAbs) return false;
  // no `..` segments: the path must say exactly which program it is
  return !cmd.split(/[\\/]+/).some((s) => s === '..' || s === '.');
}

export function validUrl(u: string): boolean {
  try {
    const p = new URL(u);
    // no user name or password in the url: it would be handed to Claude Code and shown in the API and audit (P11)
    return (p.protocol === 'http:' || p.protocol === 'https:') && !!p.hostname && !p.username && !p.password;
  } catch {
    return false;
  }
}

const Arg = z.string().max(1000).refine((a) => !/[\r\n\0]/.test(a), 'arguments may not contain line breaks');
const Base = {
  name: z.string().trim().min(1).max(80),
  notes: z.string().max(4000).default(''),
  enabled: z.boolean().default(true),
};
export const NewMcpSchema = z.discriminatedUnion('transport', [
  z.object({
    ...Base, transport: z.literal('stdio'),
    command: z.string().refine(validCommand, 'command must be a plain executable name or an absolute path, with no shell characters'),
    args: z.array(Arg).max(50).default([]),
    allowInterpreter: z.boolean().default(false),
  }).strict(),
  z.object({
    ...Base, transport: z.literal('http'),
    url: z.string().max(2000).refine(validUrl, 'url must be an http:// or https:// address'),
    allowPrivate: z.boolean().default(false),
  }).strict(),
]);
export type NewMcp = z.infer<typeof NewMcpSchema>;

type Row = Record<string, any>;
const now = () => new Date().toISOString();
const toMcp = (r: Row): McpServer => ({
  id: r.id, name: r.name, transport: r.transport, command: r.command, args: JSON.parse(r.args), url: r.url,
  enabled: r.enabled === 1, notes: r.notes, allowInterpreter: r.allow_interpreter === 1, allowPrivate: r.allow_private === 1,
  createdAt: r.created_at, updatedAt: r.updated_at,
});

function write(db: Db, id: string, m: NewMcp, createdAt: string): void {
  db.raw.prepare(
    `INSERT INTO mcp_servers (id, name, transport, command, args, url, enabled, notes, allow_interpreter, allow_private, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, transport=excluded.transport, command=excluded.command, args=excluded.args,
       url=excluded.url, enabled=excluded.enabled, notes=excluded.notes, allow_interpreter=excluded.allow_interpreter,
       allow_private=excluded.allow_private, updated_at=excluded.updated_at`,
  ).run(
    id, m.name, m.transport, m.transport === 'stdio' ? m.command : null, JSON.stringify(m.transport === 'stdio' ? m.args : []),
    m.transport === 'http' ? m.url : null, m.enabled ? 1 : 0, m.notes,
    m.transport === 'stdio' && m.allowInterpreter ? 1 : 0, m.transport === 'http' && m.allowPrivate ? 1 : 0, createdAt, now(),
  );
}

export function createMcp(db: Db, m: NewMcp): McpServer {
  const id = newId('mcp');
  write(db, id, m, now());
  return getMcp(db, id)!;
}

/** Replaces the entry with `next` (already merged with the current values and validated). */
export function replaceMcp(db: Db, id: string, next: NewMcp): McpServer {
  write(db, id, next, getMcp(db, id)!.createdAt);
  return getMcp(db, id)!;
}

export function getMcp(db: Db, id: string): McpServer | undefined {
  const r = db.raw.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as Row | undefined;
  return r && toMcp(r);
}

export function listMcp(db: Db): McpServer[] {
  return (db.raw.prepare('SELECT * FROM mcp_servers ORDER BY lower(name), rowid').all() as Row[]).map(toMcp);
}

export function deleteMcp(db: Db, id: string): boolean {
  return db.raw.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id).changes > 0;
}

export function employeeMcp(db: Db, employeeId: string): McpServer[] {
  return (db.raw.prepare('SELECT m.* FROM employee_mcp a JOIN mcp_servers m ON m.id = a.mcp_id WHERE a.employee_id = ? ORDER BY lower(m.name)')
    .all(employeeId) as Row[]).map(toMcp);
}

export function setEmployeeMcp(db: Db, employeeId: string, mcpIds: string[]): void {
  db.tx(() => {
    db.raw.prepare('DELETE FROM employee_mcp WHERE employee_id = ?').run(employeeId);
    const add = db.raw.prepare('INSERT OR IGNORE INTO employee_mcp (employee_id, mcp_id) VALUES (?, ?)');
    for (const id of mcpIds) add.run(employeeId, id);
  });
}

/** What the CEO sees and edits: the stored entry as a NewMcp. */
export function asInput(m: McpServer): NewMcp {
  return m.transport === 'stdio'
    ? { name: m.name, notes: m.notes, enabled: m.enabled, transport: 'stdio', command: m.command ?? '', args: m.args, allowInterpreter: m.allowInterpreter }
    : { name: m.name, notes: m.notes, enabled: m.enabled, transport: 'http', url: m.url ?? '', allowPrivate: m.allowPrivate };
}

/** CEO-confirmed exceptions to the launch rules an entry carries; each one needs `confirmEscalation` when it is turned on. */
export function mcpTrustEscalations(m: NewMcp): string[] {
  if (m.transport === 'stdio' && m.allowInterpreter) return [`MCP server ${m.name} may start a shell or script interpreter (${m.command})`];
  if (m.transport === 'http' && m.allowPrivate) return [`MCP server ${m.name} may connect to this computer or a private network address`];
  return [];
}

// Programs that run code given on their command line or in a script file: `python -c`, `node -e`, `cmd /c`, …
const INTERPRETERS = new Set([
  'cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh', 'dash', 'fish', 'wsl', 'wscript', 'cscript', 'mshta', 'python', 'python3', 'pythonw', 'py',
  'node', 'deno', 'bun', 'perl', 'ruby', 'php', 'lua', 'osascript',
  // Windows programs that start another program or run script/DLL code named in their arguments (SEC-7)
  'conhost', 'forfiles', 'rundll32', 'regsvr32', 'msbuild', 'installutil', 'wmic', 'schtasks', 'explorer', 'pcalua', 'runas', 'msiexec',
  // git runs programs through many routes (-c, rebase --exec, submodule foreach, bisect run, --upload-pack…); no MCP
  // server is a plain git command
  'git',
  // run a TypeScript file, or any command line given after them
  'tsx', 'ts-node', 'cross-env',
]);
const SCRIPT_EXT = /\.(cmd|bat|ps1|vbs|js|mjs|cjs|py|sh)$/i;

// Package runners: fine for fetching and starting a server package, but these arguments make them run a shell
// command (`npx -c`, `--call`) or an arbitrary script/package command (`npm exec|run`, `pnpm dlx`, `uv run`).
const RUNNERS = new Set(['npx', 'pnpx', 'uvx', 'uv', 'bunx', 'pipx']);
const RUNNER_ARGS = new Set(['-c', '--call', 'exec', 'x', 'dlx', 'run', 'run-script', 'shell']);
// package managers: every subcommand can run package.json scripts (`npm start|test`, install lifecycle scripts, a bare
// `yarn <script>`), so any use counts (P12)
const SCRIPT_RUNNERS = new Set(['npm', 'yarn', 'pnpm', 'yarnpkg', 'corepack']);

/**
 * A program name as Windows resolves it: the last path part, lower case, without trailing dots and spaces (Windows
 * drops them, so `cmd.exe.` starts cmd) and without a runnable extension.
 */
function programName(cmd: string): string {
  return basename(cmd.replace(/\\/g, '/')).toLowerCase().replace(/[. ]+$/, '').replace(/\.(exe|cmd|bat|com)$/, '');
}

/** True when the command, with these arguments, runs code given on the command line or a script. */
export function usesInterpreter(cmd: string, args: string[]): boolean {
  if (isInterpreter(cmd)) return true;
  const name = programName(cmd);
  if (SCRIPT_RUNNERS.has(name)) return true;
  if (!RUNNERS.has(name)) return false;
  // a runner that fetches or starts an interpreter or a script runner anywhere in its arguments (`npx npm start`,
  // `npx -p cowsay npm start`, `npx -y cross-env npm start`, `npx --package=tsx tsx s.ts`); fails closed on lookalikes
  const named = (a: string) => {
    const n = a.replace(/^--?[\w-]+=/, '').replace(/(?<=.)@[^/]*$/, '');
    return !!n && (SCRIPT_RUNNERS.has(programName(n)) || isInterpreter(n));
  };
  if (args.some(named)) return true;
  return args.some((a) => RUNNER_ARGS.has(a.toLowerCase()) || /^(-c|--call)=/i.test(a));
}

/** A url for the audit log, with values of secret-looking query parameters (token, key, secret, auth…) masked (P11). */
export function maskUrl(url: string | null): string | null {
  return url && url.replace(/([?&][^=&#]*(?:token|key|secret|auth|pass|sig)[^=&#]*=)[^&#]*/gi, '$1***');
}

/** True when `cmd` names an interpreter or a script file a shell or interpreter would run. */
export function isInterpreter(cmd: string): boolean {
  const name = basename(cmd.replace(/\\/g, '/')).toLowerCase().replace(/[. ]+$/, '');
  if (SCRIPT_EXT.test(name)) return true;
  const prog = programName(cmd);
  return INTERPRETERS.has(prog) || /^python\d[\d.]*$/.test(prog);
}

/** Loopback, private, link-local and unspecified addresses (by literal host; names are not resolved). */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (isIP(h) === 4) {
    const [a, b] = h.split('.').map(Number) as [number, number];
    return a === 127 || a === 10 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(h) === 6) {
    if (h === '::1' || h === '::') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isPrivateHost(mapped[1]!);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h); // the URL parser writes ::ffff:127.0.0.1 as ::ffff:7f00:1
    if (hex) {
      const [hi, lo] = [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16)];
      return isPrivateHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return /^f[cd]/.test(h) || /^fe[89ab]/.test(h);
  }
  return false;
}

/**
 * Re-checks an entry right before it is handed to Claude Code (rules may have changed since it was saved): a plain
 * executable name or absolute path, no interpreter unless `allowInterpreter`, no shell characters in arguments
 * (Claude Code may launch through a shell on Windows); http(s) only, no loopback/private address unless `allowPrivate`.
 */
export function launchConfig(m: McpServer): { ok: true; server: ExternalMcpServer } | { ok: false; reason: string } {
  if (m.transport === 'stdio') {
    const command = m.command ?? '';
    if (!validCommand(command)) return { ok: false, reason: `its command "${command}" is not a plain program name or absolute path` };
    if (usesInterpreter(command, m.args) && !m.allowInterpreter) {
      return { ok: false, reason: `its command "${command}" is a shell or script interpreter; allow that in the MCP server's settings if you trust it` };
    }
    const bad = m.args.find((a) => SHELL_META.test(a));
    if (bad !== undefined) return { ok: false, reason: `an argument contains shell characters: ${JSON.stringify(bad)}` };
    return { ok: true, server: { name: m.name, transport: 'stdio', command, args: [...m.args] } };
  }
  const url = m.url ?? '';
  if (!validUrl(url)) return { ok: false, reason: `its url "${url}" is not an http:// or https:// address` };
  if (isPrivateHost(new URL(url).hostname) && !m.allowPrivate) {
    return { ok: false, reason: `its url points at this computer or a private network; allow that in the MCP server's settings if you trust it` };
  }
  return { ok: true, server: { name: m.name, transport: 'http', url } };
}
