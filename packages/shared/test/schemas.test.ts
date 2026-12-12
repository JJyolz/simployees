import { describe, expect, it } from 'vitest';
import { HireInput, NewEmployeeSchema } from '../src/schemas';

describe('F1: name and role are trimmed and cannot be blank', () => {
  it('HireInput trims, and refuses whitespace-only name or role', () => {
    expect(HireInput.parse({ name: '  Ada  ', role: ' Engineer ', provider: 'mock' })).toMatchObject({ name: 'Ada', role: 'Engineer' });
    expect(HireInput.safeParse({ name: '   ', role: 'x', provider: 'mock' }).success).toBe(false);
    expect(HireInput.safeParse({ name: 'Ada', role: '   ', provider: 'mock' }).success).toBe(false);
  });
  it('NewEmployeeSchema (hire, import, patch) does the same', () => {
    expect(NewEmployeeSchema.safeParse({ name: '  ', role: 'x', provider: 'mock' }).success).toBe(false);
    expect(NewEmployeeSchema.parse({ name: ' Ada ', role: ' r ', provider: 'mock' })).toMatchObject({ name: 'Ada', role: 'r' });
  });
});
