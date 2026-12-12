import { newId } from '@simployees/shared';
import type { Employee } from '@simployees/shared';
import type { Db } from '../db/db';
import { redact } from '../events/redact';
import { ftsMatch } from '../messaging/repo';

export const SCOPES = ['company', 'department', 'project', 'employee'] as const;
export const KINDS = ['policy', 'instruction', 'doc', 'decision', 'finding', 'meeting_summary', 'procedure', 'lesson', 'memory'] as const;
export type KnowledgeScope = (typeof SCOPES)[number];
export type KnowledgeKind = (typeof KINDS)[number];

export interface Knowledge {
  id: string; scope: KnowledgeScope; scopeId: string | null; kind: KnowledgeKind; title: string; body: string; tags: string;
  sourceRef: string | null; createdBy: string; version: number; createdAt: string; updatedAt: string; deletedAt: string | null;
  /** Set only on demo-company rows: not real agent work. */
  simulated?: boolean;
}
export interface KnowledgeVersion { knowledgeId: string; version: number; title: string; body: string; tags: string; changedBy: string; createdAt: string }

/** The CEO sees everything; an employee sees what the scopes below allow. */
export type Viewer = Employee | 'ceo';

type Row = Record<string, any>;
const now = () => new Date().toISOString();
const toKnowledge = (r: Row): Knowledge => ({
  id: r.id, scope: r.scope, scopeId: r.scope_id, kind: r.kind, title: r.title, body: r.body, tags: r.tags, sourceRef: r.source_ref,
  createdBy: r.created_by, version: r.version, createdAt: r.created_at, updatedAt: r.updated_at, deletedAt: r.deleted_at,
  ...(r.simulated ? { simulated: true } : {}),
});

export interface NewKnowledge {
  scope: KnowledgeScope; scopeId?: string | null; kind: KnowledgeKind; title: string; body: string; tags?: string;
  sourceRef?: string | null; createdBy: string;
}

/** Whoever is not the CEO wrote this as an agent (or the system); secrets are masked before they are stored. */
export function createKnowledge(db: Db, k: NewKnowledge): Knowledge {
  const id = newId('kn');
  const agent = k.createdBy !== 'ceo';
  const clean = (s: string) => (agent ? (redact(s) as string) : s);
  const t = now();
  db.raw.prepare(
    `INSERT INTO knowledge (id, scope, scope_id, kind, title, body, tags, source_ref, created_by, version, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`,
  ).run(id, k.scope, k.scope === 'company' ? null : k.scopeId ?? null, k.kind, clean(k.title), clean(k.body), k.tags ?? '', k.sourceRef ?? null, k.createdBy, t, t);
  return getKnowledge(db, id)!;
}

export function getKnowledge(db: Db, id: string): Knowledge | undefined {
  const r = db.raw.prepare('SELECT * FROM knowledge WHERE id = ?').get(id) as Row | undefined;
  return r && toKnowledge(r);
}

/** An edit keeps the replaced text in knowledge_versions and bumps the version. */
export function updateKnowledge(db: Db, id: string, patch: { title?: string; body?: string; tags?: string }, by: string): Knowledge | undefined {
  return db.tx(() => {
    const cur = getKnowledge(db, id);
    if (!cur || cur.deletedAt) return undefined;
    const t = now();
    db.raw.prepare('INSERT INTO knowledge_versions (knowledge_id, version, title, body, tags, changed_by, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, cur.version, cur.title, cur.body, cur.tags, by, t);
    db.raw.prepare('UPDATE knowledge SET title = ?, body = ?, tags = ?, version = version + 1, updated_at = ? WHERE id = ?')
      .run(patch.title ?? cur.title, patch.body ?? cur.body, patch.tags ?? cur.tags, t, id);
    return getKnowledge(db, id);
  });
}

export function deleteKnowledge(db: Db, id: string): boolean {
  return db.raw.prepare('UPDATE knowledge SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(now(), id).changes > 0;
}

export function listVersions(db: Db, id: string): KnowledgeVersion[] {
  return (db.raw.prepare('SELECT * FROM knowledge_versions WHERE knowledge_id = ? ORDER BY version DESC').all(id) as Row[]).map((r) => ({
    knowledgeId: r.knowledge_id, version: r.version, title: r.title, body: r.body, tags: r.tags, changedBy: r.changed_by, createdAt: r.created_at,
  }));
}

export interface Query {
  q?: string; viewer: Viewer; scope?: KnowledgeScope; scopeId?: string; kind?: KnowledgeKind;
  /** Project-scoped entries are limited to this project; other scopes are unaffected. */
  projectId?: string; limit?: number;
  /** Words joined with OR (activation text) instead of AND (a person's search). */
  anyWord?: boolean;
  /** Leave out private memory (an employee whose memory is switched off). */
  excludeMemory?: boolean;
}

/** One query for REST filters, the tools and the prompt context. Visibility is part of the WHERE clause. */
export function queryKnowledge(db: Db, o: Query): Knowledge[] {
  const where = ['k.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  if (o.viewer !== 'ceo') {
    where.push(`(k.scope = 'company'
      OR (k.scope = 'department' AND k.scope_id = ?)
      OR (k.scope = 'project' AND k.scope_id IN (SELECT project_id FROM project_members WHERE employee_id = ?))
      OR (k.scope = 'employee' AND k.scope_id = ?))`);
    params.push(o.viewer.departmentId ?? '', o.viewer.id, o.viewer.id);
  }
  if (o.excludeMemory) where.push("k.scope != 'employee'");
  if (o.projectId) { where.push("(k.scope != 'project' OR k.scope_id = ?)"); params.push(o.projectId); }
  if (o.scope) { where.push('k.scope = ?'); params.push(o.scope); }
  if (o.scopeId) { where.push('k.scope_id = ?'); params.push(o.scopeId); }
  if (o.kind) { where.push('k.kind = ?'); params.push(o.kind); }
  const limit = Math.min(Math.max(o.limit ?? 50, 1), 200);
  if (o.q !== undefined) {
    const match = ftsMatch(o.q, o.anyWord ? 'OR' : 'AND');
    if (match) {
      return (db.raw.prepare(
        `SELECT k.* FROM knowledge_fts f JOIN knowledge k ON k.rowid = f.rowid
         WHERE knowledge_fts MATCH ? AND ${where.join(' AND ')} ORDER BY rank LIMIT ?`,
      ).all(match, ...params, limit) as Row[]).map(toKnowledge);
    }
    if (o.q.trim()) return [];
  }
  return (db.raw.prepare(`SELECT k.* FROM knowledge k WHERE ${where.join(' AND ')} ORDER BY k.updated_at DESC, k.rowid DESC LIMIT ?`)
    .all(...params, limit) as Row[]).map(toKnowledge);
}

/**
 * What an employee may find: company, own department, projects they are a member of, and their own memory
 * (unless their memory is switched off).
 */
export function searchKnowledge(db: Db, q: string, viewer: Viewer, opts: { projectId?: string; limit?: number; anyWord?: boolean } = {}): Knowledge[] {
  const excludeMemory = viewer !== 'ceo' && viewer.memoryEnabled === false;
  return queryKnowledge(db, { q, viewer, projectId: opts.projectId, limit: opts.limit ?? 5, anyWord: opts.anyWord, excludeMemory });
}

export const MEMORY_LIMIT = 200;
export function memoryEntries(db: Db, employeeId: string, order: 'ASC' | 'DESC' = 'ASC', limit = 500): Knowledge[] {
  return (db.raw.prepare(
    `SELECT * FROM knowledge WHERE scope = 'employee' AND scope_id = ? AND kind = 'memory' AND deleted_at IS NULL
     ORDER BY created_at ${order}, rowid ${order} LIMIT ?`,
  ).all(employeeId, limit) as Row[]).map(toKnowledge);
}
export function memoryCount(db: Db, employeeId: string): number {
  return (db.raw.prepare("SELECT COUNT(*) n FROM knowledge WHERE scope = 'employee' AND scope_id = ? AND kind = 'memory' AND deleted_at IS NULL").get(employeeId) as { n: number }).n;
}
