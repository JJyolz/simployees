import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { companyPart, type AppContext } from '../../context';
import { audit } from '../../events/audit';
import {
  KINDS, SCOPES, createKnowledge, deleteKnowledge, getKnowledge, listVersions, queryKnowledge, updateKnowledge,
} from '../../knowledge/repo';
import { getDepartment } from '../../org/repo';
import { getProject } from '../../tasks/repo';
import { invalid, notFound } from '../errors';

const Text = { title: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(50_000), tags: z.string().trim().max(300) };
const NewEntry = z.object({
  scope: z.enum(SCOPES), scopeId: z.string().max(100).nullable().optional(), kind: z.enum(KINDS), ...Text, tags: Text.tags.optional(),
}).strict();
const Patch = z.object(Text).partial().strict();
const Search = z.object({
  q: z.string().max(500).optional(), scope: z.enum(SCOPES).optional(), kind: z.enum(KINDS).optional(),
  projectId: z.string().max(100).optional(), employeeId: z.string().max(100).optional(), departmentId: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

/** The CEO reads and edits all knowledge. Private memory is written by its employee, so the CEO can read and delete it only. */
export function knowledgeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const db = companyPart(ctx, 'db');
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  const live = (req: { params: unknown }) => {
    const k = getKnowledge(db, id(req));
    if (!k || k.deletedAt) throw notFound('knowledge entry');
    return k;
  };

  app.get('/api/knowledge', async (req) => {
    const f = Search.parse(req.query ?? {});
    const scopeId = f.projectId ?? f.employeeId ?? f.departmentId;
    return queryKnowledge(db, { q: f.q, viewer: 'ceo', scope: f.scope, kind: f.kind, scopeId, limit: f.limit });
  });

  app.get('/api/knowledge/:id', async (req) => live(req));

  app.post('/api/knowledge', async (req, reply) => {
    const b = NewEntry.parse(req.body ?? {});
    if (b.scope === 'employee' || b.kind === 'memory') throw invalid('Private memory is written by its employee; it cannot be created here.');
    if (b.scope !== 'company') {
      const found = !b.scopeId ? false : b.scope === 'department' ? !!getDepartment(db, b.scopeId) : !!getProject(db, b.scopeId);
      if (!found) throw invalid(`scopeId must be an existing ${b.scope}`);
    }
    const k = createKnowledge(db, { ...b, createdBy: 'ceo' });
    audit(db, 'ceo', 'knowledge.create', k.id, { scope: k.scope, kind: k.kind, title: k.title });
    return reply.status(201).send(k);
  });

  app.patch('/api/knowledge/:id', async (req) => {
    const cur = live(req);
    if (cur.kind === 'memory') throw invalid('Private memory is written by its employee; it cannot be edited here.');
    const p = Patch.parse(req.body ?? {});
    if (!Object.keys(p).length) throw invalid('nothing to change');
    const k = updateKnowledge(db, cur.id, p, 'ceo')!;
    audit(db, 'ceo', 'knowledge.update', k.id, { version: k.version });
    return k;
  });

  app.delete('/api/knowledge/:id', async (req, reply) => {
    const cur = live(req);
    deleteKnowledge(db, cur.id);
    audit(db, 'ceo', 'knowledge.delete', cur.id, { scope: cur.scope, kind: cur.kind });
    return reply.status(204).send();
  });

  app.get('/api/knowledge/:id/versions', async (req) => {
    const k = getKnowledge(db, id(req));
    if (!k) throw notFound('knowledge entry');
    return listVersions(db, k.id);
  });
}

