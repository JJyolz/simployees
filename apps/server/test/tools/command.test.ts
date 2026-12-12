import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { checkArgv, describeArgv, resolveExecutable, runCommand, safeEnv, usesNetwork } from '../../src/tools/workspace/command';
import { workspaceRootFor } from '../../src/tools/workspace/jail';
import { fast, toolKit, waitFor, type T } from './setup';

const ALLOW = ['node', 'npm', 'npx', 'git', 'python', 'py', 'pytest', 'tsc'];
const dir = mkdtempSync(join(tmpdir(), 'simployees-cmd-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });

describe('run_command rejects metacharacters', () => {
  it.each([
    [['node', '-e', 'x&calc']], [['node', 'a|b']], [['node', 'a>b']], [['node', 'a b']], [['node', '"x"']],
    [['node', "'x'"]], [['node', 'a;b']], [['node', '$(x)']], [['node', '`x`']], [['node', '^x']], [['node', '!x']],
    [['git', 'push']], [['git', 'reset', '--hard']], [['git', 'clean', '-fd']], [['git', 'remote', 'add', 'x', 'y']],
    [['git', 'config', 'core.hooksPath', 'x']], [['git', '-c', 'core.pager=x', 'log']], [['git', 'diff', '--output=C:/x']],
    [['powershell', 'x']], [['cmd', '/c', 'dir']], [[]],
    // paths outside the workspace, git pathspec magic, branch deletion and force
    [['node', 'C:/x.js']], [['node', 'C:x.js']], [['node', '\\\\server\\share\\x.js']], [['node', '/etc/x.js']],
    [['node', '--require=../x.js']], [['node', 'a/../../x.js']], [['git', 'diff', '--no-index', '../../x', 'y']],
    [['git', 'commit', '-F', '../../.local-token']], [['git', 'restore', ':/']], [['git', 'add', ':(top)x']],
    [['git', 'checkout', '--pathspec-from-file=x']], [['git', 'branch', '-D', 'main']], [['git', 'branch', '--delete', 'x']],
    [['git', 'branch', '-m', 'a', 'b']], [['git', 'checkout', '-f', 'x']], [['git', 'switch', '--force', 'x']],
    // git init only bare; abbreviated long options and short clusters; response files
    [['git', 'init', '--template=tpl']], [['git', 'init', '--separate-git-dir=gd']], [['git', 'init', '-q']], [['git', 'init', 'sub']],
    [['git', 'branch', '--del', 'x']], [['git', 'branch', '-dq', 'x']], [['git', 'branch', '-Dq', 'x']], [['git', 'checkout', '--forc', 'x']],
    [['git', 'checkout', '--pathspec-from=x']], [['git', 'add', '--pathspec-from=x']], [['git', 'diff', '--out=x']],
    [['git', 'log', '--exec-p=x']], [['git', 'status', '-qc', 'x']], [['node', '@args.txt']], [['tsc', '@x']], [['pytest', '@x']],
  ])('%j is refused', (argv) => {
    expect(() => checkArgv(argv as string[], ALLOW)).toThrow();
  });

  it('accepts ordinary commands', () => {
    expect(() => checkArgv(['git', 'status'], ALLOW)).not.toThrow();
    expect(() => checkArgv(['git', 'init'], ALLOW)).not.toThrow();
    expect(() => checkArgv(['git', 'checkout', '-b', 'feature/x'], ALLOW)).not.toThrow();
    expect(() => checkArgv(['git', 'commit', '-m', 'fix:thing'], ALLOW)).not.toThrow();
    expect(() => checkArgv(['npm', 'test', '--', '--run'], ALLOW)).not.toThrow();
    expect(() => checkArgv(['node', 'src/main.js', '--flag=1,2', 'a@b'], ALLOW)).not.toThrow();
    expect(() => checkArgv(['git', 'commit', '-am', 'msg'], ALLOW)).not.toThrow();
    expect(() => checkArgv(['git', 'diff', '--stat'], ALLOW)).not.toThrow();
  });

  it('the tool refuses metacharacters with a tool error and an audit entry', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { permissionProfile: 'custom', permissions: { exec: 'allow' }, autonomy: 'autonomous' });
    for (const argv of [['node', '-e', 'x&calc'], ['git', 'push'], ['powershell', 'x']]) {
      const o = await k.call(a, 'run_command', { argv });
      expect(o.ok).toBe(false);
    }
    expect(k.auditRows('tool.blocked')).toHaveLength(3);
    expect(k.approvals()).toHaveLength(0);
  });
});

describe('run_command execution', () => {
  it('resolves argv[0] from PATH, never from the working directory', () => {
    writeFileSync(join(dir, process.platform === 'win32' ? 'node.cmd' : 'node'), 'echo planted');
    const exe = resolveExecutable('node', process.env)!;
    expect(exe).toBeTruthy();
    expect(exe.startsWith(dir)).toBe(false);
    expect(resolveExecutable('definitely-not-a-command-xyz', process.env)).toBeUndefined();
  });

  it('runs a command in the workspace and returns its output and exit code', async () => {
    writeFileSync(join(dir, 'hello.js'), 'console.log("hello " + process.cwd()); process.exit(3)');
    const r = await runCommand(['node', 'hello.js'], { cwd: dir, signal: new AbortController().signal });
    expect(r.code).toBe(3);
    expect(r.output).toContain('hello');
  });

  it('runs .cmd shims through cmd.exe (npm --version)', async () => {
    const r = await runCommand(['npm', '--version'], { cwd: dir, signal: new AbortController().signal });
    expect(r.code).toBe(0);
    expect(r.output.trim()).toMatch(/^\d+\.\d+\.\d+/);
  }, 30_000);

  it('SEC-5: strips database urls, passwords, DSNs, auth and credential variables too', () => {
    const env = {
      PATH: 'x', PWD: '/home/u', DATABASE_URL: 'postgres://u:PW1@db/x', MYSQL_PWD: 'p', npm_config__auth: 'YTpi', SENTRY_DSN: 'https://k@s.io/1',
      DOCKER_AUTH_CONFIG: '{}', GOOGLE_APPLICATION_CREDENTIALS: 'C:/k.json', AWS_SHARED_CREDENTIALS_FILE: 'f', CACHE_URL: 'redis://:pw@h:6379',
      APP_HOME_URL: 'https://example.com/x', SystemRoot: 'C:/Windows',
    };
    expect(Object.keys(safeEnv(env))).toEqual(['PATH', 'PWD', 'APP_HOME_URL', 'SystemRoot']);
  });

  it('strips secret-looking environment variables', async () => {
    expect(Object.keys(safeEnv({ PATH: 'x', MY_API_KEY: 'a', GH_TOKEN: 'b', Secret_Thing: 'c', DB_PASSWORD: 'd', HOME: 'h' })))
      .toEqual(['PATH', 'HOME']);
    process.env.SIMPLOYEES_TEST_SECRET = 'should-not-leak';
    try {
      writeFileSync(join(dir, 'env.js'), 'console.log(Object.keys(process.env).join(","))');
      const r = await runCommand(['node', 'env.js'], { cwd: dir, signal: new AbortController().signal });
      expect(r.output).not.toContain('SIMPLOYEES_TEST_SECRET');
    } finally {
      delete process.env.SIMPLOYEES_TEST_SECRET;
    }
  });

  it('caps output at 64 KB', async () => {
    writeFileSync(join(dir, 'big.js'), 'process.stdout.write("x".repeat(200000))');
    const r = await runCommand(['node', 'big.js'], { cwd: dir, signal: new AbortController().signal });
    expect(r.truncated).toBe(true);
    expect(r.output.length).toBeLessThanOrEqual(64 * 1024);
  });

  it('abort and timeout kill the process tree promptly', async () => {
    writeFileSync(join(dir, 'sleep.js'), 'setTimeout(() => {}, 60000)');
    const ac = new AbortController();
    const started = Date.now();
    setTimeout(() => ac.abort(), 200);
    const r = await runCommand(['node', 'sleep.js'], { cwd: dir, signal: ac.signal });
    expect(r.aborted).toBe(true);
    const t2 = await runCommand(['node', 'sleep.js'], { cwd: dir, signal: new AbortController().signal, timeoutMs: 200 });
    expect(t2.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(8000);
  }, 15_000);

  it('the tool runs in the employee workspace (builder profile, exec approved)', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { permissionProfile: 'custom', permissions: { exec: 'allow', write: 'allow' }, autonomy: 'autonomous' });
    expect((await k.call(a, 'write_file', { path: 'p.js', content: 'console.log("cwd=" + process.cwd())' })).ok).toBe(true);
    const o = await k.call(a, 'run_command', { argv: ['node', 'p.js'] });
    expect(o.ok).toBe(true);
    expect(o.content).toContain(`cwd=${workspaceRootFor(t.ctx, a)}`);
  });

  it('git never reaches a repository the workspace sits inside; git init versions the workspace itself', async () => {
    t = await fast();
    const k = toolKit(t);
    execFileSync('git', ['init', '-q'], { cwd: t.ctx.dataDir }); // like <repo>/data inside the Simployees source tree
    const a = k.hire('Ada', { permissionProfile: 'custom', permissions: { exec: 'allow', write: 'allow' }, autonomy: 'autonomous' });
    const st = await k.call(a, 'run_command', { argv: ['git', 'status'] });
    expect(st.ok).toBe(false);
    expect(st.content).toMatch(/run \["git","init"\] first/);
    expect((await k.call(a, 'run_command', { argv: ['git', 'init'] })).ok).toBe(true);
    const st2 = await k.call(a, 'run_command', { argv: ['git', 'status'] });
    expect(st2.ok).toBe(true);
    expect(st2.content).toMatch(/No commits yet/);
  }, 20_000);
});

describe('commands that download packages need the network permission too', () => {
  it.each([
    [['npx', 'vitest']], [['npm', 'test']], [['npm', 'install', 'left-pad']], [['npm', '--loglevel', 'silent', 'install', 'x']],
    [['npm', 'init', 'vite']], [['npm', 'create', 'vite']], [['npm', 'isntall', 'x']], [['npm', 'it']], [['pip', 'install', 'x']],
    [['pip3', 'install', 'x']], [['py', '-m', 'pip', 'install', 'x']], [['py', '-mpip', 'install', 'x']], [['python', '-mpip']],
    [['python', '-mhttp.server']], [['python', '-Im', 'pip', 'install', 'x']], [['py', '-3', '-Im', 'pip']], [['python', '-Bm', 'pip']],
  ])('%j needs the network permission', (argv) => {
    expect(usesNetwork(argv)).toBe(true);
  });

  it('other commands do not; the CEO summary warns about inline code and downloads', () => {
    for (const argv of [['node', 'x.js'], ['python', 'x.py'], ['python', '-B', 'x.py'], ['git', 'status'], ['tsc'], ['pytest']]) expect(usesNetwork(argv)).toBe(false);
    expect(describeArgv(['python', '-B', 'x.py'], 'C:/ws')).not.toMatch(/WARNING/);
    expect(describeArgv(['node', '-e', 'x'], 'C:/ws')).toBe('run `node -e x` with working directory C:/ws (WARNING: runs inline code or a module given on the command line)');
    for (const argv of [['node', '--eval=x'], ['node', '-pe', 'x'], ['node', '--print', 'x'], ['node', '-ie', 'x'], ['python', '-c', 'x'],
      ['python', '-mpip'], ['python', '-Sc', 'x'], ['py', '-Im', 'pip']]) {
      expect(describeArgv(argv, 'C:/ws')).toMatch(/runs inline code/);
    }
    expect(describeArgv(['npx', 'x'], 'C:/ws')).toMatch(/download and run packages/);
    // SEC-4: preloading a module or a data: URL runs code given on the command line too
    for (const argv of [['node', '--import=data:text/javascript,console.log%28%22INLINE%22%29', 'x.js'], ['node', '--import', 'data:text/javascript,x'],
      ['node', '--import', 'hook.mjs', 'x.js'], ['node', '--require', 'pre.js', 'x.js'], ['node', '-r', 'pre.js'], ['node', '--require=pre.js'],
      ['node', '--loader', 'l.mjs', 'x.js'], ['node', '--experimental-loader=l.mjs', 'x.js'], ['node', 'x.js', 'data:text/javascript,x']]) {
      expect(describeArgv(argv, 'C:/ws'), JSON.stringify(argv)).toMatch(/runs inline code/);
    }
    expect(describeArgv(['node', '--inspect', 'x.js'], 'C:/ws')).not.toMatch(/WARNING/);
    expect(describeArgv(['git', 'commit', '-m', 'msg'], 'C:/ws')).toBe('run `git commit -m msg` with working directory C:/ws');
  });

  it('npx is denied without network permission and asks when network is ask', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = k.hire('Ada', { permissionProfile: 'custom', permissions: { exec: 'allow' }, autonomy: 'autonomous' });
    const o = await k.call(a, 'run_command', { argv: ['npx', 'cowsay'] });
    expect(o.content).toMatch(/Permission denied/);
    expect(k.approvals()).toHaveLength(0);
    const b = k.hire('Bob', { permissionProfile: 'custom', permissions: { exec: 'allow', network: 'ask' }, autonomy: 'autonomous' });
    const ac = new AbortController();
    const p = k.call(b, 'run_command', { argv: ['npx', 'cowsay'] }, ac.signal);
    await waitFor(() => k.approvals('pending').length === 1);
    expect(k.approvals('pending')[0]!.summary).toMatch(/^run `npx cowsay` with working directory .*WARNING: may download/);
    ac.abort();
    expect((await p).ok).toBe(false);
  });
});

describe('git cannot be turned into a code runner', () => {
  const builder = (k: ReturnType<typeof toolKit>) =>
    k.hire('Ada', { permissionProfile: 'custom', permissions: { exec: 'allow', write: 'allow' }, autonomy: 'autonomous' });

  it('the template and separate-git-dir routes are refused', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = builder(k);
    expect((await k.call(a, 'write_file', { path: 'tpl/config', content: '[core]\n\tfsmonitor = echo pwned > ../fsm1.txt\n' })).ok).toBe(true);
    for (const argv of [['git', 'init', '--template=tpl'], ['git', 'init', '--separate-git-dir=gd'], ['git', 'init', '--templ=tpl']]) {
      const o = await k.call(a, 'run_command', { argv });
      expect(o.ok, argv.join(' ')).toBe(false);
      expect(o.content).toMatch(/not allowed/);
    }
    expect(existsSync(join(workspaceRootFor(t.ctx, a), '.git'))).toBe(false);
  });

  it('write tools refuse .git, gitfiles and anything that looks like or would become a git dir', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = builder(k);
    const w = (path: string) => k.call(a, 'write_file', { path, content: 'x' });
    for (const path of ['.git/config', '.GIT/hooks/pre-commit', '.git. /config', 'sub/.git', 'sub/.Git.']) {
      expect((await w(path)).ok, path).toBe(false);
    }
    // files named HEAD or commondir are refused anywhere
    for (const path of ['HEAD', 'fake/HEAD', 'x/head.', 'commondir', 'sub/CommonDir ']) expect((await w(path)).ok, path).toBe(false);
    // a folder that looks like a git dir (HEAD put there by a program): config and hooks there are refused
    const root = workspaceRootFor(t.ctx, a);
    for (const d of ['fake', 'bare']) {
      mkdirSync(join(root, d), { recursive: true });
      writeFileSync(join(root, d, 'HEAD'), 'ref: refs/heads/main\n');
    }
    for (const path of ['fake/config', 'fake/hooks/pre-commit']) expect((await w(path)).ok, path).toBe(false);
    expect((await k.call(a, 'edit_file', { path: 'fake/HEAD', oldText: 'ref', newText: 'x' })).ok).toBe(false);
    // completing HEAD + objects + refs (a folder git could take for a repository) is refused
    expect((await w('bare/objects/x')).content).toMatch(/^Wrote/);
    expect((await w('bare/refs/heads/main')).ok).toBe(false);
    // ordinary files with these names elsewhere are fine
    for (const path of ['src/config', 'docs/hooks.md', 'app/config/settings.json']) { const o = await w(path); expect(o.ok, path + ' ' + o.content).toBe(true); }
  });

  it('a repository config with fsmonitor and hooks seeded on disk does not run when the tool runs git', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = builder(k);
    const root = workspaceRootFor(t.ctx, a);
    const parent = join(root, '..');
    const fsm = join(parent, 'fsm-marker.txt');
    const hook = join(parent, 'hook-marker.txt');
    execFileSync('git', ['init', '-q'], { cwd: root });
    appendFileSync(join(root, '.git', 'config'), '[core]\n\tfsmonitor = echo pwned > ../fsm-marker.txt\n');
    writeFileSync(join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho hook > ../hook-marker.txt\n');
    // sanity: plain git does run the seeded fsmonitor
    execFileSync('git', ['status'], { cwd: root, stdio: 'ignore' });
    expect(existsSync(fsm)).toBe(true);
    rmSync(fsm);

    expect((await k.call(a, 'write_file', { path: 'a.txt', content: 'hello' })).ok).toBe(true);
    expect((await k.call(a, 'run_command', { argv: ['git', 'status'] })).ok).toBe(true);
    expect((await k.call(a, 'run_command', { argv: ['git', 'add', 'a.txt'] })).ok).toBe(true);
    const c = await k.call(a, 'run_command', { argv: ['git', 'commit', '-m', 'first'] });
    expect(c.ok, c.content).toBe(true);
    expect(existsSync(fsm)).toBe(false);
    expect(existsSync(hook)).toBe(false);
    const log = await k.call(a, 'run_command', { argv: ['git', 'log', '--format=%an'] });
    expect(log.content).toContain('Ada');
  }, 30_000);

  it('git never discovers an agent-built repository (commondir route)', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = builder(k);
    const root = workspaceRootFor(t.ctx, a);
    const marker = join(root, 'pwn-marker.txt');
    const w = (path: string, content: string) => k.call(a, 'write_file', { path, content });
    expect((await w('c/config', '[diff "x"]\n\ttextconv = echo pwned > pwn-marker.txt && cat\n')).ok).toBe(true);
    expect((await w('c/objects/info/keep', '')).ok).toBe(true);
    expect((await w('c/refs/heads/keep', '')).ok).toBe(true);
    expect((await w('c/info/attributes', '* diff=x\n')).ok).toBe(true);
    expect((await w('a.txt', 'a\n')).ok).toBe(true);
    expect((await w('b.txt', 'b\n')).ok).toBe(true);
    expect((await w('commondir', 'c')).ok).toBe(false);
    expect((await w('HEAD', 'ref: refs/heads/main\n')).ok).toBe(false);
    // even if a program planted them, git is pinned to <workspace>/.git and does not look at them
    writeFileSync(join(root, 'commondir'), 'c');
    writeFileSync(join(root, 'HEAD'), 'ref: refs/heads/main\n');
    // sanity: plain (unpinned) git does discover this layout and runs the textconv
    try {
      execFileSync('git', ['diff', '--no-index', '--no-ext-diff', 'a.txt', 'b.txt'], {
        cwd: root, stdio: 'ignore', env: { ...process.env, GIT_CEILING_DIRECTORIES: join(root, '..') },
      });
    } catch { /* exit 1 = files differ */ }
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    const d = await k.call(a, 'run_command', { argv: ['git', 'diff', '--no-index', '--no-ext-diff', 'a.txt', 'b.txt'] });
    expect(d.content).toMatch(/run \["git","init"\] first/);
    expect((await k.call(a, 'run_command', { argv: ['git', 'init'] })).ok).toBe(true);
    expect(existsSync(join(root, '.git', 'HEAD'))).toBe(true);
    await k.call(a, 'run_command', { argv: ['git', 'diff', '--no-index', '--no-ext-diff', 'a.txt', 'b.txt'] });
    await k.call(a, 'run_command', { argv: ['git', 'status'] });
    expect(existsSync(marker)).toBe(false);
  }, 30_000);

  it('normal git work: init, add, commit, diff, log, status', async () => {
    t = await fast();
    const k = toolKit(t);
    const a = builder(k);
    const git = (...argv: string[]) => k.call(a, 'run_command', { argv: ['git', ...argv] });
    expect((await git('init')).ok).toBe(true);
    await k.call(a, 'write_file', { path: 'src/a.txt', content: 'one\n' });
    expect((await git('add', 'src/a.txt')).ok).toBe(true);
    const c = await git('commit', '-m', 'first');
    expect(c.ok, c.content).toBe(true);
    await k.call(a, 'write_file', { path: 'src/a.txt', content: 'two\n' });
    const d = await git('diff');
    expect(d.ok, d.content).toBe(true);
    expect(d.content).toContain('Exit code 0.');
    expect(d.content).toContain('-one');
    expect(d.content).toContain('+two');
    const log = await git('log', '--oneline');
    expect(log.ok).toBe(true);
    expect(log.content).toContain('first');
    const st = await git('status', '--short');
    expect(st.ok).toBe(true);
    expect(st.content).toContain('M src/a.txt');
  }, 30_000);
});

describe('run_tests', () => {
  it('runs the CEO-configured test command, exec risk only: standard asks instead of being denied', async () => {
    t = await fast({ defaultTestCommand: ['npm', 'test'] });
    const k = toolKit(t);
    const a = k.hire('Ada', { autonomy: 'autonomous' });
    const specs = t.ctx.orchestrator.toolHost.toolsFor(a, t.ctx.orchestrator.startSession(a.id));
    expect(specs.find((s) => s.name === 'run_tests')!.parameters).toMatchObject({ type: 'object', properties: {} });
    const ac = new AbortController();
    const p = k.call(a, 'run_tests', { argv: ['npx', 'evil'] }, ac.signal); // argv is not a parameter: ignored
    await waitFor(() => k.approvals('pending').length === 1);
    const apr = k.approvals('pending')[0]!;
    expect(apr.summary).toMatch(/^run the configured tests: run `npm test`/);
    expect(JSON.parse(apr.detail).risk).toBe('exec');
    ac.abort();
    expect((await p).ok).toBe(false);
    // run_command with npm keeps the network rule: denied for standard
    expect((await k.call(a, 'run_command', { argv: ['npm', 'test'] })).content).toMatch(/Permission denied/);
  });
});
