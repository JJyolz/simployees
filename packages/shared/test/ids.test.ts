import { describe, expect, it } from 'vitest';
import { newId, isId } from '../src';

describe('ids', () => {
  it('newId makes prefixed uuids', () => {
    expect(newId('emp')).toMatch(/^emp_[0-9a-f-]{36}$/);
  });
  it('isId checks the prefix', () => {
    expect(isId('emp', newId('emp'))).toBe(true);
    expect(isId('emp', newId('tsk'))).toBe(false);
    expect(isId('emp', 'emp_nope')).toBe(false);
  });
});
