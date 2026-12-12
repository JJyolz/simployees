/** What a sprite shows that does not come from activity: who it is. Pure; the scene diffs it on every data change. */
export type HeadShape = 'circle' | 'square' | 'hexagon';
/** `bodyColor` and `shape` come from the avatar the CEO set in the Studio; absent means the default figure. */
export interface SpriteInfo { id: string; name: string; simulated: boolean; tint: number; bodyColor?: number; shape?: HeadShape }

export const infoKey = (i: SpriteInfo): string =>
  `${i.name}\u0000${i.simulated ? 1 : 0}\u0000${i.tint}\u0000${i.bodyColor ?? ''}\u0000${i.shape ?? ''}`;

const SHAPES: readonly string[] = ['circle', 'square', 'hexagon'];

/** Reads an employee's stored avatar (`{ color: '#rrggbb', shape }`); anything else is ignored. */
export function avatarLook(avatar: Record<string, unknown> | undefined): { bodyColor?: number; shape?: HeadShape } {
  const out: { bodyColor?: number; shape?: HeadShape } = {};
  const c = avatar?.color;
  if (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)) out.bodyColor = parseInt(c.slice(1), 16);
  if (typeof avatar?.shape === 'string' && SHAPES.includes(avatar.shape)) out.shape = avatar.shape as HeadShape;
  return out;
}

/** Which sprites to create, redraw (name, SIM marker or department tint changed) or remove. */
export function planSprites(current: ReadonlyMap<string, string>, next: readonly SpriteInfo[]): {
  add: SpriteInfo[]; update: SpriteInfo[]; remove: string[];
} {
  const add: SpriteInfo[] = [];
  const update: SpriteInfo[] = [];
  const keep = new Set<string>();
  for (const i of next) {
    keep.add(i.id);
    const key = current.get(i.id);
    if (key === undefined) add.push(i);
    else if (key !== infoKey(i)) update.push(i);
  }
  const remove = [...current.keys()].filter((id) => !keep.has(id));
  return { add, update, remove };
}
