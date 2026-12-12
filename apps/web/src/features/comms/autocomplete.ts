import { mentionForm, type Department } from '@simployees/shared';
import type { EmployeeView } from '../../lib/types';

export interface MentionOption { id: string; token: string; label: string; hint: string; kind: 'employee' | 'title' | 'department' }

const squash = mentionForm;
const camel = (s: string) => s.trim().split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('').replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '');
const first = (n: string) => n.trim().split(/\s+/)[0]!.toLowerCase();

/** The `@word` the caret is inside, if any: where it starts and what has been typed after the @. */
export function activeMention(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|[^\p{L}\p{M}\p{N}._%+-])@([\p{L}\p{M}\p{N}._-]*)$/u.exec(text.slice(0, caret));
  return m ? { start: caret - m[2]!.length - 1, query: m[2]! } : null;
}

/** Everything that can be mentioned: people (first name when unique, else the full name), title aliases, departments. */
export function mentionOptions(employees: EmployeeView[], departments: Department[]): MentionOption[] {
  const people = employees.filter((e) => e.status !== 'archived');
  const firstCount = new Map<string, number>();
  for (const e of people) firstCount.set(first(e.name), (firstCount.get(first(e.name)) ?? 0) + 1);
  const titleCount = new Map<string, number>();
  for (const e of people) if (e.title) titleCount.set(squash(e.title).toLowerCase(), (titleCount.get(squash(e.title).toLowerCase()) ?? 0) + 1);
  const out: MentionOption[] = [];
  for (const e of people) {
    out.push({ id: e.id, token: firstCount.get(first(e.name)) === 1 ? squash(e.name.trim().split(/\s+/)[0]!) : squash(e.name), label: e.name, hint: e.title || e.departmentName || 'Employee', kind: 'employee' });
    if (e.title && titleCount.get(squash(e.title).toLowerCase()) === 1) {
      out.push({ id: `${e.id}:title`, token: camel(e.title), label: e.title, hint: e.name, kind: 'title' });
    }
  }
  for (const d of departments) out.push({ id: d.id, token: squash(d.name), label: d.name, hint: 'Department', kind: 'department' });
  return out;
}

export function filterOptions(options: MentionOption[], query: string, limit = 8): MentionOption[] {
  const q = query.toLowerCase();
  return options.filter((o) => !q || o.token.toLowerCase().startsWith(q) || o.label.toLowerCase().includes(q)).slice(0, limit);
}

/** Replaces the half-typed `@que` with `@Token ` and says where the caret goes. */
export function applyMention(text: string, caret: number, start: number, option: MentionOption): { text: string; caret: number } {
  const insert = `@${option.token} `;
  return { text: text.slice(0, start) + insert + text.slice(caret), caret: start + insert.length };
}
