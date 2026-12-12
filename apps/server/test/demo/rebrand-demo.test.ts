import { afterEach, expect, it } from 'vitest';
import { getCompany, updateCompany } from '../../src/org/repo';
import { DEMO_COMPANY, LEGACY_DEMO_COMPANIES, seedDemo } from '../../src/demo/seed';
import { makeTestApp } from '../helpers/testApp';

/**
 * Rebranding Simployees → Simployees: the demo seeder used the company name as its "already seeded" marker, so a
 * demo.db seeded before the rename ("NEXUS Demo Co.") would have been seeded a second time, duplicating everything.
 * A legacy demo company is recognised and only renamed.
 */
let t: Awaited<ReturnType<typeof makeTestApp>>;
afterEach(async () => { await t?.close(); });

const count = (tb: string) => (t.ctx.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get() as { n: number }).n;

it('an old demo company is renamed, never seeded twice', async () => {
  t = await makeTestApp();
  expect(seedDemo(t.ctx)).toBe(true);
  const before = { employees: count('employees'), departments: count('departments'), tasks: count('tasks') };
  // make it look like a demo.db seeded by the old build
  updateCompany(t.ctx.db, { name: LEGACY_DEMO_COMPANIES[0]! });
  expect(seedDemo(t.ctx)).toBe(false);
  expect({ employees: count('employees'), departments: count('departments'), tasks: count('tasks') }).toEqual(before);
  expect(getCompany(t.ctx.db).name).toBe(DEMO_COMPANY);
  expect(DEMO_COMPANY).toBe('Simployees Demo Co.');
});
