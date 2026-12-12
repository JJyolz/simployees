import type { Department } from '@simployees/shared';
import type { Db } from '../db/db';
import { createDepartment, listDepartments } from './repo';

const KEYWORDS: [string, string[]][] = [
  ['Engineering', ['engineer', 'developer', 'architect', 'devops', 'frontend', 'backend', 'python']],
  ['Research', ['research', 'analyst', 'data']],
  ['Quality Assurance', ['qa', 'test', 'security']],
  ['Operations', ['project manager', 'coordinator', 'operations']],
  ['Business', ['marketing', 'sales', 'business', 'strategy']],
  ['Executive', ['chief of staff']],
];

/** Pick a department name for a role. Keywords match as case-insensitive substrings. */
export function suggestDepartment(role: string): string {
  const text = role.toLowerCase();
  for (const [name, words] of KEYWORDS) {
    if (words.some((w) => text.includes(w))) return name;
  }
  return 'General';
}

export function ensureDepartment(db: Db, name: string): Department {
  return listDepartments(db).find((d) => d.name.toLowerCase() === name.toLowerCase())
    ?? createDepartment(db, { name });
}
