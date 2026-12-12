import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/db';
import { migrate } from '../src/db/migrate';
import { getSettings, updateSettings } from '../src/settings';

function fresh() { const db = openDb(':memory:'); migrate(db); return db; }

describe('settings', () => {
  it('returns defaults', () => {
    const s = getSettings(fresh());
    expect(s.maxConcurrentAgents).toBe(2);
    expect(s.defaultModel).toBe('qwen2.5:7b');
    expect(s.commandAllowlist).toContain('npm');
  });
  it('persists a patch', () => {
    const db = fresh();
    updateSettings(db, { maxConcurrentAgents: 4 });
    expect(getSettings(db).maxConcurrentAgents).toBe(4);
  });
  it('rejects out-of-range values', () => {
    const db = fresh();
    expect(() => updateSettings(db, { maxConcurrentAgents: 0 })).toThrow();
    expect(() => updateSettings(db, { maxConcurrentAgents: 9 })).toThrow();
  });
  it('rejects unknown keys', () => {
    expect(() => updateSettings(fresh(), { bogus: 1 } as never)).toThrow();
  });
});
