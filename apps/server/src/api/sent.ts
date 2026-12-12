/**
 * zod 4 fills `.default()` values even inside `.partial()`, so a parsed PATCH body carries keys the client
 * never sent. Keep only the keys present in the raw request body: a partial update must not reset the rest.
 */
export function pickSent<T extends object>(body: unknown, parsed: T): Partial<T> {
  const sent = body && typeof body === 'object' ? body : {};
  return Object.fromEntries(Object.entries(parsed).filter(([k]) => Object.hasOwn(sent, k))) as Partial<T>;
}
