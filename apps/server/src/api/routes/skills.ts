import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { companyPart, type AppContext } from '../../context';
import { audit } from '../../events/audit';
import { getDepartment, getEmployee } from '../../org/repo';
import { parseSkillMd, SKILL_MAX_BYTES, SkillParseError } from '../../skills/import';
import {
  assignedSkills, createSkill, deleteSkill, effectiveSkills, getSkill, listSkills, listSkillVersions, markReviewed,
  setAssignedSkills, skillAssignments, updateSkill, usable, type Skill,
} from '../../skills/repo';
import { ApiError, invalid, notFound } from '../errors';

const Text = {
  name: z.string().trim().min(1).max(80).regex(/^[^\r\n]*$/, 'a skill name is one line'),
  description: z.string().trim().max(500),
  instructions: z.string().trim().min(1).max(SKILL_MAX_BYTES),
};
const NewSkill = z.object({ ...Text, description: Text.description.optional() }).strict();
const Patch = z.object({ ...Text, enabled: z.boolean() }).partial().strict();
const Import = z.object({ text: z.string(), fileName: z.string().max(260).optional() }).strict();
const SkillIds = z.object({ skillIds: z.array(z.string().max(100)).max(100) }).strict();

const isUnique = (e: unknown) => /UNIQUE/i.test(String((e as Error)?.message));
const dupName = () => new ApiError(409, 'conflict', 'a skill with that name exists');

/**
 * The skill library. Everything here is text: imported SKILL.md files are parsed as text and stored, never run,
 * fetched or installed, and they stay out of prompts and assignments until the CEO marks them reviewed.
 */
export function skillRoutes(app: FastifyInstance, ctx: AppContext): void {
  const db = companyPart(ctx, 'db');
  const must = (req: { params: unknown }) => getSkill(db, (req.params as { id: string }).id) ?? (() => { throw notFound('skill'); })();
  const tryWrite = <T>(f: () => T): T => { try { return f(); } catch (e) { throw isUnique(e) ? dupName() : e; } };

  /** Unknown ids are a 400; an unreviewed imported skill is a 409. */
  const checkAssignable = (ids: string[]): Skill[] => ids.map((id) => {
    const s = getSkill(db, id);
    if (!s) throw invalid(`skill ${id} does not exist`);
    if (!usable(s)) throw new ApiError(409, 'conflict', `"${s.name}" is untrusted imported content. Review it and mark it reviewed before assigning it.`);
    return s;
  });

  app.get('/api/skills', async () => {
    const who = skillAssignments(db);
    return listSkills(db).map((s) => ({ ...s, ...(who.get(s.id) ?? { employeeIds: [], departmentIds: [] }) }));
  });

  app.get('/api/skills/:id', async (req) => must(req));

  app.post('/api/skills', async (req, reply) => {
    const b = NewSkill.parse(req.body ?? {});
    const s = tryWrite(() => createSkill(db, { ...b, source: 'created' }));
    audit(db, 'ceo', 'skill.create', s.id, { name: s.name });
    return reply.status(201).send(s);
  });

  // Text only. No child process, no network: the parser reads the string and the row stores it.
  app.post('/api/skills/import', async (req, reply) => {
    const b = Import.parse(req.body ?? {});
    if (Buffer.byteLength(b.text, 'utf8') > SKILL_MAX_BYTES) throw invalid('That SKILL.md is over 100 KB. Import a smaller file.');
    let parsed;
    try { parsed = parseSkillMd(b.text, b.fileName); } catch (e) { if (e instanceof SkillParseError) throw invalid(e.message); throw e; }
    const s = tryWrite(() => createSkill(db, { ...parsed, source: 'imported' }));
    audit(db, 'ceo', 'skill.import', s.id, { name: s.name, bytes: Buffer.byteLength(b.text, 'utf8'), fileName: b.fileName ?? null });
    return reply.status(201).send(s);
  });

  app.patch('/api/skills/:id', async (req) => {
    const cur = must(req);
    const p = Patch.parse(req.body ?? {});
    if (!Object.keys(p).length) throw invalid('nothing to change');
    const s = tryWrite(() => updateSkill(db, cur.id, p)!);
    audit(db, 'ceo', 'skill.update', s.id, { version: s.version, ...(p.enabled !== undefined ? { enabled: p.enabled } : {}) });
    return s;
  });

  app.post('/api/skills/:id/review', async (req) => {
    const cur = must(req);
    const s = markReviewed(db, cur.id)!;
    if (!cur.reviewedAt) audit(db, 'ceo', 'skill.review', s.id, { name: s.name, version: s.version });
    return s;
  });

  app.delete('/api/skills/:id', async (req, reply) => {
    const cur = must(req);
    deleteSkill(db, cur.id);
    audit(db, 'ceo', 'skill.delete', cur.id, { name: cur.name });
    return reply.status(204).send();
  });

  app.get('/api/skills/:id/versions', async (req) => listSkillVersions(db, must(req).id));

  /** Replaces who has the skill directly (employees and departments). */
  app.patch('/api/skills/:id/assignments', async (req) => {
    const s = must(req);
    const b = z.object({ employeeIds: z.array(z.string().max(100)).max(500), departmentIds: z.array(z.string().max(100)).max(200) }).strict().parse(req.body ?? {});
    checkAssignable([s.id]);
    for (const id of b.employeeIds) if (!getEmployee(db, id)) throw invalid(`employee ${id} does not exist`);
    for (const id of b.departmentIds) if (!getDepartment(db, id)) throw invalid(`department ${id} does not exist`);
    db.tx(() => {
      db.raw.prepare('DELETE FROM employee_skills WHERE skill_id = ?').run(s.id);
      db.raw.prepare('DELETE FROM department_skills WHERE skill_id = ?').run(s.id);
      const e = db.raw.prepare('INSERT OR IGNORE INTO employee_skills (employee_id, skill_id) VALUES (?, ?)');
      const d = db.raw.prepare('INSERT OR IGNORE INTO department_skills (department_id, skill_id) VALUES (?, ?)');
      for (const id of b.employeeIds) e.run(id, s.id);
      for (const id of b.departmentIds) d.run(id, s.id);
    });
    audit(db, 'ceo', 'skill.assign', s.id, b);
    return { ...s, ...b };
  });

  app.get('/api/employees/:id/skills', async (req) => {
    const e = getEmployee(db, (req.params as { id: string }).id);
    if (!e) throw notFound('employee');
    return {
      own: assignedSkills(db, 'employee', e.id),
      department: e.departmentId ? assignedSkills(db, 'department', e.departmentId) : [],
      effective: effectiveSkills(db, e),
    };
  });

  app.patch('/api/employees/:id/skills', async (req) => {
    const e = getEmployee(db, (req.params as { id: string }).id);
    if (!e) throw notFound('employee');
    const { skillIds } = SkillIds.parse(req.body ?? {});
    const old = assignedSkills(db, 'employee', e.id).map((s) => s.id);
    checkAssignable(skillIds);
    setAssignedSkills(db, 'employee', e.id, skillIds);
    audit(db, 'ceo', 'employee.skills', e.id, { old, new: skillIds });
    ctx.bus.emit({ type: 'employee.updated', employeeId: e.id, payload: { changed: ['skills'] } });
    return assignedSkills(db, 'employee', e.id);
  });

  app.patch('/api/departments/:id/skills', async (req) => {
    const d = getDepartment(db, (req.params as { id: string }).id);
    if (!d) throw notFound('department');
    const { skillIds } = SkillIds.parse(req.body ?? {});
    const old = assignedSkills(db, 'department', d.id).map((s) => s.id);
    checkAssignable(skillIds);
    setAssignedSkills(db, 'department', d.id, skillIds);
    audit(db, 'ceo', 'department.skills', d.id, { old, new: skillIds });
    return assignedSkills(db, 'department', d.id);
  });
}
