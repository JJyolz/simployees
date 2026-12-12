import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, g, kit, makeRepo } from './helpers';

/**
 * P0 item: automatic snapshots and guarded rollback. Before every turn in a project worktree the server keeps the
 * worktree's exact state; the CEO can roll the files back to one of those snapshots. Rollback first keeps the current
 * state, never moves the branch or touches other checkouts, accepts only that employee's own snapshots, and is
 * refused while the employee is working.
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

type Snap = { ref: string; sha: string; kind: 'turn' | 'backup'; at: string };

async function setup() {
  t = await fast();
  const k = kit(t);
  const a = k.coder('Ada');
  const repo = makeRepo({ 'app.js': 'v0\n' });
  const p = await k.project(repo, [a]);
  const task = k.task(p.id, a);
  const turn = async (steps: object[]) => {
    t.mock.script(a.id, [...steps, { text: 'ok' }] as never);
    t.ctx.orchestrator.enqueue({ employeeId: a.id, reason: 'manual', refType: 'task', refId: task.id, input: 'work' });
    await t.ctx.orchestrator.onIdle();
  };
  const snaps = async () => (await t.inject('GET', `/api/projects/${p.id}/worktrees/${a.id}/snapshots`)).json() as Snap[];
  const rollback = (sha: string) => t.inject('POST', `/api/projects/${p.id}/worktrees/${a.id}/rollback`, { sha });
  return { k, a, p, task, repo, turn, snaps, rollback };
}

describe('P0: automatic snapshots and guarded rollback', () => {
  it('each turn in a worktree starts with a snapshot; rollback restores those files and keeps everything else', async () => {
    const s = await setup();
    await s.turn([{ tool: 'write_file', args: { path: 'app.js', content: 'v1 good\n' } }, { tool: 'write_file', args: { path: 'notes.md', content: 'n1\n' } }]);
    await s.turn([{ tool: 'write_file', args: { path: 'app.js', content: 'v2 BROKEN\n' } }, { tool: 'write_file', args: { path: 'junk.txt', content: 'x' } }]);
    const ws = (await t.inject('GET', `/api/projects/${s.p.id}/worktrees`)).json()[0].path as string;
    const list = await s.snaps();
    expect(list.filter((x) => x.kind === 'turn')).toHaveLength(2); // newest first
    const beforeTurn2 = list[0]!;
    expect(g(s.repo, 'show', `${beforeTurn2.sha}:app.js`)).toBe('v1 good');
    const branchHead = g(ws, 'rev-parse', 'HEAD');

    const r = await s.rollback(beforeTurn2.sha);
    expect(r.statusCode, r.body).toBe(200);
    expect(readFileSync(join(ws, 'app.js'), 'utf8')).toBe('v1 good\n');
    expect(readFileSync(join(ws, 'notes.md'), 'utf8')).toBe('n1\n');
    expect(existsSync(join(ws, 'junk.txt'))).toBe(false);
    expect(g(ws, 'rev-parse', 'HEAD')).toBe(branchHead); // the branch did not move
    // the state before the rollback is kept and listed
    const backup = r.json().backupSha as string;
    expect(g(s.repo, 'show', `${backup}:app.js`)).toBe('v2 BROKEN');
    expect((await s.snaps()).some((x) => x.kind === 'backup' && x.sha === backup)).toBe(true);
    expect(g(s.repo, 'status', '--porcelain')).toBe(''); // the person's checkout is untouched
  });

  it('accepts only this employee\'s snapshots, and never while they are working', async () => {
    const s = await setup();
    await s.turn([{ tool: 'write_file', args: { path: 'app.js', content: 'v1\n' } }]);
    // a commit that is not one of Ada's snapshots (the person's own work on main)
    writeFileSync(join(s.repo, 'human.txt'), 'mine\n');
    g(s.repo, 'add', '-A'); g(s.repo, 'commit', '-q', '-m', 'human work');
    const main = g(s.repo, 'rev-parse', 'main');
    expect((await s.rollback(main)).statusCode).toBe(404);
    expect((await s.rollback('not-a-sha')).statusCode).toBe(400);
    const snap = (await s.snaps())[0]!;
    const busy = await s.k.inTurn(s.a, s.task.id, async () => s.rollback(snap.sha));
    expect(busy.statusCode).toBe(409);
  });

  it('a turn outside a project worktree takes no snapshot; the snapshot list of a person without a worktree is 404', async () => {
    const s = await setup();
    t.mock.script(s.a.id, [{ text: 'hi' }]);
    t.ctx.orchestrator.enqueue({ employeeId: s.a.id, reason: 'manual', input: 'say hi' });
    await t.ctx.orchestrator.onIdle();
    expect((await t.inject('GET', `/api/projects/${s.p.id}/worktrees/${s.a.id}/snapshots`)).statusCode).toBe(404);
    writeFileSync(join(s.repo, 'human.txt'), 'mine\n');
    expect(g(s.repo, 'status', '--porcelain')).toBe('?? human.txt');
  });
});

describe('P0 item 7: rollback guards', () => {
  it('another employee\'s snapshot is refused (404), and so is rollback in the demo company', async () => {
    const s = await setup();
    const b = s.k.coder('Bob');
    await t.inject('PATCH', `/api/projects/${s.p.id}`, { members: [{ employeeId: s.a.id, role: 'member' }, { employeeId: b.id, role: 'member' }] });
    const tb = s.k.task(s.p.id, b);
    for (const content of ['b1\n', 'b2\n']) { // the second turn's snapshot holds Bob's own uncommitted file
      t.mock.script(b.id, [{ tool: 'write_file', args: { path: 'b.js', content } }, { text: 'ok' }]);
      t.ctx.orchestrator.enqueue({ employeeId: b.id, reason: 'manual', refType: 'task', refId: tb.id, input: 'work' });
      await t.ctx.orchestrator.onIdle();
    }
    await s.turn([{ tool: 'write_file', args: { path: 'a.js', content: 'a\n' } }]);
    const adaShas = new Set((await s.snaps()).map((x) => x.sha));
    const bobOnly = ((await t.inject('GET', `/api/projects/${s.p.id}/worktrees/${b.id}/snapshots`)).json() as Snap[]).find((x) => !adaShas.has(x.sha));
    expect(bobOnly).toBeDefined();
    expect((await s.rollback(bobOnly!.sha)).statusCode).toBe(404);
    (t.ctx as { mode: string }).mode = 'demo';
    const demo = await s.rollback((await s.snaps())[0]!.sha);
    expect(demo.statusCode).toBe(409);
    expect(demo.json().error.message).toMatch(/demo company/);
  });
});
