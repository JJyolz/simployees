import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { allowedWorkingDir, workspaceRootFor } from '../../src/tools/workspace/jail';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, g, kit, makeRepo, underTmp } from './helpers';

let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

describe('connect a repository', () => {
  it('detects the repo, default branch, GitHub remote and test command', async () => {
    t = await fast();
    const repo = makeRepo({ 'package.json': JSON.stringify({ scripts: { test: 'vitest' } }) });
    expect(underTmp(repo)).toBe(true);
    g(repo, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git');
    const k = kit(t);
    const p = await k.project(join(repo, '.'), []);
    expect(realpathSync.native(p.repoPath!)).toBe(repo);
    expect(p).toMatchObject({ defaultBranch: 'main', testCommand: 'npm test', kind: 'code', remoteUrl: 'https://github.com/acme/demo', protectedBranches: ['main'] });

    const py = makeRepo({ 'pyproject.toml': '[project]\nname="x"\n' });
    expect((await k.project(py, [])).testCommand).toBe('pytest');
  });

  it('refuses a missing path, a non-repo, a UNC path and anything inside the data dir', async () => {
    t = await fast();
    const p = (await t.inject('POST', '/api/projects', { name: 'X' })).json();
    const connect = (path: string) => t.inject('POST', `/api/projects/${p.id}/connect`, { path });
    expect((await connect(join(t.ctx.dataDir, 'nope'))).statusCode).toBe(400);
    expect((await connect('\\\\server\\share\\repo')).statusCode).toBe(400);
    expect((await connect('relative\\repo')).statusCode).toBe(400);
    const plain = mkdtempSync(join(tmpdir(), 'simployees-plain-'));
    try {
      expect((await connect(plain)).statusCode).toBe(400);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
    const inside = join(t.ctx.dataDir, 'workspaces', 'r');
    mkdirSync(inside, { recursive: true });
    g(inside, 'init', '-q');
    const r = await connect(inside);
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toMatch(/data/i);
  });

  it('repoPath can only be set by connecting, not by a plain create or edit', async () => {
    t = await fast();
    expect((await t.inject('POST', '/api/projects', { name: 'X', repoPath: 'C:\\Windows' })).statusCode).toBe(400);
    const p = (await t.inject('POST', '/api/projects', { name: 'Y' })).json();
    expect((await t.inject('PATCH', `/api/projects/${p.id}`, { repoPath: 'C:\\Windows' })).statusCode).toBe(400);
  });
});

describe('worktree isolation', () => {
  it('two employees on one project get two different worktree paths and branches', async () => {
    t = await fast();
    const k = kit(t);
    const [a, b] = [k.coder('Ada'), k.coder('Ben')];
    const p = await k.project(makeRepo(), [a, b]);
    const wa = await t.ctx.git.ensureWorktree(p.id, a.id);
    const wb = await t.ctx.git.ensureWorktree(p.id, b.id);
    expect(wa.path).not.toBe(wb.path);
    expect(wa.branch).not.toBe(wb.branch);
    expect(wa.branch).toMatch(/^simployees\/ada-/);
    expect(wa.path.toLowerCase()).toContain(join('worktrees', p.id, a.id).toLowerCase());
    expect(g(wa.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(wa.branch);
    expect(g(wb.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(wb.branch);
    // reused, not duplicated
    expect((await t.ctx.git.ensureWorktree(p.id, a.id)).path).toBe(wa.path);
    expect(t.ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM workspaces WHERE removed_at IS NULL').get()).toEqual({ n: 2 });
    // concurrent calls make one worktree
    const both = await Promise.all([t.ctx.git.ensureWorktree(p.id, a.id), t.ctx.git.ensureWorktree(p.id, a.id)]);
    expect(both[0].path).toBe(both[1].path);
  });

  it('a non-member gets no worktree', async () => {
    t = await fast();
    const k = kit(t);
    const [a, c] = [k.coder('Ada'), k.coder('Cy')];
    const p = await k.project(makeRepo(), [a]);
    await expect(t.ctx.git.ensureWorktree(p.id, c.id)).rejects.toThrow(/member/);
  });

  it("a write in A's worktree is invisible in B's", async () => {
    t = await fast();
    const k = kit(t);
    const [a, b] = [k.coder('Ada'), k.coder('Ben')];
    const p = await k.project(makeRepo(), [a, b]);
    await t.ctx.git.ensureWorktree(p.id, a.id);
    await t.ctx.git.ensureWorktree(p.id, b.id);
    const ta = k.task(p.id, a);
    const tb = k.task(p.id, b);
    expect((await k.callIn(a, ta.id, 'write_file', { path: 'secret.txt', content: 'from A' })).ok).toBe(true);
    expect((await k.callIn(b, tb.id, 'read_file', { path: 'secret.txt' })).ok).toBe(false);
    expect((await k.callIn(b, tb.id, 'read_file', { path: '../' + a.id + '/secret.txt' })).ok).toBe(false);
    expect((await k.callIn(a, ta.id, 'read_file', { path: 'secret.txt' })).content).toBe('from A');
    expect((await k.callIn(a, ta.id, 'read_file', { path: 'README.md' })).content).toContain('# demo');
  });

  it('workspaceRootFor: the worktree for a project task, the personal workspace otherwise', async () => {
    t = await fast();
    const k = kit(t);
    const a = k.coder('Ada');
    const p = await k.project(makeRepo(), [a]);
    const w = await t.ctx.git.ensureWorktree(p.id, a.id);
    const inProject = k.task(p.id, a);
    const loose = k.task(undefined, a, 'Loose');
    const act = (taskId: string) => ({ refType: 'task', refId: taskId } as any);
    expect(workspaceRootFor(t.ctx, a, act(inProject.id))).toBe(w.path);
    expect(workspaceRootFor(t.ctx, a, act(loose.id))).toBe(join(t.ctx.dataDir, 'workspaces', a.id));
    expect(workspaceRootFor(t.ctx, a)).toBe(join(t.ctx.dataDir, 'workspaces', a.id));
  });

  it('a queued project task gets its worktree before the turn and runs there', async () => {
    t = await fast();
    const k = kit(t);
    const a = k.hire('Ada', { permissionProfile: 'custom', permissions: { safe: 'allow', message: 'allow', write: 'allow', exec: 'allow' }, autonomy: 'autonomous' });
    const p = await k.project(makeRepo(), [a]);
    t.mock.script(a.id, [{ tool: 'write_file', args: { path: 'hello.txt', content: 'hi' } }, { text: 'done' }]);
    k.task(p.id, a);
    await t.ctx.orchestrator.onIdle();
    const ws = t.ctx.db.raw.prepare('SELECT * FROM workspaces WHERE employee_id = ?').get(a.id) as any;
    expect(ws).toBeTruthy();
    expect(readFileSync(join(ws.path, 'hello.txt'), 'utf8')).toBe('hi');
    expect(existsSync(join(t.ctx.dataDir, 'workspaces', a.id, 'hello.txt'))).toBe(false);
  });

  it('archiving the project removes clean worktrees and keeps (and reports) dirty ones', async () => {
    t = await fast();
    const k = kit(t);
    const [a, b] = [k.coder('Ada'), k.coder('Ben')];
    const p = await k.project(makeRepo(), [a, b]);
    const wa = await t.ctx.git.ensureWorktree(p.id, a.id);
    const wb = await t.ctx.git.ensureWorktree(p.id, b.id);
    writeFileSync(join(wb.path, 'wip.txt'), 'unsaved');
    const r = await t.inject('PATCH', `/api/projects/${p.id}`, { status: 'archived' });
    expect(r.statusCode).toBe(200);
    expect(r.json().worktrees.removed).toEqual([a.id]);
    expect(r.json().worktrees.kept).toEqual([expect.objectContaining({ employeeId: b.id, reason: expect.stringMatching(/uncommitted/) })]);
    expect(existsSync(wa.path)).toBe(false);
    expect(existsSync(join(wb.path, 'wip.txt'))).toBe(true);
    // the branch with the work stays in the repo
    expect(g(p.repoPath, 'branch', '--list', wa.branch)).toContain(wa.branch);
  });

  it('archiving an employee removes their clean worktree', async () => {
    t = await fast();
    const k = kit(t);
    const a = k.coder('Ada');
    const p = await k.project(makeRepo(), [a]);
    const wa = await t.ctx.git.ensureWorktree(p.id, a.id);
    await t.ctx.org.archiveEmployee(a.id);
    await t.ctx.git.idle();
    expect(existsSync(wa.path)).toBe(false);
  });

  it('tasks on an archived project are refused with 409', async () => {
    t = await fast();
    const p = (await t.inject('POST', '/api/projects', { name: 'Old' })).json();
    await t.inject('PATCH', `/api/projects/${p.id}`, { status: 'archived' });
    expect((await t.inject('POST', '/api/tasks', { title: 'x', projectId: p.id })).statusCode).toBe(409);
  });
});

describe('allowedWorkingDir (C3)', () => {
  it("allows an employee's own project worktree, never another member's, never the data dir", async () => {
    t = await fast();
    const k = kit(t);
    const [a, b] = [k.coder('Ada'), k.coder('Ben')];
    const p = await k.project(makeRepo(), [a, b]);
    const wa = await t.ctx.git.ensureWorktree(p.id, a.id);
    expect(allowedWorkingDir(t.ctx, wa.path, a.id)).toBe(wa.path);
    expect(allowedWorkingDir(t.ctx, join(wa.path, 'src'), a.id)).toBe(join(wa.path, 'src'));
    expect(allowedWorkingDir(t.ctx, wa.path, b.id)).toBeNull();
    expect(allowedWorkingDir(t.ctx, wa.path)).toBeNull();
    expect(allowedWorkingDir(t.ctx, t.ctx.dataDir, a.id)).toBeNull();
    expect(allowedWorkingDir(t.ctx, join(t.ctx.dataDir, 'worktrees'), a.id)).toBeNull();
    expect(allowedWorkingDir(t.ctx, join(t.ctx.dataDir, 'live.db'), a.id)).toBeNull();
    expect(allowedWorkingDir(t.ctx, p.repoPath, a.id)).toBeNull();
    const ok = await t.inject('PATCH', `/api/employees/${a.id}`, { workingDir: wa.path });
    expect(ok.statusCode).toBe(200);
    expect((await t.inject('PATCH', `/api/employees/${b.id}`, { workingDir: wa.path })).statusCode).toBe(400);
  });
});
