import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ALL_TOOLS } from '../../src/tools/host';
import { checkArgv } from '../../src/tools/workspace/command';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, g, kit, makeRepo } from './helpers';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

async function setupOne(files: Record<string, string> = {}) {
  t = await fast({ commandAllowlist: ['node', 'npm', 'git'] });
  const k = kit(t);
  const a = k.coder('Ada');
  const repo = makeRepo(files);
  const p = await k.project(repo, [a]);
  const w = await t.ctx.git.ensureWorktree(p.id, a.id);
  const task = k.task(p.id, a);
  return { k, a, repo, p, w, task };
}

const approve = (id: string, decision: 'approve' | 'deny' = 'approve') => t.inject('POST', `/api/approvals/${id}`, { decision });

describe('commit_work, diff and history', () => {
  it('commits staged and unstaged work with the employee identity and records file_change evidence', async () => {
    const { k, a, p, w, task } = await setupOne();
    await k.callIn(a, task.id, 'write_file', { path: 'feature.txt', content: 'new feature\n' });
    writeFileSync(join(w.path, 'README.md'), '# demo\nchanged\n');
    const o = await k.callIn(a, task.id, 'commit_work', { message: 'feat: add feature' });
    expect(o.ok, o.content).toBe(true);
    expect(g(w.path, 'log', '-1', '--format=%an|%s')).toBe('Ada|feat: add feature');
    expect(g(w.path, 'status', '--porcelain')).toBe('');
    const ev = t.ctx.tasks.detail(task.id).evidence.find((e) => e.kind === 'file_change');
    expect(ev?.summary).toMatch(/feature\.txt/);
    // nothing left to commit
    expect((await k.callIn(a, task.id, 'commit_work', { message: 'again' })).ok).toBe(false);

    const d = (await t.inject('GET', `/api/projects/${p.id}/worktrees/${a.id}/diff`)).json();
    expect(d.diff).toContain('+new feature');
    expect(d.tooLarge).toBe(false);
    const h = (await t.inject('GET', `/api/projects/${p.id}/history?branch=${encodeURIComponent(w.branch)}`)).json();
    expect(h.map((c: any) => c.subject)).toEqual(['feat: add feature', 'initial']);
    expect((await t.inject('GET', `/api/projects/${p.id}/history?branch=--output=x`)).statusCode).toBe(400);
  });

  it('the diff includes uncommitted and untracked work and caps its size', async () => {
    const { a, p, w } = await setupOne();
    writeFileSync(join(w.path, 'README.md'), '# demo\nedited\n');
    writeFileSync(join(w.path, 'new.txt'), 'x');
    const d = (await t.inject('GET', `/api/projects/${p.id}/worktrees/${a.id}/diff`)).json();
    expect(d.diff).toContain('+edited');
    expect(d.diff).toContain('new.txt');
    writeFileSync(join(w.path, 'big.txt'), 'y\n'.repeat(400_000));
    g(w.path, 'add', 'big.txt');
    const big = (await t.inject('GET', `/api/projects/${p.id}/worktrees/${a.id}/diff`)).json();
    expect(big.tooLarge).toBe(true);
  });
});

describe('run_tests in a project', () => {
  it("runs the project's test command and records a test run and test_result evidence", async () => {
    const { k, a, p, task } = await setupOne({ 'package.json': JSON.stringify({ scripts: { test: 'node -e "console.log(42)"' } }) });
    expect(p.testCommand).toBe('npm test');
    const o = await k.callIn(a, task.id, 'run_tests', {});
    expect(o.content).toContain('42');
    const runs = (await t.inject('GET', `/api/projects/${p.id}/test-runs`)).json();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ employeeId: a.id, taskId: task.id, command: 'npm test', exitCode: 0 });
    expect(runs[0].output).toContain('42');
    const ev = t.ctx.tasks.detail(task.id).evidence.find((e) => e.kind === 'test_result');
    expect(ev?.data).toMatchObject({ exitCode: 0 });
  });
});

describe('approval-gated merge', () => {
  async function committed(path = 'feature.txt', content = 'new feature\n') {
    const s = await setupOne();
    await s.k.callIn(s.a, s.task.id, 'write_file', { path, content });
    expect((await s.k.callIn(s.a, s.task.id, 'commit_work', { message: 'feat: work' })).ok).toBe(true);
    return s;
  }

  it('a merge request always creates a CEO approval; approving merges --no-ff into the base', async () => {
    const { a, repo, p, w, task } = await committed();
    const r = await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/merge-request`, { taskId: task.id });
    expect(r.statusCode).toBe(201);
    const apr = r.json();
    expect(apr).toMatchObject({ kind: 'merge', status: 'pending' });
    expect(apr.summary).toContain(w.branch);
    expect(apr.detail).toMatchObject({ branch: w.branch, base: 'main', ahead: 1, files: ['feature.txt'], protected: true });
    expect(existsSync(join(repo, 'feature.txt'))).toBe(false); // nothing happens before the CEO decides
    // one pending merge request per branch
    expect((await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/merge-request`, {})).statusCode).toBe(409);

    const done = await approve(apr.id);
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ status: 'approved', merge: { ok: true } });
    expect(readFileSync(join(repo, 'feature.txt'), 'utf8')).toBe('new feature\n');
    expect(g(repo, 'log', '-1', '--format=%P').split(' ')).toHaveLength(2); // a merge commit
    expect(g(repo, 'status', '--porcelain')).toBe('');
    expect(t.ctx.tasks.detail(task.id).evidence.some((e) => /Merged/.test(e.summary))).toBe(true);
    expect(t.ctx.bus.since(0, 10000).some((e) => e.type === 'git.merged')).toBe(true);
  });

  it('denying does nothing', async () => {
    const { a, repo, p } = await committed();
    const apr = (await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/merge-request`, {})).json();
    expect((await approve(apr.id, 'deny')).json().status).toBe('denied');
    expect(existsSync(join(repo, 'feature.txt'))).toBe(false);
  });

  it('a merge with conflicts is aborted, leaves the base clean and the task in review', async () => {
    const { a, repo, p, task } = await committed('README.md', '# from the agent\n');
    // the CEO changes the same line on main meanwhile
    writeFileSync(join(repo, 'README.md'), '# from the owner\n');
    g(repo, 'commit', '-q', '-am', 'owner edit');
    const head = g(repo, 'rev-parse', 'HEAD');
    t.ctx.db.raw.prepare("UPDATE tasks SET status = 'in_review' WHERE id = ?").run(task.id);
    const apr = (await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/merge-request`, { taskId: task.id })).json();
    const done = (await approve(apr.id)).json();
    expect(done.merge.ok).toBe(false);
    expect(done.resolutionNote).toMatch(/conflicts in: README\.md/);
    expect(g(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(g(repo, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(repo, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# from the owner\n');
    expect(t.ctx.tasks.get(task.id).status).toBe('in_review');
  });

  it('a dirty main working tree refuses the merge', async () => {
    const { a, repo, p } = await committed();
    writeFileSync(join(repo, 'README.md'), '# uncommitted owner work\n');
    const head = g(repo, 'rev-parse', 'HEAD');
    const apr = (await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/merge-request`, {})).json();
    const done = (await approve(apr.id)).json();
    expect(done.merge.ok).toBe(false);
    expect(done.resolutionNote).toMatch(/main working tree has uncommitted changes/);
    expect(g(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# uncommitted owner work\n');
  });

  it('refuses when the base branch is not checked out in the main working tree', async () => {
    const { a, repo, p } = await committed();
    g(repo, 'switch', '-q', '-c', 'other');
    const apr = (await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/merge-request`, {})).json();
    const done = (await approve(apr.id)).json();
    expect(done.merge.ok).toBe(false);
    expect(done.resolutionNote).toMatch(/checked out/);
    expect(g(repo, 'branch', '--show-current')).toBe('other');
  });

  it('nothing to merge is a 409', async () => {
    const { a, p } = await setupOne();
    expect((await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/merge-request`, {})).statusCode).toBe(409);
  });

  it('Prepare PR writes a description file and only shows the gh command', async () => {
    const { a, p, w } = await committed();
    const r = (await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/prepare-pr`, {})).json();
    expect(r.path).toBe(join(t.ctx.dataDir, 'pr', `${w.branch}.md`));
    expect(readFileSync(r.path, 'utf8')).toContain('feature.txt');
    expect(r.command).toMatch(/^gh pr create --base main --head simployees\/ada-/);
    expect(g(p.repoPath, 'remote')).toBe(''); // nothing was pushed or added
  });
});

describe('agents can never push, merge, fetch or touch remotes', () => {
  it('no such tool exists and git refuses those subcommands', () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(names.join(' ')).not.toMatch(/push|merge|remote|pull|deploy|clone/);
    expect(names.filter((n) => n.includes('fetch'))).toEqual(['fetch_url']); // web pages (network risk), not git
    for (const sub of ['push', 'merge', 'fetch', 'pull', 'remote', 'clone', 'worktree', 'rebase', 'reset', 'tag', 'config', 'submodule']) {
      expect(() => checkArgv(['git', sub], ['git'])).toThrow();
    }
  });

  it('git push through run_command is refused in a project worktree', async () => {
    const { k, a, task } = await setupOne();
    const o = await k.callIn(a, task.id, 'run_command', { argv: ['git', 'push', 'origin', 'HEAD'] });
    expect(o.ok).toBe(false);
    expect(o.content).toMatch(/not allowed/);
  });
});
