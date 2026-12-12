import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { Db } from './db';

const DEFAULT_DIR = fileURLToPath(new URL('./migrations', import.meta.url));

export function migrate(db: Db, dir: string = DEFAULT_DIR): { applied: string[] } {
  db.raw.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)',
  );
  const done = new Set(
    (db.raw.prepare('SELECT version FROM schema_migrations').all() as { version: string }[]).map((r) => r.version),
  );
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const applied: string[] = [];
  for (const file of files) {
    const version = file.slice(0, -4);
    if (done.has(version)) continue;
    const sql = readFileSync(join(dir, file), 'utf8');
    db.tx(() => {
      db.raw.exec(sql);
      db.raw
        .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(version, new Date().toISOString());
    });
    applied.push(version);
  }
  return { applied };
}
