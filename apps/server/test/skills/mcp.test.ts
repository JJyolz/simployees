import { afterEach, describe, expect, it, vi } from 'vitest';

const spawned = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  const wrap = <F extends (...a: any[]) => any>(name: string, f: F) => ((...a: any[]) => { spawned.calls.push(name); return f(...a); }) as F;
  return {
    ...real, spawn: wrap('spawn', real.spawn), exec: wrap('exec', real.exec), execFile: wrap('execFile', real.execFile),
    execSync: wrap('execSync', real.execSync), execFileSync: wrap('execFileSync', real.execFileSync), spawnSync: wrap('spawnSync', real.spawnSync), fork: wrap('fork', real.fork),
  };
});

import { isPrivateHost, launchConfig, type McpServer } from '../../src/skills/mcp';
import { fast, toolKit, type T } from '../tools/setup';

let t: T;
afterEach(async () => { vi.restoreAllMocks(); await t?.close(); t = undefined as any; });

const stdio = { name: 'Files', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:/work'], notes: 'read files' };
const http = { name: 'Docs', transport: 'http', url: 'https://mcp.example.com/sse' };

describe('MCP registry', () => {
  it('stores entries and assignments as data: nothing is spawned or connected', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    spawned.calls.length = 0;
    const s1 = await t.inject('POST', '/api/mcp', stdio);
    expect(s1.statusCode).toBe(201);
    expect(s1.json()).toMatchObject({ name: 'Files', transport: 'stdio', command: 'npx', args: stdio.args, url: null, enabled: true, notes: 'read files' });
    const s2 = (await t.inject('POST', '/api/mcp', http)).json();
    expect(s2).toMatchObject({ transport: 'http', url: http.url, command: null, args: [] });
    expect((await t.inject('PATCH', `/api/mcp/${s2.id}`, { enabled: false })).json()).toMatchObject({ enabled: false });
    expect((await t.inject('PATCH', `/api/employees/${a.id}/mcp`, { mcpIds: [s1.json().id, s2.id], confirmEscalation: true })).statusCode).toBe(200);
    expect((await t.inject('GET', `/api/employees/${a.id}/mcp`)).json().map((m: any) => m.name).sort()).toEqual(['Docs', 'Files']);
    expect(k.auditRows('employee.mcp')).toHaveLength(1);
    expect(k.auditRows('mcp.create')).toHaveLength(2);
    expect(spawned.calls).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await t.inject('DELETE', `/api/mcp/${s2.id}`)).statusCode).toBe(204);
    expect((await t.inject('GET', `/api/employees/${a.id}/mcp`)).json().map((m: any) => m.name)).toEqual(['Files']);
  });

  it('validates commands and urls', async () => {
    t = await fast();
    const bad = [
      { ...stdio, command: 'npx && calc' },
      { ...stdio, command: 'node; rm -rf /' },
      { ...stdio, command: 'cmd /c dir' },
      { ...stdio, command: '$(evil)' },
      { ...stdio, command: '..\\tools\\x.exe' },
      { ...stdio, command: '' },
      { ...stdio, args: ['ok', 'line\nbreak'] },
      { ...http, url: 'file:///C:/secrets.json' },
      { ...http, url: 'javascript:alert(1)' },
      { ...http, url: 'not a url' },
      { ...http, url: 'https://user:hunter2pw@mcp.example.com/sse' }, // P11
      { ...http, url: 'https://tok@mcp.example.com/sse' },
      { name: 'x', transport: 'stdio' },
      { name: 'x', transport: 'http' },
    ];
    for (const b of bad) expect((await t.inject('POST', '/api/mcp', b)).statusCode, JSON.stringify(b)).toBe(400);
    for (const command of ['node', 'my-server.exe', 'C:\\Program Files\\Tool\\server.exe', '/usr/local/bin/mcp-server']) {
      expect((await t.inject('POST', '/api/mcp', { ...stdio, name: command, command })).statusCode, command).toBe(201);
    }
    expect((await t.inject('POST', '/api/mcp', { ...http, url: 'http://127.0.0.1:3000/mcp' })).statusCode).toBe(201);
  });

  it('P11: a token in an http url query is masked in the audit log', async () => {
    t = await fast();
    const k = toolKit(t);
    const m = (await t.inject('POST', '/api/mcp', { ...http, url: 'https://mcp.example.com/sse?api_key=QueryTok3nValue99&x=1' })).json();
    await t.inject('PATCH', `/api/mcp/${m.id}`, { url: 'https://mcp.example.com/sse?token=OtherTok3nValue77' });
    const rows = JSON.stringify([...k.auditRows('mcp.create'), ...k.auditRows('mcp.update')]);
    expect(rows).not.toContain('QueryTok3nValue99');
    expect(rows).not.toContain('OtherTok3nValue77');
    expect(rows).toContain('api_key=***');
  });

  it('assigning an MCP server is an escalation the CEO must confirm (server gate)', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada');
    const files = (await t.inject('POST', '/api/mcp', stdio)).json();
    const docs = (await t.inject('POST', '/api/mcp', http)).json();
    const no = await t.inject('PATCH', `/api/employees/${a.id}/mcp`, { mcpIds: [files.id] });
    expect(no.statusCode).toBe(409);
    expect(no.json().error).toMatchObject({ code: 'escalation_requires_confirmation', reasons: ['Can use MCP server Files (tools outside Simployees approval control)'] });
    expect((await t.inject('GET', `/api/employees/${a.id}/mcp`)).json()).toEqual([]);
    expect((await t.inject('PATCH', `/api/employees/${a.id}/mcp`, { mcpIds: [files.id], confirmEscalation: true })).statusCode).toBe(200);
    // keeping or removing what was already confirmed needs nothing; adding another does
    expect((await t.inject('PATCH', `/api/employees/${a.id}/mcp`, { mcpIds: [files.id] })).statusCode).toBe(200);
    const more = await t.inject('PATCH', `/api/employees/${a.id}/mcp`, { mcpIds: [files.id, docs.id] });
    expect(more.json().error.reasons).toEqual(['Can use MCP server Docs (tools outside Simployees approval control)']);
    expect((await t.inject('PATCH', `/api/employees/${a.id}/mcp`, { mcpIds: [] })).statusCode).toBe(200);
    // a copy of an employee with an MCP server gets it too, so duplicating asks as well
    await t.inject('PATCH', `/api/employees/${a.id}/mcp`, { mcpIds: [files.id], confirmEscalation: true });
    const dup = await t.inject('POST', `/api/employees/${a.id}/duplicate`, {});
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.reasons).toContain('Can use MCP server Files (tools outside Simployees approval control)');
    expect((await t.inject('POST', `/api/employees/${a.id}/duplicate`, { confirmEscalation: true })).statusCode).toBe(201);
  });

  it('trusting an entry with an interpreter or a private address is an escalation too', async () => {
    t = await fast();
    const py = { ...stdio, name: 'Py', command: 'python', args: ['-m', 'my_server'], allowInterpreter: true };
    const no = await t.inject('POST', '/api/mcp', py);
    expect(no.statusCode).toBe(409);
    expect(no.json().error.reasons[0]).toMatch(/Py may start a shell or script interpreter/);
    expect((await t.inject('POST', '/api/mcp', { ...py, confirmEscalation: true })).json()).toMatchObject({ allowInterpreter: true });
    const local = (await t.inject('POST', '/api/mcp', { ...http, url: 'http://127.0.0.1:3000/mcp' })).json();
    expect(local.allowPrivate).toBe(false);
    expect((await t.inject('PATCH', `/api/mcp/${local.id}`, { allowPrivate: true })).statusCode).toBe(409);
    expect((await t.inject('PATCH', `/api/mcp/${local.id}`, { allowPrivate: true, confirmEscalation: true })).json()).toMatchObject({ allowPrivate: true });
    expect((await t.inject('PATCH', `/api/mcp/${local.id}`, { notes: 'still trusted' })).statusCode).toBe(200);
  });

  it('changing what an assigned server runs is an escalation too; notes, enabling and unassigned entries are not', async () => {
    t = await fast();
    const a = toolKit(t).hire('Ada');
    const files = (await t.inject('POST', '/api/mcp', stdio)).json();
    const spare = (await t.inject('POST', '/api/mcp', { ...stdio, name: 'Spare' })).json();
    await t.inject('PATCH', `/api/employees/${a.id}/mcp`, { mcpIds: [files.id], confirmEscalation: true });
    for (const change of [{ command: 'uvx' }, { args: ['-y', 'other-server'] }, { transport: 'http', url: 'https://x.example/mcp' }]) {
      const r = await t.inject('PATCH', `/api/mcp/${files.id}`, change);
      expect(r.statusCode, JSON.stringify(change)).toBe(409);
      expect(r.json().error.reasons[0]).toMatch(/Files.*1 employee/);
    }
    expect((await t.inject('PATCH', `/api/mcp/${files.id}`, { notes: 'n', enabled: false })).statusCode).toBe(200);
    expect((await t.inject('PATCH', `/api/mcp/${files.id}`, { args: ['-y', 'other-server'], confirmEscalation: true })).json().args).toEqual(['-y', 'other-server']);
    expect((await t.inject('PATCH', `/api/mcp/${spare.id}`, { command: 'uvx' })).statusCode).toBe(200);
  });
});

const entry = (over: Partial<McpServer>): McpServer => ({
  id: 'mcp_1', name: 'X', transport: 'stdio', command: 'npx', args: [], url: null, enabled: true, notes: '',
  allowInterpreter: false, allowPrivate: false, createdAt: '', updatedAt: '', ...over,
});

describe('launchConfig (re-checked when a Claude turn starts)', () => {
  it('passes plain programs and public https', () => {
    expect(launchConfig(entry({ args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:/work'] }))).toEqual({
      ok: true, server: { name: 'X', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:/work'] },
    });
    expect(launchConfig(entry({ command: 'C:\\Program Files\\Tool\\server.exe' })).ok).toBe(true);
    expect(launchConfig(entry({ transport: 'http', command: null, url: 'https://mcp.example.com/mcp' }))).toEqual({
      ok: true, server: { name: 'X', transport: 'http', url: 'https://mcp.example.com/mcp' },
    });
  });

  it('refuses interpreters unless the entry allows them', () => {
    for (const command of ['cmd', 'cmd.exe', 'powershell', 'pwsh', 'bash', 'sh', 'wsl', 'python', 'python3.12', 'py', 'node', 'C:\\Python312\\python.exe', 'C:\\tools\\run.cmd', '/opt/x/start.sh']) {
      const r = launchConfig(entry({ command }));
      expect(r.ok, command).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(/interpreter/);
      expect(launchConfig(entry({ command, allowInterpreter: true })).ok, command).toBe(true);
    }
  });

  it('package runners used to run a shell command or an arbitrary script count as interpreters', () => {
    for (const [command, args] of [['npx', ['-c', 'calc']], ['npx', ['--call', 'calc']], ['npx', ['--call=calc']], ['npm', ['exec', 'x']], ['npm', ['run', 'start']],
      ['pnpm', ['dlx', 'x']], ['yarn', ['dlx', 'x']], ['uv', ['run', 'x']], ['bunx', ['-c', 'x']]] as [string, string[]][]) {
      const r = launchConfig(entry({ command, args }));
      expect(r.ok, `${command} ${args.join(' ')}`).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(/interpreter/);
      expect(launchConfig(entry({ command, args, allowInterpreter: true })).ok).toBe(true);
    }
    expect(launchConfig(entry({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:/work'] })).ok).toBe(true);
    expect(launchConfig(entry({ command: 'uvx', args: ['mcp-server-fetch'] })).ok).toBe(true);
  });

  it('SEC-7: Windows program launchers and git -c count as interpreters', () => {
    for (const [command, args] of [
      ['conhost', ['powershell', '-enc', 'ZQBjAGgAbwA=']], ['C:\\Windows\\System32\\conhost.exe', ['cmd.exe', '/c', 'marker']],
      ['forfiles', ['/p', 'C:\\Windows', '/m', 'win.ini', '/c', 'marker']], ['rundll32', ['url.dll,FileProtocolHandler', 'marker.exe']],
      ['regsvr32', ['/s', 'x.dll']], ['mshta', ['x.hta']], ['wscript', ['x.vbs']], ['cscript.exe', ['x.js']],
      ['git', ['-c', 'core.pager=marker', 'log']], ['git.exe', ['-ccore.pager=marker', 'log']], ['git', ['--config-env=core.pager=X', 'log']],
    ] as [string, string[]][]) {
      const r = launchConfig(entry({ command, args }));
      expect(r.ok, `${command} ${args.join(' ')}`).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(/interpreter/);
    }
  });

  it('git is an interpreter with any arguments; trailing dots and spaces do not hide a name; npx cannot wrap a script runner', () => {
    for (const [command, args] of [
      ['git', ['log']], ['git', ['rebase', '--exec', 'marker', 'HEAD~1']], ['git', ['submodule', 'foreach', 'marker']],
      ['cmd.exe.', ['/c', 'marker']], ['powershell.exe. ', []], ['C:\\Windows\\System32\\conhost.exe.', ['marker']], ['cmd.', []], ['npm.cmd.', ['start']],
      ['npx', ['npm', 'start']], ['npx', ['-y', 'yarn', 'serve']], ['npx', ['--yes', 'pnpm@9', 'serve']], ['bunx', ['node', 'x.js']],
      ['corepack', ['pnpm', 'serve']], ['yarnpkg', ['serve']],
      // round 2: a runner or interpreter anywhere in the arguments
      ['npx', ['-p', 'cowsay', 'npm', 'start']], ['npx', ['-y', 'cross-env', 'npm', 'start']], ['npx', ['-y', 'tsx', 'server.ts']],
      ['npx', ['-y', 'ts-node', 'server.ts']], ['npx', ['--package=tsx', 'tsx', 's.ts']], ['tsx', ['s.ts']], ['cross-env', ['A=1', 'node', 'x']],
    ] as [string, string[]][]) {
      const r = launchConfig(entry({ command, args }));
      expect(r.ok, `${command} ${args.join(' ')}`).toBe(false);
    }
    expect(launchConfig(entry({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:/work'] })).ok).toBe(true);
  });

  it('P12: npm, yarn and pnpm run package scripts with any subcommand, so they count as interpreters', () => {
    for (const [command, args] of [['npm', ['start']], ['npm', ['test']], ['npm', ['install']], ['npm', ['ci']], ['npm.cmd', ['start']],
      ['yarn', ['serve']], ['yarn', []], ['pnpm', ['serve']], ['pnpm', ['install']]] as [string, string[]][]) {
      const r = launchConfig(entry({ command, args }));
      expect(r.ok, `${command} ${args.join(' ')}`).toBe(false);
      expect(launchConfig(entry({ command, args, allowInterpreter: true })).ok).toBe(true);
    }
  });

  it('P11: an http url with a user name or password is refused; it would be sent to Claude Code and shown in audit', () => {
    const r = launchConfig(entry({ transport: 'http', command: null, url: 'https://user:pw@mcp.example.com/mcp' }));
    expect(r.ok).toBe(false);
    expect(launchConfig(entry({ transport: 'http', command: null, url: 'https://tok@mcp.example.com/mcp' })).ok).toBe(false);
  });

  it('refuses shell characters in arguments and commands that are no longer valid', () => {
    for (const a of ['a&b', 'x|y', '$(id)', '%PATH%', 'a;b', '`x`', '>out']) expect(launchConfig(entry({ args: ['ok', a] })).ok, a).toBe(false);
    expect(launchConfig(entry({ command: 'npx && calc' })).ok).toBe(false);
    expect(launchConfig(entry({ command: 'python', args: ['-c', 'print(1)'], allowInterpreter: true })).ok).toBe(false);
  });

  it('refuses loopback and private urls unless the entry allows them, and non-http urls always', () => {
    for (const url of ['http://127.0.0.1:3000/mcp', 'http://localhost/mcp', 'http://10.1.2.3/', 'http://192.168.0.5/', 'http://172.20.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/', 'http://0.0.0.0/']) {
      expect(launchConfig(entry({ transport: 'http', command: null, url })).ok, url).toBe(false);
      expect(launchConfig(entry({ transport: 'http', command: null, url, allowPrivate: true })).ok, url).toBe(true);
    }
    expect(launchConfig(entry({ transport: 'http', command: null, url: 'file:///C:/x', allowPrivate: true })).ok).toBe(false);
    expect(isPrivateHost('mcp.example.com')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
  });
});
