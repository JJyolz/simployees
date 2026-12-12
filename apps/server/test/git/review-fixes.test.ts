import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runCommand, runTestsTool } from '../../src/tools/workspace/command';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, g, kit, makeRepo } from './helpers';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

async function setup(files: Record<string, string> = {}) {
  t = await fast({ commandAllowlist: ['node', 'npm', 'git'] });
  const k = kit(t);
  const a = k.coder('Ada');
  const repo = makeRepo(files);
  const p = await k.project(repo, [a]);
  const w = await t.ctx.git.ensureWorktree(p.id, a.id);
  const task = k.task(p.id, a);
  const commit = async (path: string, content: string) => {
    await k.callIn(a, task.id, 'write_file', { path, content });
    const o = await k.callIn(a, task.id, 'commit_work', { message: `add ${path}` });
    expect(o.ok, o.content).toBe(true);
  };
  const request = async () => (await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/merge-request`, {})).json();
  const approve = async (id: string, note?: string) => (await t.inject('POST', `/api/approvals/${id}`, { decision: 'approve', ...(note ? { note } : {}) })).json();
  return { k, a, repo, p, w, task, commit, request, approve };
}

const hook = (marker: string) => `#!/bin/sh\necho "$0" >> "${marker.replace(/\\/g, '/')}"\n`;

describe('server-side git never runs the repository hooks', () => {
  it('list, diff, merge request, approve and archive run no hook (hooks dir and core.hooksPath)', async () => {
    const { repo, p, w, a, commit, request, approve } = await setup();
    await commit('feature.txt', 'x\n');
    const marker = join(repo, '..', `simployees-hook-marker-${Date.now()}.txt`);
    try {
      const names = ['post-index-change', 'pre-merge-commit', 'post-merge', 'pre-commit', 'post-checkout', 'reference-transaction'];
      for (const n of names) writeFileSync(join(repo, '.git', 'hooks', n), hook(marker), { mode: 0o755 });
      writeFileSync(join(w.path, 'touched.txt'), 'changes the index state'); // so status has something to refresh
      expect((await t.inject('GET', `/api/projects/${p.id}/worktrees`)).statusCode).toBe(200);
      expect((await t.inject('GET', `/api/projects/${p.id}/worktrees/${a.id}/diff`)).statusCode).toBe(200);
      rmSync(join(w.path, 'touched.txt'));
      const apr = await request();
      expect((await approve(apr.id)).merge.ok).toBe(true);
      // the same hooks through core.hooksPath in the repository config
      const custom = join(repo, '.git', 'custom-hooks');
      mkdirSync(custom);
      for (const n of names) writeFileSync(join(custom, n), hook(marker), { mode: 0o755 });
      g(repo, 'config', 'core.hooksPath', custom);
      expect((await t.inject('GET', `/api/projects/${p.id}/worktrees`)).statusCode).toBe(200);
      const arch = (await t.inject('PATCH', `/api/projects/${p.id}`, { status: 'archived' })).json();
      expect(arch.worktrees.removed).toEqual([a.id]);
      expect(existsSync(marker)).toBe(false);
      // sanity: the owner's own git does run them
      writeFileSync(join(repo, 'owner.txt'), 'o');
      g(repo, 'add', 'owner.txt');
      expect(existsSync(marker)).toBe(true);
    } finally {
      rmSync(marker, { force: true });
    }
  });
});

describe('the merge is pinned to the reviewed commit', () => {
  it('a commit after the request is refused with "branch moved since review"; a new request merges', async () => {
    const { repo, p, w, a, commit, request, approve } = await setup();
    await commit('one.txt', '1\n');
    const apr = await request();
    expect(apr.detail.sha).toBe(g(repo, 'rev-parse', w.branch));
    await commit('two.txt', '2\n'); // after review
    const head = g(repo, 'rev-parse', 'HEAD');
    const done = await approve(apr.id, 'looks good');
    expect(done.merge).toMatchObject({ ok: false });
    expect(done.resolutionNote).toBe('looks good | branch moved since review — request again');
    expect(g(repo, 'rev-parse', 'HEAD')).toBe(head);
    const wt = (await t.inject('GET', `/api/projects/${p.id}/worktrees`)).json();
    expect(wt[0].lastMerge).toMatchObject({ status: 'refused', note: 'branch moved since review — request again' });

    const again = await request();
    const ok = await approve(again.id);
    expect(ok.merge.ok).toBe(true);
    expect(readFileSync(join(repo, 'two.txt'), 'utf8')).toBe('2\n');
    expect((await t.inject('GET', `/api/projects/${p.id}/worktrees`)).json()[0].lastMerge.status).toBe('merged');
    expect(a.id).toBeTruthy();
  });

  it('refuses when the base branch is checked out in another worktree', async () => {
    const { repo, commit, request, approve } = await setup();
    await commit('one.txt', '1\n');
    const other = mkdtempSync(join(tmpdir(), 'simployees-git-other-'));
    rmSync(other, { recursive: true });
    try {
      g(repo, 'worktree', 'add', '--force', other, 'main');
      const done = await approve((await request()).id);
      expect(done.merge.ok).toBe(false);
      expect(done.resolutionNote).toMatch(/checked out in another worktree/);
    } finally {
      g(repo, 'worktree', 'remove', '--force', other);
    }
  });
});

describe('connect and Prepare PR guards', () => {
  it('refuses a repository that contains the data dir, and reconnecting elsewhere while worktrees exist', async () => {
    const { p } = await setup();
    // a repository that holds the data folder (like the Simployees folder itself with data/ inside)
    const outer = makeRepo();
    const realData = t.ctx.dataDir;
    const nested = join(outer, 'data');
    mkdirSync(nested);
    (t.ctx as { dataDir: string }).dataDir = nested;
    try {
      const fresh = (await t.inject('POST', '/api/projects', { name: 'Outer' })).json();
      const r = await t.inject('POST', `/api/projects/${fresh.id}/connect`, { path: outer });
      expect(r.statusCode).toBe(400);
      expect(r.json().error.message).toMatch(/contains the Simployees data folder/);
    } finally {
      (t.ctx as { dataDir: string }).dataDir = realData;
    }
    const r2 = await t.inject('POST', `/api/projects/${p.id}/connect`, { path: makeRepo() });
    expect(r2.statusCode).toBe(409);
    expect(r2.json().error.message).toMatch(/already has worktrees/);
  });

  it('project names are one line and the gh command is one line without % or quotes', async () => {
    const { p, a, commit } = await setup();
    expect((await t.inject('POST', '/api/projects', { name: 'Two\nlines' })).statusCode).toBe(400);
    expect((await t.inject('PATCH', `/api/projects/${p.id}`, { name: 'a\rb' })).statusCode).toBe(400);
    await t.inject('PATCH', `/api/projects/${p.id}`, { name: 'Shop %PATH% "x"' });
    await commit('f.txt', 'f');
    const r = (await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/prepare-pr`, {})).json();
    expect(r.command).not.toMatch(/[\r\n%]/);
    expect(r.command).toContain('--title "Shop PATH x: work by Ada"');
  });
});

describe('agent processes get no credentials', () => {
  it('every agent process has the credential-free git env and no forge/cloud tokens', async () => {
    const { k, a, w, task } = await setup();
    const vars = { GH_TOKEN: 'x', GITHUB_TOKEN: 'x', GITLAB_TOKEN: 'x', NPM_TOKEN: 'x', NODE_AUTH_TOKEN: 'x', AWS_ACCESS_KEY_ID: 'x', AZURE_CLIENT_SECRET: 'x', GITHUB_ACTOR: 'x', AWS_REGION: 'x' };
    Object.assign(process.env, vars);
    try {
      writeFileSync(join(w.path, 'env.js'), 'console.log(JSON.stringify(process.env))');
      const o = await k.callIn(a, task.id, 'run_command', { argv: ['node', 'env.js'] });
      expect(o.ok, o.content).toBe(true);
      const env = JSON.parse(o.content.split('\n').find((l) => l.startsWith('{'))!) as Record<string, string>;
      for (const key of Object.keys(vars)) expect(env[key], key).toBeUndefined();
      expect(env.GIT_CONFIG_NOSYSTEM).toBe('1');
      expect(env.GIT_TERMINAL_PROMPT).toBe('0');
      expect(env.GCM_INTERACTIVE).toBe('never');
      expect(env.GIT_SSH_COMMAND).toBe('false');
      expect(readFileSync(env.GIT_CONFIG_GLOBAL!, 'utf8')).toBe('');
      expect(existsSync(env.GIT_ASKPASS!)).toBe(false);
      expect(env.SSH_ASKPASS).toBe(env.GIT_ASKPASS);
      // and a git started by that process sees no global config (no credential helper)
      const r = await runCommand(['git', 'config', '--global', '--list'], { cwd: w.path, signal: new AbortController().signal, gitSafeDir: join(t.ctx.dataDir, 'git-safe'), worktree: { path: w.path, gitDir: w.gitDir } });
      expect(r.output.trim()).toBe('');
    } finally {
      for (const key of Object.keys(vars)) delete process.env[key];
    }
  });

  it('the run_tests approval says the scripts come from the working copy and warns when they changed', async () => {
    const { k, a, w, task } = await setup({ 'package.json': JSON.stringify({ scripts: { test: 'node -e "1"' } }) });
    const say = () => k.inTurn(a, task.id, async () => runTestsTool.describe!(t.ctx, a, {}));
    const plain = await say();
    expect(plain).toContain("runs the project's test command (npm test) using scripts from Ada's working copy");
    expect(plain).not.toContain('⚠');
    writeFileSync(join(w.path, 'package.json'), JSON.stringify({ scripts: { test: 'git push' } }));
    expect(await say()).toContain('⚠ the employee changed the test scripts (package.json)');
  });
});
