import { z } from 'zod';
import type { JSONSchema } from '../types';

/**
 * Converts the JSON Schema subset Simployees tool specs use (made by `z.toJSONSchema` in tools/registry.ts) back into zod,
 * because the Agent SDK's `tool()` takes a zod object shape. Covered: object (properties, required), string
 * (minLength, maxLength, pattern, enum), number and integer (minimum, maximum), boolean, array (items, minItems,
 * maxItems), enum, const, default, description, and a list of types. Anything else becomes `z.unknown()`: the
 * schema here only tells the model what to send; the Simployees tool host validates every call against the real schema.
 */
export function zodShapeFromJsonSchema(schema: JSONSchema): Record<string, z.ZodType> {
  const props = (schema.properties ?? {}) as Record<string, JSONSchema>;
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  return Object.fromEntries(Object.entries(props).map(([k, s]) => {
    const t = zodFromJsonSchema(s);
    return [k, required.has(k) || s.default !== undefined ? t : t.optional()];
  }));
}

export function zodFromJsonSchema(s: JSONSchema): z.ZodType {
  let t = base(s);
  if (typeof s.description === 'string') t = t.describe(s.description);
  if (s.default !== undefined) t = t.default(s.default as never);
  return t;
}

function base(s: JSONSchema): z.ZodType {
  if (Array.isArray(s.enum) && s.enum.length) {
    const vals = s.enum as unknown[];
    return vals.every((v) => typeof v === 'string') ? z.enum(vals as [string, ...string[]]) : z.union(vals.map((v) => z.literal(v as never)) as never);
  }
  if (s.const !== undefined) return z.literal(s.const as never);
  if (Array.isArray(s.type)) {
    const parts = (s.type as string[]).map((type) => base({ ...s, type }));
    return parts.length === 1 ? parts[0]! : z.union(parts as [z.ZodType, z.ZodType, ...z.ZodType[]]);
  }
  switch (s.type) {
    case 'object': return z.object(zodShapeFromJsonSchema(s));
    case 'string': {
      let t = z.string();
      if (typeof s.minLength === 'number') t = t.min(s.minLength);
      if (typeof s.maxLength === 'number') t = t.max(s.maxLength);
      if (typeof s.pattern === 'string') t = t.regex(new RegExp(s.pattern));
      return t;
    }
    case 'integer':
    case 'number': {
      let t = s.type === 'integer' ? z.number().int() : z.number();
      if (typeof s.minimum === 'number') t = t.min(s.minimum);
      if (typeof s.maximum === 'number') t = t.max(s.maximum);
      return t;
    }
    case 'boolean': return z.boolean();
    case 'null': return z.null();
    case 'array': {
      let t = z.array(s.items && typeof s.items === 'object' && !Array.isArray(s.items) ? zodFromJsonSchema(s.items as JSONSchema) : z.unknown());
      if (typeof s.minItems === 'number') t = t.min(s.minItems);
      if (typeof s.maxItems === 'number') t = t.max(s.maxItems);
      return t;
    }
    default: return z.unknown();
  }
}
