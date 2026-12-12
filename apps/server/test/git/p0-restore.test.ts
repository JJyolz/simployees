import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, g, kit, makeRepo } from './helpers';

/**
 * P0 / D: the CEO can undo an employee's uncommitted edits in their worktree. Everything is first kept in a backup
 * commit (nothing is lost); the person's own checkout and the employee's commits are never touched.
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

describe('P0-D: restore an employee worktree', () => {
  it('keeps a backup of every edit, then returns the worktree to its last commit; the human checkout is untouched', async () => {
    t = await fast();
    const repo = makeRepo({ 'app.ts': 'export const v = 1;\n' });
    const k = kit(t);
    const a = k.coder('Ada');
    const p = await k.project(repo, [a]);
    const task = k.task(p.id, a);
    await t.ctx.git.ensureWorktree(p.id, a.id);
    expect((await k.callIn(a, task.id, 'write_file', { path: 'app.ts', content: 'export const v = 2;\n' })).ok).toBe(true);
    expect((await k.callIn(a, task.id, 'commit_work', { message: 'v2' })).ok).toBe(true);
    expect((await k.callIn(a, task.id, 'write_file', { path: 'app.ts', content: 'BROKEN\n' })).ok).toBe(true);
    expect((await k.callIn(a, task.id, 'write_file', { path: 'scratch/new.md', content: 'agent notes\n' })).ok).toBe(true);
    writeFileSync(join(repo, 'human.txt'), 'my own work in progress\n'); // the person's checkout, uncommitted

    const ws = (await t.inject('GET', `/api/projects/${p.id}/worktrees`)).json().find((w: { employeeId: string }) => w.employeeId === a.id);
    const r = await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/restore`);
    expect(r.statusCode).toBe(200);
    const out = r.json() as { backupRef: string; sha: string; files: string[] };
    expect(out.backupRef).toMatch(/^refs\/simployees\/backups\//);

    expect(readFileSync(join(ws.path, 'app.ts'), 'utf8')).toBe('export const v = 2;\n'); // the employee's commit stays
    expect(existsSync(join(ws.path, 'scratch', 'new.md'))).toBe(false);
    expect(g(ws.path, 'status', '--porcelain')).toBe('');
    // nothing is lost: the backup holds both edits
    expect(g(repo, 'show', `${out.sha}:app.ts`)).toBe('BROKEN');
    expect(g(repo, 'show', `${out.sha}:scratch/new.md`)).toBe('agent notes');
    // the person's checkout and branch are untouched
    expect(readFileSync(join(repo, 'human.txt'), 'utf8')).toBe('my own work in progress\n');
    expect(g(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  });

  it('refuses while the employee is in a turn, and does nothing when there is nothing to undo', async () => {
    t = await fast();
    const repo = makeRepo();
    const k = kit(t);
    const a = k.coder('Ada');
    const p = await k.project(repo, [a]);
    const task = k.task(p.id, a);
    await t.ctx.git.ensureWorktree(p.id, a.id);
    await k.callIn(a, task.id, 'write_file', { path: 'x.md', content: 'x' });
    const busy = await k.inTurn(a, task.id, async () => t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/restore`));
    expect(busy.statusCode).toBe(409);
    expect((await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/restore`)).json().files).toEqual(['?? x.md']);
    expect((await t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/restore`)).json()).toEqual({ backupRef: null, sha: null, files: [] });
  });
});
