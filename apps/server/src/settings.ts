import { invalid } from './api/errors';
import { isLoopbackUrl, NOT_LOCAL } from './runtime/ollama/client';
import { SettingsSchema, type Settings } from '@simployees/shared';
import type { Db } from './db/db';
import { redact } from './events/redact';

/** In-memory values that win over the stored ones for one open database (test mode). Never persisted. */
const overrides = new WeakMap<Db, Partial<Settings>>();

export function setSettingsOverride(db: Db, patch: Partial<Settings>): void {
  overrides.set(db, { ...overrides.get(db), ...patch });
}

/** Stored values already reported as unusable, per database, so each is warned about once. */
const warned = new WeakMap<Db, Set<string>>();

/**
 * Keys that widen what agents may do (run programs, run more, longer or more often, reach more people) fail closed:
 * when their stored row is damaged they take their most restrictive value, never the broader default (§22).
 */
export const FAIL_CLOSED: Partial<Settings> = {
  commandAllowlist: [],
  maxConcurrentAgents: 1,
  maxStepsPerTurn: 1,
  maxActivationsPerEmployeePerHour: 1,
  activationMaxAttempts: 1,
  maxThreadHops: 1,
  maxMessagesPerThread: 1,
  maxNewThreadsPerPairPerHour: 1,
  maxFanoutRecipients: 1,
  meetingMaxRounds: 1,
};

/** Reads each stored key on its own. A damaged known key is listed; an unknown key is ignored. Both are warned once. */
function readStored(db: Db): { stored: Record<string, unknown>; damaged: (keyof Settings)[] } {
  const rows = db.raw.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const shape = SettingsSchema.shape as Record<string, { safeParse(v: unknown): { success: boolean } }>;
  const stored: Record<string, unknown> = {};
  const damaged: (keyof Settings)[] = [];
  for (const r of rows) {
    const known = Object.hasOwn(shape, r.key);
    let value: unknown;
    let ok = known;
    if (ok) {
      try { value = JSON.parse(r.value); } catch { ok = false; }
    }
    if (ok && shape[r.key]!.safeParse(value).success) {
      stored[r.key] = value;
      continue;
    }
    warnOnce(db, r.key, r.value);
    if (!known) continue;
    damaged.push(r.key as keyof Settings);
    if (r.key in FAIL_CLOSED) stored[r.key] = FAIL_CLOSED[r.key as keyof Settings];
  }
  return { stored, damaged };
}

/**
 * One bad row never makes the app unusable: a damaged security-relevant key takes its most restrictive value
 * (FAIL_CLOSED), any other damaged key its default, an unknown key is ignored. Saving the key in Settings
 * (PATCH /api/settings) repairs it; until then `damagedSettings` lists it and the Settings page names it.
 */
export function getSettings(db: Db): Settings {
  return SettingsSchema.parse({ ...readStored(db).stored, ...overrides.get(db) });
}

/** Known settings whose stored value is damaged (not valid JSON or out of range), until they are saved again. */
export function damagedSettings(db: Db): (keyof Settings)[] {
  return readStored(db).damaged;
}

function warnOnce(db: Db, key: string, raw: string): void {
  const seen = warned.get(db) ?? new Set<string>();
  warned.set(db, seen);
  if (seen.has(`${key}=${raw}`)) return;
  seen.add(`${key}=${raw}`);
  const what = Object.hasOwn(SettingsSchema.shape, key) ? `is damaged; using ${key in FAIL_CLOSED ? 'its most restrictive value' : 'the default'} until it is saved again in Settings` : 'is not a known setting; ignored';
  console.warn(String(redact(`Warning: the stored setting "${key}" (${raw.slice(0, 80)}) ${what}.`)));
}

/** Keys currently set in memory by test mode. */
export function overriddenKeys(db: Db): (keyof Settings)[] {
  return Object.keys(overrides.get(db) ?? {}) as (keyof Settings)[];
}

/**
 * Stores the patch. A key that test mode overrides is skipped when it carries the override value (the form
 * echoing back what it was shown); a different value is a deliberate change and is stored.
 */
export function updateSettings(db: Db, patch: Partial<Settings>): Settings {
  if (patch.ollamaUrl !== undefined && !isLoopbackUrl(patch.ollamaUrl)) throw invalid(NOT_LOCAL);
  const merged = SettingsSchema.parse({ ...getSettings(db), ...patch });
  const over = overrides.get(db) ?? {};
  const echoed = (k: keyof Settings) => k in over && JSON.stringify(over[k]) === JSON.stringify(patch[k]);
  db.tx(() => {
    const up = db.raw.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    for (const key of Object.keys(patch) as (keyof Settings)[]) {
      if (!echoed(key)) up.run(key, JSON.stringify(merged[key]));
    }
  });
  return getSettings(db);
}
