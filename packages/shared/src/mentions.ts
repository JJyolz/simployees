import type { Department, Employee } from './schemas';

export interface Mentions {
  employeeIds: string[];
  departmentIds: string[];
  /** Tokens (without the @) that matched nobody, or more than one person. */
  unresolved: string[];
  /** For an ambiguous token: the full names it could mean. */
  candidates: Record<string, string[]>;
  /** The same people as `candidates`, in the same order: their ids, so two people with one name can be told apart. */
  candidateIds: Record<string, string[]>;
}

/**
 * A name as it is typed in an @mention: only characters a mention can hold, spaces and apostrophes dropped (O'Neil -> ONeil).
 * Letters and digits of any script are kept, so "سارة" and "José" stay mentionable.
 */
export const mentionForm = (s: string) => s.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '');
const squash = (s: string) => mentionForm(s).toLowerCase();
const firstName = (n: string) => n.trim().split(/\s+/)[0]!.toLowerCase();

/**
 * The shared name rule: a case-insensitive full name first, then a first name. `squashed` also ignores spaces in
 * the full name (an @mention cannot contain one). Callers decide what zero or several matches mean.
 */
export function matchEmployeesByName(pool: Employee[], key: string, squashed = false): Employee[] {
  const k = squashed ? squash(key) : key.trim().toLowerCase();
  const full = pool.filter((e) => (squashed ? squash(e.name) : e.name.trim().toLowerCase()) === k);
  return full.length ? full : pool.filter((e) => (squashed ? squash(firstName(e.name)) : firstName(e.name)) === k);
}

// `@` that does not follow a word character (so a@b.com is not a mention), then a name token.
const TOKEN = /(?<![\p{L}\p{M}\p{N}._%+-])@([\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*)/gu;

/**
 * Finds `@Name`, `@FirstName`, `@Department` and `@TitleInCamelCase` in a message. Pure. An ambiguous token is
 * never resolved silently: it is reported in `unresolved` with its candidates.
 */
export function parseMentions(text: string, ctx: { employees: Employee[]; departments: Department[] }): Mentions {
  const pool = ctx.employees.filter((e) => e.status !== 'archived');
  const employeeIds = new Set<string>();
  const departmentIds = new Set<string>();
  const unresolved: string[] = [];
  const candidates: Record<string, string[]> = {};
  const candidateIds: Record<string, string[]> = {};
  const seen = new Set<string>();

  for (const m of text.matchAll(TOKEN)) {
    const token = m[1]!.replace(/[._-]+$/, '');
    const key = token.toLowerCase();
    if (!token || seen.has(key)) continue;
    seen.add(key);

    const byName = matchEmployeesByName(pool, token, true);
    const byDept = ctx.departments.filter((d) => squash(d.name) === key);
    const byTitle = pool.filter((e) => e.title && squash(e.title) === key);
    const hits: { employees: Employee[]; departments: Department[] } =
      byName.length ? { employees: byName, departments: [] }
        : byDept.length ? { employees: [], departments: byDept }
          : { employees: byTitle, departments: [] };

    if (hits.employees.length + hits.departments.length === 1) {
      for (const e of hits.employees) employeeIds.add(e.id);
      for (const d of hits.departments) departmentIds.add(d.id);
    } else {
      unresolved.push(token);
      if (hits.employees.length > 1) {
        candidates[token] = hits.employees.map((e) => e.name);
        candidateIds[token] = hits.employees.map((e) => e.id);
      }
    }
  }
  return { employeeIds: [...employeeIds], departmentIds: [...departmentIds], unresolved, candidates, candidateIds };
}
