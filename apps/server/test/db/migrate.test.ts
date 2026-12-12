import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../../src/db/db';
import { migrate } from '../../src/db/migrate';

describe('migrate', () => {
  it('applies every migration once, then nothing', () => {
    const db = openDb(':memory:');
    expect(migrate(db).applied).toEqual(['001_core', '002_activation_priority', '003_messaging', '004_tasks', '005_org', '006_meetings', '007_knowledge', '008_skills', '009_git', '010_git_merge_outcome', '011_workflows', '012_claude', '013_simulated', '014_test_provenance', '015_budget_zero_is_none', '016_tool_ops', '017_recovery_scope', '018_test_run_dirty', '019_objective_proposals', '020_overnight']);
    expect(migrate(db).applied).toEqual([]);
  });

  it('seeds company row and sets pragmas', () => {
    const db = openDb(':memory:');
    migrate(db);
    expect(db.raw.prepare('SELECT id FROM company').all()).toEqual([{ id: 1 }]);
    expect(db.raw.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
  });

  it('rolls back a broken migration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '001_bad.sql'), 'CREATE TABLE t1 (a); CREATE TABLE t1 (a);');
    const db = openDb(':memory:');
    expect(() => migrate(db, dir)).toThrow();
    const row = db.raw.prepare("SELECT name FROM sqlite_master WHERE name='t1'").get();
    expect(row).toBeUndefined();
    expect(db.raw.prepare('SELECT count(*) AS n FROM schema_migrations').get()).toEqual({ n: 0 });
  });

  it('015: a stored employee budget of 0 becomes "no cap"; real budgets stay', () => {
    const real = fileURLToPath(new URL('../../src/db/migrations', import.meta.url));
    const old = mkdtempSync(join(tmpdir(), 'mig-old-'));
    for (const f of readdirSync(real)) if (f < '015') copyFileSync(join(real, f), join(old, f));
    const db = openDb(':memory:');
    migrate(db, old);
    const ins = db.raw.prepare("INSERT INTO employees (id, name, role, provider, budget_usd, created_at, updated_at) VALUES (?, ?, 'r', 'mock', ?, 'x', 'x')");
    ins.run('emp_zero', 'Zero', 0); ins.run('emp_cap', 'Cap', 1.5); ins.run('emp_none', 'None', null);
    expect(migrate(db).applied).toEqual(['015_budget_zero_is_none', '016_tool_ops', '017_recovery_scope', '018_test_run_dirty', '019_objective_proposals', '020_overnight']);
    const budgets = db.raw.prepare('SELECT id, budget_usd FROM employees ORDER BY id').all();
    expect(budgets).toEqual([{ id: 'emp_cap', budget_usd: 1.5 }, { id: 'emp_none', budget_usd: null }, { id: 'emp_zero', budget_usd: null }]);
  });

  it('tx rolls back on throw', () => {
    const db = openDb(':memory:');
    db.raw.exec('CREATE TABLE x (a)');
    expect(() => db.tx(() => { db.raw.exec('INSERT INTO x VALUES (1)'); throw new Error('boom'); })).toThrow('boom');
    expect(db.raw.prepare('SELECT count(*) AS n FROM x').get()).toEqual({ n: 0 });
  });
});
