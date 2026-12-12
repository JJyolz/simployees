import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { zodFromJsonSchema, zodShapeFromJsonSchema } from '../../src/runtime/claude-sdk/zodFromJsonSchema';
import { ALL_TOOLS } from '../../src/tools/host';
import { toolSpec } from '../../src/tools/registry';

const back = (params: Record<string, unknown>) => {
  const { $schema: _s, ...json } = z.toJSONSchema(z.object(zodShapeFromJsonSchema(params)), { io: 'input' }) as Record<string, unknown>;
  return json;
};

describe('zodFromJsonSchema', () => {
  it('round-trips the schema of every Simployees tool', () => {
    for (const t of ALL_TOOLS) {
      const { parameters } = toolSpec(t);
      expect(back(parameters), t.name).toEqual(parameters);
    }
  });

  it('enforces the constraints it understands', () => {
    const s = z.object(zodShapeFromJsonSchema({
      type: 'object', required: ['to', 'n'],
      properties: {
        to: { type: 'string', minLength: 1, maxLength: 3 }, n: { type: 'integer', minimum: 1, maximum: 5 },
        tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] }, maxItems: 2 }, mode: { type: 'string', default: 'chat' },
        flag: { type: 'boolean' }, any: { type: ['string', 'null'] }, odd: { oneOf: [{ type: 'string' }] }, code: { type: 'string', pattern: '^x' },
      },
    }));
    expect(s.parse({ to: 'ab', n: 2 })).toEqual({ to: 'ab', n: 2, mode: 'chat' });
    expect(s.safeParse({ to: '', n: 2 }).success).toBe(false);
    expect(s.safeParse({ to: 'a', n: 2.5 }).success).toBe(false);
    expect(s.safeParse({ to: 'a', n: 9 }).success).toBe(false);
    expect(s.safeParse({ to: 'a', n: 1, tags: ['c'] }).success).toBe(false);
    expect(s.safeParse({ to: 'a', n: 1, any: null, odd: { whatever: 1 }, flag: true }).success).toBe(true);
    expect(s.safeParse({ to: 'a', n: 1, code: 'y' }).success).toBe(false);
    expect(s.safeParse({ n: 1 }).success).toBe(false);
  });

  it('keeps descriptions and non-string enums', () => {
    expect(zodFromJsonSchema({ type: 'string', description: 'who' }).description).toBe('who');
    expect(zodFromJsonSchema({ enum: [1, 2] }).safeParse(3).success).toBe(false);
  });
});
