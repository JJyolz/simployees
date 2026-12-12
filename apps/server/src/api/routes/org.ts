import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { pickSent } from '../sent';

const Company = z.object({
  name: z.string().trim().min(1).max(120), instructions: z.string(), budgetUsd: z.number().nonnegative().nullable(),
}).partial().strict();
const Move = z.object({ employeeIds: z.array(z.string()).min(1).max(500), departmentId: z.string().nullable() }).strict();
const Import = z.object({ mode: z.enum(['merge', 'replace']), org: z.unknown(), confirm: z.boolean().optional() }).strict();
const NewTeam = z.object({ name: z.string().trim().min(1).max(80), memberIds: z.array(z.string()).max(200), projectId: z.string().optional() }).strict();

/** Company settings, bulk moves, export/import and teams. Everything goes through ctx.org. */
export function orgRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.patch('/api/company', async (req) => ctx.org.updateCompany(pickSent(req.body, Company.parse(req.body))));

  app.post('/api/employees/move', async (req) => {
    const b = Move.parse(req.body);
    return { moved: ctx.org.moveEmployees(b.employeeIds, b.departmentId).length };
  });

  app.get('/api/org/export', async () => ctx.org.exportOrg());

  app.post('/api/org/import/preview', async (req) => {
    const b = Import.parse(req.body);
    return ctx.org.importOrg(b.org, { mode: b.mode, dryRun: true });
  });
  app.post('/api/org/import', async (req) => {
    const b = Import.parse(req.body);
    return ctx.org.importOrg(b.org, { mode: b.mode, confirm: b.confirm });
  });

  app.get('/api/teams', async (req) => ctx.org.listTeams({ includeArchived: (req.query as { archived?: string }).archived === '1' }));
  app.post('/api/teams', async (req, reply) => {
    const b = NewTeam.parse(req.body);
    return reply.status(201).send(ctx.org.createTeam(b.name, b.memberIds, b.projectId));
  });
  app.post('/api/teams/:id/archive', async (req) => ctx.org.archiveTeam((req.params as { id: string }).id));
}
