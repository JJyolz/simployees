import { describe, expect, it } from 'vitest';
import { parseMentions } from '@simployees/shared';
import { activeMention, applyMention, mentionOptions } from './autocomplete';
import type { EmployeeView } from '../../lib/types';

const emp = (id: string, name: string, title = '') =>
  ({ id, name, title, status: 'active', departmentName: null }) as unknown as EmployeeView;

describe('mention tokens for names without Latin letters', () => {
  const people = [emp('emp_sara', 'سارة', 'مديرة المنتج'), emp('emp_jose', 'José Núñez', 'Jefe Técnico')];
  it('offers a non-empty token the parser resolves back to the same person', () => {
    const opts = mentionOptions(people, []);
    const sara = opts.find((o) => o.id === 'emp_sara')!;
    const jose = opts.find((o) => o.id === 'emp_jose')!;
    expect(sara.token).toBe('سارة');
    expect(jose.token).toBe('José');
    expect(opts.find((o) => o.id === 'emp_jose:title')!.token).toBe('JefeTécnico');
    for (const o of [sara, jose]) {
      expect(parseMentions(`@${o.token} hi`, { employees: people as never, departments: [] }).employeeIds).toEqual([o.id]);
    }
  });
  it('detects a half-typed non-Latin mention at the caret', () => {
    const text = 'hi @سا';
    expect(activeMention(text, text.length)).toEqual({ start: 3, query: 'سا' });
    const opt = mentionOptions(people, []).find((o) => o.id === 'emp_sara')!;
    expect(applyMention(text, text.length, 3, opt).text).toBe('hi @سارة ');
  });
});
