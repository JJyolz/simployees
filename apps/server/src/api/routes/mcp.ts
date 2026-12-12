import type { FastifyInstance } from 'fastify';
import { mcpEscalation } from '@simployees/shared';
import { z } from 'zod';
import { companyPart, type AppContext } from '../../context';
import { audit } from '../../events/audit';
import { requireConfirm, takeConfirm } from '../../org/escalation';
import { getEmployee } from '../../org/repo';
import {
  asInput, createMcp, deleteMcp, employeeMcp, getMcp, listMcp, maskUrl, mcpTrustEscalations, NewMcpSchema, replaceMcp, setEmployeeMcp, type NewMcp,
} from '../../skills/mcp';
import { invalid, notFound } from '../errors';

/**
 * CRUD of MCP registry entries and per-employee assignment. Data only: Simployees starts or connects to nothing; Claude
 * Code does, for claude-sdk employees (Task 21). Assigning a server and trusting an entry beyond the launch rules are
 * escalations: without `confirmEscalation: true` they get a 409 with the reasons.
 */
export function mcpRoutes(app: FastifyInstance, ctx: AppContext): void {
  const db = companyPart(ctx, 'db');
  const must = (req: { params: unknown }) => getMcp(db, (req.params as { id: string }).id) ?? (() => { throw notFound('MCP server'); })();

  app.get('/api/mcp', async () => listMcp(db));

  app.post('/api/mcp', async (req, reply) => {
    const { body, confirmed } = takeConfirm(req.body ?? {});
    const input = NewMcpSchema.parse(body);
    requireConfirm(mcpTrustEscalations(input), confirmed);
    const m = createMcp(db, input);
    audit(db, 'ceo', 'mcp.create', m.id, {
      name: m.name, transport: m.transport, command: m.command, args: m.args, url: maskUrl(m.url), allowInterpreter: m.allowInterpreter, allowPrivate: m.allowPrivate,
    });
    return reply.status(201).send(m);
  });

  app.patch('/api/mcp/:id', async (req) => {
    const cur = must(req);
    const { body: raw, confirmed } = takeConfirm(req.body ?? {});
    const body = raw as Record<string, unknown>;
    if (typeof body !== 'object' || Array.isArray(body)) throw invalid('body must be an object');
    // switching transport drops the old transport's fields
    const base = body.transport && body.transport !== cur.transport
      ? { name: cur.name, notes: cur.notes, enabled: cur.enabled }
      : asInput(cur);
    const input = NewMcpSchema.parse({ ...base, ...body });
    const had = new Set(mcpTrustEscalations(asInput(cur)));
    const reasons = mcpTrustEscalations(input).filter((r) => !had.has(r));
    // a different program or address for employees who already have this server changes what they can do
    const users = (db.raw.prepare('SELECT COUNT(*) n FROM employee_mcp WHERE mcp_id = ?').get(cur.id) as { n: number }).n;
    const target = (m: NewMcp) => JSON.stringify(m.transport === 'stdio' ? [m.transport, m.command, m.args] : [m.transport, m.url]);
    if (users && target(input) !== target(asInput(cur))) {
      reasons.push(`MCP server ${input.name} will run something else for the ${users} employee${users === 1 ? '' : 's'} it is assigned to (tools outside Simployees approval control)`);
    }
    requireConfirm(reasons, confirmed);
    const next = replaceMcp(db, cur.id, input);
    audit(db, 'ceo', 'mcp.update', cur.id, { old: { ...cur, url: maskUrl(cur.url) }, new: { ...next, url: maskUrl(next.url) } });
    return next;
  });

  app.delete('/api/mcp/:id', async (req, reply) => {
    const cur = must(req);
    deleteMcp(db, cur.id);
    audit(db, 'ceo', 'mcp.delete', cur.id, { name: cur.name });
    return reply.status(204).send();
  });

  app.get('/api/employees/:id/mcp', async (req) => {
    const e = getEmployee(db, (req.params as { id: string }).id);
    if (!e) throw notFound('employee');
    return employeeMcp(db, e.id);
  });

  app.patch('/api/employees/:id/mcp', async (req) => {
    const e = getEmployee(db, (req.params as { id: string }).id);
    if (!e) throw notFound('employee');
    const { body, confirmed } = takeConfirm(req.body ?? {});
    const { mcpIds } = z.object({ mcpIds: z.array(z.string().max(100)).max(50) }).strict().parse(body);
    for (const id of mcpIds) if (!getMcp(db, id)) throw invalid(`MCP server ${id} does not exist`);
    const old = employeeMcp(db, e.id).map((m) => m.id);
    // their tools run outside the Simployees tool host, so each newly assigned server is an escalation
    requireConfirm(mcpIds.filter((id) => !old.includes(id)).map((id) => mcpEscalation(getMcp(db, id)!.name)), confirmed);
    setEmployeeMcp(db, e.id, mcpIds);
    audit(db, 'ceo', 'employee.mcp', e.id, { old, new: mcpIds });
    ctx.bus.emit({ type: 'employee.updated', employeeId: e.id, payload: { changed: ['mcp'] } });
    return employeeMcp(db, e.id);
  });
}
