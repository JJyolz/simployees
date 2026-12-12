import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { checkArgv, commandEnv, gitSafety } from '../../src/tools/workspace/command';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, g, kit, makeRepo } from './helpers';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

async function setup() {
  t = await fast({ commandAllowlist: ['node', 'git'] });
  const k = kit(t);
  const a = k.coder('Ada');
  const repo = makeRepo();
  const p = await k.project(repo, [a]);
  const w = await t.ctx.git.ensureWorktree(p.id, a.id);
  const task = k.task(p.id, a);
  const run = (...argv: string[]) => k.callIn(a, task.id, 'run_command', { argv });
  return { k, a, repo, p, w, task, run };
}

describe('C1: agent git in a project worktree is pinned to the real admin dir', () => {
  it('records the real admin dir under <repo>/.git/worktrees', async () => {
    const { repo, w } = await setup();
    expect(w.gitDir.toLowerCase().startsWith(join(repo, '.git', 'worktrees').toLowerCase())).toBe(true);
  });

  it('an agent-written fake .git gitfile in the worktree is ignored', async () => {
    const { w, run } = await setup();
    // a planted repository with its own branch and config, and a gitfile pointing at it (as a node script could write)
    const fake = makeRepo();
    g(fake, 'switch', '-q', '-c', 'planted-branch');
    g(fake, 'config', 'user.name', 'Planted');
    rmSync(join(w.path, '.git'), { force: true }); // git marks it hidden, which Windows will not overwrite
    writeFileSync(join(w.path, '.git'), `gitdir: ${join(fake, '.git')}\n`);
    const st = await run('git', 'status', '--short', '--branch');
    expect(st.ok, st.content).toBe(true);
    expect(st.content).toContain(w.branch);
    expect(st.content).not.toContain('planted-branch');
    writeFileSync(join(w.path, 'a.txt'), 'a');
    await run('git', 'add', 'a.txt');
    const c = await run('git', 'commit', '-m', 'work');
    expect(c.ok, c.content).toBe(true);
    expect(g(fake, 'log', '-1', '--format=%s')).toBe('initial');
  });

  it("hooks in the user's repo never run for agent git commands", async () => {
    const { repo, w, run } = await setup();
    const marker = join(repo, 'hook-ran.txt');
    const hook = `#!/bin/sh\necho ran > "${marker.replace(/\\/g, '/')}"\n`;
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true });
    for (const h of ['pre-commit', 'post-commit', 'commit-msg']) writeFileSync(join(repo, '.git', 'hooks', h), hook, { mode: 0o755 });
    const custom = join(repo, 'custom-hooks');
    mkdirSync(custom);
    for (const h of ['pre-commit', 'post-commit']) writeFileSync(join(custom, h), hook, { mode: 0o755 });
    g(repo, 'config', 'core.hooksPath', custom);
    writeFileSync(join(w.path, 'x.txt'), 'x');
    await run('git', 'add', 'x.txt');
    expect((await run('git', 'commit', '-m', 'agent')).ok).toBe(true);
    expect(existsSync(marker)).toBe(false);
    // sanity: the same hook does run for the owner's own commit
    writeFileSync(join(repo, 'y.txt'), 'y');
    g(repo, 'add', 'y.txt');
    g(repo, 'commit', '-q', '-m', 'owner');
    expect(existsSync(marker)).toBe(true);
  });

  it('commit_work does not run hooks either', async () => {
    const { k, a, repo, w, task } = await setup();
    const marker = join(repo, 'hook-ran.txt');
    writeFileSync(join(repo, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\necho ran > "${marker.replace(/\\/g, '/')}"\n`, { mode: 0o755 });
    writeFileSync(join(w.path, 'x.txt'), 'x');
    expect((await k.callIn(a, task.id, 'commit_work', { message: 'm' })).ok).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  it('planted config in the worktree is not read', async () => {
    const { w, run } = await setup();
    writeFileSync(join(w.path, 'config'), '[user]\n\tname = Planted\n[core]\n\tpager = planted\n');
    mkdirSync(join(w.path, 'gitdir'));
    writeFileSync(join(w.path, 'gitdir', 'config'), '[user]\n\tname = Planted\n');
    writeFileSync(join(w.path, 'z.txt'), 'z');
    await run('git', 'add', 'z.txt');
    expect((await run('git', 'commit', '-m', 'z')).ok).toBe(true);
    expect(g(w.path, 'log', '-1', '--format=%an')).toBe('Ada');
  });

  it('git init, branch, switch and checkout are refused in a project worktree', async () => {
    const { run } = await setup();
    for (const argv of [['git', 'init'], ['git', 'branch', 'x'], ['git', 'switch', 'main'], ['git', 'checkout', '-B', 'main']]) {
      const o = await run(...argv);
      expect(o.ok, argv.join(' ')).toBe(false);
    }
    expect((await run('git', 'restore', 'README.md')).ok).toBe(true);
  });

  it('commandEnv has no TODO left and strips inherited GIT_ variables', () => {
    process.env.GIT_DIR = 'C:\\evil';
    try {
      expect(Object.keys(commandEnv(process.cwd())).some((k) => /^GIT_DIR$/i.test(k))).toBe(false);
    } finally {
      delete process.env.GIT_DIR;
    }
  });
});

describe('C2: no signing with the user keyring', () => {
  it('-S, --gpg-sign and --show-signature are refused, prefix- and cluster-aware', () => {
    for (const argv of [
      ['git', 'commit', '-S', '-m', 'x'], ['git', 'commit', '-Skey', '-m', 'x'], ['git', 'commit', '-aS', '-m', 'x'],
      ['git', 'commit', '--gpg-sign', '-m', 'x'], ['git', 'commit', '--gpg-sign=KEY', '-m', 'x'], ['git', 'commit', '--gpg', '-m', 'x'],
      ['git', 'log', '--show-signature'], ['git', 'log', '--show-sig'], ['git', 'show', '--show-signature'],
    ]) expect(() => checkArgv(argv, ['git']), argv.join(' ')).toThrow();
    expect(() => checkArgv(['git', 'commit', '-am', 'fix'], ['git'])).not.toThrow();
    expect(() => checkArgv(['git', 'log', '--stat'], ['git'])).not.toThrow();
  });

  it('forces commit.gpgSign=false, tag.gpgSign=false and an empty GNUPGHOME', () => {
    const safe = join(makeRepo(), 'safe');
    const s = gitSafety(safe, 'C:\\wt');
    expect(s.args.join(' ')).toContain('commit.gpgSign=false');
    expect(s.args.join(' ')).toContain('tag.gpgSign=false');
    expect(s.args.join(' ')).toContain('log.showSignature=false');
    for (const k of ['gpg.program', 'gpg.ssh.program', 'gpg.x509.program']) expect(s.args).toContain(`${k}=${join(safe, 'no-gpg')}`);
    expect(existsSync(join(safe, 'no-gpg'))).toBe(false);
    expect(s.env.GNUPGHOME).toBe(join(safe, 'gnupg'));
    expect(readdirSync(s.env.GNUPGHOME!)).toEqual([]);
  });

  it("a repo that asks for signing still gets unsigned agent commits (gpg never runs)", async () => {
    const { repo, w, run } = await setup();
    g(repo, 'config', 'commit.gpgSign', 'true');
    g(repo, 'config', 'gpg.program', 'simployees-no-such-gpg');
    writeFileSync(join(w.path, 's.txt'), 's');
    await run('git', 'add', 's.txt');
    const c = await run('git', 'commit', '-m', 'unsigned');
    expect(c.ok, c.content).toBe(true);
    expect(g(w.path, 'cat-file', '-p', 'HEAD')).not.toContain('gpgsig');
  });
});
