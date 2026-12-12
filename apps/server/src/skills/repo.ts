import { newId, type Employee } from '@simployees/shared';
import type { Db } from '../db/db';

export interface Skill {
  id: string; name: string; description: string; instructions: string; version: number; enabled: boolean;
  source: 'created' | 'imported'; untrusted: boolean; reviewedAt: string | null; createdAt: string; updatedAt: string;
}
export interface SkillVersion { skillId: string; version: number; name: string; description: string; instructions: string; createdAt: string }
export type SkillText = { name: string; description?: string; instructions: string };

type Row = Record<string, any>;
const now = () => new Date().toISOString();
const toSkill = (r: Row): Skill => ({
  id: r.id, name: r.name, description: r.description, instructions: r.instructions, version: r.version, enabled: r.enabled === 1,
  source: r.source, untrusted: r.untrusted === 1, reviewedAt: r.reviewed_at, createdAt: r.created_at, updatedAt: r.updated_at,
});

/** An untrusted (imported) skill stays out of prompts and assignments until the CEO has reviewed it. */
export const usable = (s: Skill) => !s.untrusted || !!s.reviewedAt;

export function createSkill(db: Db, s: SkillText & { source: 'created' | 'imported' }): Skill {
  const id = newId('skl');
  const t = now();
  db.raw.prepare(
    'INSERT INTO skills (id, name, description, instructions, source, untrusted, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(id, s.name, s.description ?? '', s.instructions, s.source, s.source === 'imported' ? 1 : 0, t, t);
  return getSkill(db, id)!;
}

export function getSkill(db: Db, id: string): Skill | undefined {
  const r = db.raw.prepare('SELECT * FROM skills WHERE id = ?').get(id) as Row | undefined;
  return r && toSkill(r);
}

export function listSkills(db: Db): Skill[] {
  return (db.raw.prepare('SELECT * FROM skills ORDER BY lower(name)').all() as Row[]).map(toSkill);
}

/** A text edit keeps the replaced text in skill_versions and bumps the version; `enabled` alone does not. */
export function updateSkill(db: Db, id: string, patch: Partial<SkillText> & { enabled?: boolean }): Skill | undefined {
  return db.tx(() => {
    const cur = getSkill(db, id);
    if (!cur) return undefined;
    const t = now();
    const textChanged = (['name', 'description', 'instructions'] as const).some((k) => patch[k] !== undefined && patch[k] !== cur[k]);
    if (textChanged) {
      db.raw.prepare('INSERT INTO skill_versions (skill_id, version, name, description, instructions, created_at) VALUES (?,?,?,?,?,?)')
        .run(id, cur.version, cur.name, cur.description, cur.instructions, t);
    }
    db.raw.prepare('UPDATE skills SET name=?, description=?, instructions=?, enabled=?, version=?, updated_at=? WHERE id=?').run(
      patch.name ?? cur.name, patch.description ?? cur.description, patch.instructions ?? cur.instructions,
      (patch.enabled ?? cur.enabled) ? 1 : 0, cur.version + (textChanged ? 1 : 0), t, id,
    );
    return getSkill(db, id);
  });
}

export function markReviewed(db: Db, id: string): Skill | undefined {
  db.raw.prepare('UPDATE skills SET reviewed_at = COALESCE(reviewed_at, ?) WHERE id = ?').run(now(), id);
  return getSkill(db, id);
}

export function deleteSkill(db: Db, id: string): boolean {
  return db.raw.prepare('DELETE FROM skills WHERE id = ?').run(id).changes > 0;
}

export function listSkillVersions(db: Db, id: string): SkillVersion[] {
  return (db.raw.prepare('SELECT * FROM skill_versions WHERE skill_id = ? ORDER BY version DESC').all(id) as Row[]).map((r) => ({
    skillId: r.skill_id, version: r.version, name: r.name, description: r.description, instructions: r.instructions, createdAt: r.created_at,
  }));
}

// ---- assignments ----------------------------------------------------------------------------

type Owner = 'employee' | 'department';
const TABLE = { employee: ['employee_skills', 'employee_id'], department: ['department_skills', 'department_id'] } as const;

export function assignedSkills(db: Db, owner: Owner, ownerId: string): Skill[] {
  const [table, col] = TABLE[owner];
  return (db.raw.prepare(`SELECT s.* FROM ${table} a JOIN skills s ON s.id = a.skill_id WHERE a.${col} = ? ORDER BY lower(s.name)`)
    .all(ownerId) as Row[]).map(toSkill);
}

/** Replaces the owner's whole skill set. */
export function setAssignedSkills(db: Db, owner: Owner, ownerId: string, skillIds: string[]): void {
  const [table, col] = TABLE[owner];
  db.tx(() => {
    db.raw.prepare(`DELETE FROM ${table} WHERE ${col} = ?`).run(ownerId);
    const add = db.raw.prepare(`INSERT OR IGNORE INTO ${table} (${col}, skill_id) VALUES (?, ?)`);
    for (const id of skillIds) add.run(ownerId, id);
  });
}

/** Who has each skill directly: skillId → employee ids and department ids. */
export function skillAssignments(db: Db): Map<string, { employeeIds: string[]; departmentIds: string[] }> {
  const out = new Map<string, { employeeIds: string[]; departmentIds: string[] }>();
  const get = (id: string) => out.get(id) ?? (out.set(id, { employeeIds: [], departmentIds: [] }), out.get(id)!);
  for (const r of db.raw.prepare('SELECT skill_id, employee_id FROM employee_skills ORDER BY rowid').all() as Row[]) get(r.skill_id).employeeIds.push(r.employee_id);
  for (const r of db.raw.prepare('SELECT skill_id, department_id FROM department_skills ORDER BY rowid').all() as Row[]) get(r.skill_id).departmentIds.push(r.department_id);
  return out;
}

/** The skills that reach the employee's prompt: their own plus their department's, enabled and usable, each once. */
export function effectiveSkills(db: Db, e: Pick<Employee, 'id' | 'departmentId'>): Skill[] {
  const all = [...assignedSkills(db, 'employee', e.id), ...(e.departmentId ? assignedSkills(db, 'department', e.departmentId) : [])];
  const seen = new Set<string>();
  return all.filter((s) => s.enabled && usable(s) && !seen.has(s.id) && seen.add(s.id));
}
