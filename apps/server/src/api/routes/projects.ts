import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { BRANCH_RE } from '../../git/git';

const Member = z.object({ employeeId: z.string().min(1).max(100), role: z.string().trim().max(60).default('member') }).strict();
const Branch = z.string().trim().min(1).max(100).regex(BRANCH_RE, 'not a valid branch name');
// no repoPath: a repository is set only by connecting it (POST /api/projects/:id/connect), which checks it
const Base = {
  name: z.string().trim().min(1).max(120).regex(/^[^\r\n]*$/, 'one line, no line breaks'), description: z.string().max(4000), objective: z.string().max(4000),
  kind: z.enum(['code', 'general']), defaultBranch: Branch, testCommand: z.string().trim().max(500).nullable(),
};
const NewProject = z.object(Base).partial({ description: true, objective: true, kind: true, defaultBranch: true, testCommand: true })
  .extend({ members: z.array(Member).max(100).optional() }).strict();
const Patch = z.object({ ...Base, status: z.enum(['active', 'archived']), protectedBranches: z.array(Branch).max(20) }).partial()
  .extend({ members: z.array(Member).max(100).optional() }).strict();

/** The CEO creates and edits projects; agents have no project tool. Archiving also removes clean worktrees. */
export function projectRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/projects', async () => ctx.projects.list());

  app.get('/api/projects/:id', async (req) => ctx.projects.get((req.params as { id: string }).id));

  app.get('/api/projects/:id/dependencies', async (req) => ctx.projects.dependencies((req.params as { id: string }).id));

  app.post('/api/projects', async (req, reply) => {
    reply.status(201);
    return ctx.projects.create(NewProject.parse(req.body ?? {}));
  });

  app.patch('/api/projects/:id', async (req) => {
    const id = (req.params as { id: string }).id;
    const before = ctx.projects.get(id);
    const p = ctx.projects.update(id, Patch.parse(req.body ?? {}));
    if (before.status !== 'archived' && p.status === 'archived') return { ...p, worktrees: await ctx.git.removeProjectWorktrees(id) };
    return p;
  });
}
