import { workState } from '../../orchestrator/state';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { escalations, HireInput, newEscalations, NewEmployeeSchema, type Employee } from '@simployees/shared';
import type { AppContext } from '../../context';
import { audit } from '../../events/audit';
import { ensureDepartment, suggestDepartment } from '../../org/departments';
import { requireConfirm, takeConfirm } from '../../org/escalation';
import { getTemplate } from '../../org/templates';
import { assignedSkills, getSkill, setAssignedSkills, usable } from '../../skills/repo';
import { employeeMcp, setEmployeeMcp } from '../../skills/mcp';
import { TOOL_NAMES } from '../../tools/host';
import { allowedWorkingDir } from '../../tools/workspace/jail';
import {
  createEmployee, getDepartment, getEmployee, listDepartments, listEmployees, updateEmployee,
} from '../../org/repo';
import { ApiError, invalid, notFound } from '../errors';
import { pickSent } from '../sent';

export function employeeView(ctx: AppContext, e: Employee) {
  const dep = e.departmentId ? listDepartments(ctx.db).find((d) => d.id === e.departmentId) : undefined;
  return { ...e, departmentName: dep?.name ?? null, workState: workState(ctx, e) };
}

const Patch = NewEmployeeSchema.omit({ simulated: true }).partial().strict();

// Everything that identifies a row or links to other rows is left out of exports, and so is the working directory
// (a path on this machine). Import is strict so a file cannot smuggle one in.
const ImportSchema = NewEmployeeSchema
  .omit({ departmentId: true, managerId: true, simulated: true, status: true, workingDir: true })
  .extend({ departmentName: z.string().nullable().optional() })
  .strict();
// The confirmation sits beside the file, never inside it, so an exported file cannot confirm its own escalation.
const ImportBody = z.object({ employee: ImportSchema, confirmEscalation: z.boolean().optional() }).strict();

function copyName(name: string): string {
  const suffix = ' (copy)';
  return name.slice(0, 60 - suffix.length) + suffix;
}

export function employeeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const must = (id: string) => getEmployee(ctx.db, id) ?? (() => { throw notFound('employee'); })();

  const created = (e: Employee, action: string, detail: object = {}) => {
    ctx.bus.emit({ type: 'employee.created', employeeId: e.id, payload: { name: e.name, role: e.role } });
    audit(ctx.db, 'ceo', action, e.id, {
      name: e.name, permissionProfile: e.permissionProfile, autonomy: e.autonomy, permissions: e.permissions, ...detail,
    });
    return employeeView(ctx, e);
  };

  app.get('/api/employees', async (req) => {
    const includeArchived = (req.query as { archived?: string }).archived === '1';
    return listEmployees(ctx.db, { includeArchived }).map((e) => employeeView(ctx, e));
  });

  app.get('/api/employees/:id', async (req) => employeeView(ctx, must((req.params as { id: string }).id)));

  /** Throws a 400 for a tool name that does not exist or a working directory outside the allowed folders. */
  const checkStudioFields = (p: { toolsDisabled?: string[]; workingDir?: string | null }, employeeId?: string) => {
    const unknown = (p.toolsDisabled ?? []).filter((t) => !TOOL_NAMES.has(t));
    if (unknown.length) throw invalid(`unknown tools: ${unknown.join(', ')}`);
    if (p.workingDir) {
      const ok = allowedWorkingDir(ctx, p.workingDir, employeeId);
      if (!ok) throw invalid(`workingDir must be a folder inside ${join(ctx.dataDir, 'workspaces')} or the employee's own project worktree`);
      p.workingDir = ok;
    }
  };

  // Hiring only creates the row (and its skills): no session, no activation.
  app.post('/api/employees', async (req, reply) => {
    const { body, confirmed } = takeConfirm(req.body);
    const input = HireInput.parse(body);
    // the demo company hires only simulated people; the demo runtime never exists in the live company
    if (ctx.mode === 'demo' && input.provider !== 'demo') throw invalid('The demo company hires only on the Demo (simulated) provider.');
    if (ctx.mode !== 'demo' && input.provider === 'demo') throw invalid('The Demo (simulated) provider exists only in the demo company.');
    requireCliConnected(ctx, input.provider);
    const tpl = input.templateId ? getTemplate(input.templateId) : undefined;
    if (input.templateId && !tpl) throw invalid('templateId does not exist');
    const reasons = escalations({
      permissionProfile: input.permissionProfile ?? tpl?.permissionProfile ?? 'standard', autonomy: input.autonomy ?? tpl?.autonomy ?? 'assisted', permissions: {},
    });
    requireConfirm(reasons, confirmed);
    for (const id of input.skillIds ?? []) {
      const s = getSkill(ctx.db, id);
      if (!s) throw invalid(`skill ${id} does not exist`);
      if (!usable(s)) throw new ApiError(409, 'conflict', `"${s.name}" is untrusted imported content; review it before assigning it.`);
    }
    let departmentId = input.departmentId;
    if (departmentId) {
      if (!getDepartment(ctx.db, departmentId)) throw invalid('departmentId does not exist');
    } else {
      departmentId = ensureDepartment(ctx.db, input.departmentName ?? tpl?.department ?? suggestDepartment(input.role)).id;
    }
    // A template only fills what the hire request does not say; the request's own fields always win.
    const own = Object.fromEntries(Object.entries({
      title: input.title, instructions: input.instructions, permissionProfile: input.permissionProfile, autonomy: input.autonomy,
    }).filter(([, v]) => v !== undefined));
    const e = ctx.db.tx(() => {
      const row = createEmployee(ctx.db, {
        name: input.name, role: input.role, provider: input.provider, model: input.model ?? null, departmentId,
        ...(tpl ? { title: tpl.title, instructions: tpl.instructions, permissionProfile: tpl.permissionProfile, autonomy: tpl.autonomy } : {}),
        ...own,
        // demo hires never start turns on their own (manual) and are marked simulated
        ...(ctx.mode === 'demo' ? { autonomy: 'manual' as const, simulated: true } : {}),
      });
      if (input.skillIds?.length) setAssignedSkills(ctx.db, 'employee', row.id, input.skillIds);
      return row;
    });
    return reply.status(201).send(created(e, 'employee.hire', {
      role: e.role, provider: e.provider, templateId: tpl?.id ?? null, ...(input.skillIds?.length ? { skillIds: input.skillIds } : {}),
      ...(reasons.length ? { escalationsConfirmed: reasons } : {}),
    }));
  });

  app.patch('/api/employees/:id', async (req) => {
    const old = must((req.params as { id: string }).id);
    const { body, confirmed } = takeConfirm(req.body);
    const patch = pickSent(body, Patch.parse(body));
    checkStudioFields(patch, old.id);
    if (patch.provider && patch.provider !== old.provider) requireCliConnected(ctx, patch.provider);
    // only a change that raises access needs the confirmation; lowering or keeping it does not
    const level = (e: Pick<Employee, 'permissionProfile' | 'autonomy' | 'permissions'>) => ({ permissionProfile: e.permissionProfile, autonomy: e.autonomy, permissions: e.permissions });
    const reasons = newEscalations(level(old), level({ ...old, ...patch } as Employee));
    requireConfirm(reasons, confirmed);
    const { next, changes } = await ctx.org.patchEmployee(old.id, patch);
    if (reasons.length) audit(ctx.db, 'ceo', 'employee.escalation_confirmed', old.id, { reasons });
    // an employee who can now be activated picks up messages that waited while manual or paused
    if (changes.autonomy || changes.status) ctx.orchestrator.resumePendingWork(next.id);
    return employeeView(ctx, next);
  });

  app.delete('/api/employees/:id', async (req, reply) => {
    const e = must((req.params as { id: string }).id);
    if ((req.query as { hard?: string }).hard !== '1') {
      return employeeView(ctx, await ctx.org.archiveEmployee(e.id));
    }
    const running = ctx.db.raw
      .prepare("SELECT 1 FROM sessions WHERE employee_id = ? AND status IN ('running','waiting_approval')").get(e.id);
    if (running) throw new ApiError(409, 'conflict', 'employee has a running session');
    try {
      ctx.db.raw.prepare('DELETE FROM employees WHERE id = ?').run(e.id);
    } catch (err) {
      if (/FOREIGN KEY/i.test(String((err as Error)?.message))) {
        throw new ApiError(409, 'conflict', 'employee has history; archive instead');
      }
      throw err;
    }
    audit(ctx.db, 'ceo', 'employee.delete', e.id, { name: e.name });
    return reply.status(204).send();
  });

  // A copy is a new employee with the same access, so an above-standard original needs the confirmation too.
  app.post('/api/employees/:id/duplicate', async (req, reply) => {
    const { id, createdAt: _c, updatedAt: _u, ...rest } = must((req.params as { id: string }).id);
    const reasons = escalations({ ...rest, mcpServers: employeeMcp(ctx.db, id).map((m) => m.name) });
    requireConfirm(reasons, takeConfirm(req.body ?? {}).confirmed);
    const copy = ctx.db.tx(() => {
      const row = createEmployee(ctx.db, { ...rest, name: copyName(rest.name), status: 'active' });
      setAssignedSkills(ctx.db, 'employee', row.id, assignedSkills(ctx.db, 'employee', id).map((s) => s.id));
      setEmployeeMcp(ctx.db, row.id, employeeMcp(ctx.db, id).map((m) => m.id));
      return row;
    });
    return reply.status(201).send(created(copy, 'employee.duplicate', { from: id, ...(reasons.length ? { escalationsConfirmed: reasons } : {}) }));
  });

  app.get('/api/employees/:id/export', async (req) => {
    const e = must((req.params as { id: string }).id);
    const { id: _i, createdAt: _c, updatedAt: _u, departmentId, managerId: _m, simulated: _s, status: _st, workingDir: _w, ...rest } = e;
    return { ...rest, departmentName: employeeView(ctx, e).departmentName };
  });

  app.post('/api/employees/import', async (req, reply) => {
    const { employee, confirmEscalation } = ImportBody.parse(req.body ?? {});
    const confirmed = confirmEscalation === true;
    const { departmentName, ...data } = employee;
    checkStudioFields(data);
    const reasons = escalations({ permissionProfile: data.permissionProfile ?? 'standard', autonomy: data.autonomy ?? 'assisted', permissions: data.permissions ?? {} });
    requireConfirm(reasons, confirmed);
    const departmentId = departmentName ? ensureDepartment(ctx.db, departmentName).id : null;
    const e = createEmployee(ctx.db, { ...data, departmentId });
    return reply.status(201).send(created(e, 'employee.import', reasons.length ? { escalationsConfirmed: reasons } : {}));
  });
}

/** An employee is moved to the user's Claude Code CLI only by the CEO, and only while the connector is connected. */
function requireCliConnected(ctx: AppContext, provider: string | undefined): void {
  if (provider !== 'claude-cli') return;
  const why = ctx.claudeCode ? ctx.claudeCode.refusal() : 'The Claude Code CLI connector is not available here.';
  if (why) throw invalid(why);
}
