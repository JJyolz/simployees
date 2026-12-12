import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { refuseInDemo } from '../../demo/mode';

const Id = z.string().min(1).max(100);
type P = { id: string; emp: string };

/**
 * The CEO's door to connected repositories: connect, worktrees, diffs, history, test runs, merge requests and
 * PR preparation. Merges happen only when the CEO approves the merge request (POST /api/approvals/:id). Nothing
 * here pushes; "Prepare PR" only writes a description and returns the command for the user to run.
 */
export function gitRoutes(app: FastifyInstance, ctx: AppContext): void {
  const params = (req: { params: unknown }) => req.params as P;

  app.post('/api/projects/:id/connect', async (req) => {
    refuseInDemo(ctx, 'Connecting a repository');
    return ctx.git.connect(params(req).id, z.object({ path: z.string().trim().min(1).max(500) }).strict().parse(req.body ?? {}).path);
  });

  app.get('/api/projects/:id/worktrees', async (req) => ctx.git.listWorktrees(params(req).id));

  app.post('/api/projects/:id/worktrees', async (req, reply) => {
    refuseInDemo(ctx, 'Creating a worktree');
    const { employeeId } = z.object({ employeeId: Id }).strict().parse(req.body ?? {});
    reply.status(201);
    return ctx.git.ensureWorktree(params(req).id, employeeId);
  });

  app.get('/api/projects/:id/worktrees/:emp/diff', async (req) => ctx.git.diff(params(req).id, params(req).emp));

  app.get('/api/projects/:id/history', async (req) =>
    ctx.git.history(params(req).id, z.object({ branch: z.string().max(200).optional() }).parse(req.query).branch));

  app.get('/api/projects/:id/test-runs', async (req) => {
    ctx.projects.get(params(req).id);
    return ctx.git.testRuns(params(req).id);
  });

  /** P0-D: undo the employee's uncommitted edits; everything is kept in a backup commit first (see GitService). */
  app.post('/api/projects/:id/worktrees/:emp/restore', async (req) => {
    refuseInDemo(ctx, 'Restoring a worktree');
    return ctx.git.restoreWorktree(params(req).id, params(req).emp);
  });

  /** P0: snapshots taken before each turn, and backups, newest first. */
  app.get('/api/projects/:id/worktrees/:emp/snapshots', async (req) => ctx.git.snapshots(params(req).id, params(req).emp));
  /** P0: guarded rollback of the worktree's files to one of this employee's snapshots (the current state is kept first). */
  app.post('/api/projects/:id/worktrees/:emp/rollback', async (req) => {
    refuseInDemo(ctx, 'Rolling back a worktree');
    const { sha } = z.object({ sha: z.string().min(1).max(64) }).strict().parse(req.body ?? {});
    return ctx.git.rollback(params(req).id, params(req).emp, sha);
  });

  app.post('/api/projects/:id/worktrees/:emp/merge-request', async (req, reply) => {
    refuseInDemo(ctx, 'A merge request');
    const { taskId } = z.object({ taskId: Id.optional() }).strict().parse(req.body ?? {});
    reply.status(201);
    return ctx.git.mergeRequest(params(req).id, params(req).emp, taskId);
  });

  app.post('/api/projects/:id/worktrees/:emp/prepare-pr', async (req) => {
    refuseInDemo(ctx, 'Prepare PR');
    return ctx.git.preparePr(params(req).id, params(req).emp);
  });
}
