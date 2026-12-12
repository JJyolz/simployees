import { DatabaseSync } from 'node:sqlite';

export interface Db {
  raw: DatabaseSync;
  /** Run fn inside a transaction (nested calls become savepoints); rolls back on throw. */
  tx<T>(fn: () => T): T;
  close(): void;
}

export function openDb(file: string): Db {
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  let depth = 0;
  return {
    raw,
    tx<T>(fn: () => T): T {
      const sp = `sp_${depth}`;
      raw.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
      depth++;
      try {
        const out = fn();
        depth--;
        raw.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
        return out;
      } catch (err) {
        depth--;
        raw.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
        throw err;
      }
    },
    close: () => raw.close(),
  };
}
