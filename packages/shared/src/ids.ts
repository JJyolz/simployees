export const ID_PREFIXES = [
  'emp', 'dep', 'ses', 'act', 'msg', 'thr', 'chn', 'tsk', 'prj',
  'mtg', 'apr', 'evt', 'kn', 'skl', 'mcp', 'wf', 'wfr', 'ws', 'trn',
] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];

export function newId(prefix: IdPrefix): string {
  return `${prefix}_${globalThis.crypto.randomUUID()}`;
}

export function isId(prefix: IdPrefix, value: unknown): boolean {
  return (
    typeof value === 'string' &&
    new RegExp(`^${prefix}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`).test(value)
  );
}
