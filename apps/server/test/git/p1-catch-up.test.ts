import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, expect, it } from 'vitest';
import { fast, type T } from '../tools/setup';
import { cleanupRepos, g, kit, makeRepo } from './helpers';

/**
 * Found live in the Claude Code CLI trial (run 2): the reviewer's worktree was made before the implementation was
 * merged and never saw it. Before a turn, a clean worktree that is only behind the base branch is fast-forwarded.
 */
let t: T;
afterEach(async () => { await t?.close(); t = undefined as any; });
afterAll(cleanupRepos);

async function setup() {
  t = await fast({ commandAllowlist: ['node', 'git'] });
  const k = kit(t);
  const vera = k.coder('Vera');
  const repo = makeRepo({ 'README.md': '# x\n' });
  const p = await k.project(repo, [vera]);
  const ws = await t.ctx.git.ensureWorktree(p.id, vera.id);
  // the implementation lands on main after Vera's worktree exists
  writeFileSync(join(repo, 'csv.js'), 'export const toCsv = () => "";\n');
  g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'merged implementation');
  return { ws, repo };
}

it('a clean worktree behind main is brought up to date before the turn', async () => {
  const { ws } = await setup();
  expect(existsSync(join(ws.path, 'csv.js'))).toBe(false);
  expect(await t.ctx.git.catchUpWithBase(ws)).toBe(true);
  expect(existsSync(join(ws.path, 'csv.js'))).toBe(true);
  expect(await t.ctx.git.catchUpWithBase(ws)).toBe(false); // already up to date
});

it('uncommitted changes or own commits are never touched', async () => {
  const { ws } = await setup();
  writeFileSync(join(ws.path, 'notes.md'), 'draft\n');
  expect(await t.ctx.git.catchUpWithBase(ws)).toBe(false);
  expect(existsSync(join(ws.path, 'csv.js'))).toBe(false);
  g(ws.path, 'add', '-A'); g(ws.path, '-c', 'user.name=V', '-c', 'user.email=v@example.invalid', 'commit', '-q', '-m', 'own work');
  expect(await t.ctx.git.catchUpWithBase(ws)).toBe(false); // diverged: left alone
  expect(existsSync(join(ws.path, 'csv.js'))).toBe(false);
});

it('leaves a worktree on a different branch alone', async () => {
  const { ws } = await setup();
  g(ws.path, 'switch', '-q', '-c', 'manual-review');
  const head = g(ws.path, 'rev-parse', 'HEAD');
  await expect(t.ctx.git.catchUpWithBase(ws)).rejects.toThrow(/different branch/);
  expect(g(ws.path, 'rev-parse', 'HEAD')).toBe(head);
});

it('protects ignored local files when the base begins tracking their path', async () => {
  const { ws } = await setup();
  const path = join(ws.path, 'csv.js');
  writeFileSync(join(ws.path, '.gitignore'), 'csv.js\n.gitignore\n');
  writeFileSync(path, 'local copy');
  expect(g(ws.path, 'status', '--porcelain')).toBe('');
  await expect(t.ctx.git.catchUpWithBase(ws)).rejects.toThrow();
  expect(readFileSync(path, 'utf8')).toBe('local copy');
});
