import type { Db } from '../db/db';
import { redact } from './redact';

export function audit(db: Db, actor: string, action: string, target: string, detail: object = {}): void {
  db.raw
    .prepare('INSERT INTO audit_log (ts, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)')
    .run(new Date().toISOString(), redact(actor) as string, redact(action) as string, redact(target) as string, JSON.stringify(redact(detail)));
}
