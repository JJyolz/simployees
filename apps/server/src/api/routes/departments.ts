import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { listDepartments } from '../../org/repo';
import { pickSent } from '../sent';

const Create = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().optional(),
  parentId: z.string().optional(),
}).strict();

const Patch = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string(),
  instructions: z.string(),
  managerId: z.string().nullable(),
  parentId: z.string().nullable(),
  budgetUsd: z.number().nonnegative().nullable(),
  color: z.string().nullable(),
}).partial().strict();

const Archive = z.object({ moveTo: z.string().optional() }).strict();

export function departmentRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/departments', async () => listDepartments(ctx.db));

  app.post('/api/departments', async (req, reply) =>
    reply.status(201).send(ctx.org.createDepartment(Create.parse(req.body))));

  app.patch('/api/departments/:id', async (req) =>
    ctx.org.updateDepartment((req.params as { id: string }).id, pickSent(req.body, Patch.parse(req.body))));

  app.post('/api/departments/:id/archive', async (req) =>
    ctx.org.archiveDepartment((req.params as { id: string }).id, Archive.parse(req.body ?? {})));
}
