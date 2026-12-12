import type { Bootstrap } from '../lib/types';

export const studioKey = (boot?: Bootstrap) => 'simployees.hq.v1.' + (boot?.mode ?? 'live') + '.' + boot?.company?.createdAt;

export const desks = { auto: 'Department default', code: 'Dual monitors', design: 'Creative desk', executive: 'Executive desk' };
export const furnishings = { sofa: 'Sofa', books: 'Bookcase', plant: 'Palm', board: 'Whiteboard', rack: 'Server rack', lamp: 'Floor lamp' };
export const lighting = { sunset: 'Sunset', daylight: 'Daylight', night: 'Night' };
export type Item = { key: keyof typeof furnishings; x: number; y: number; flip?: boolean };
export type Extension = Item[];
export const widths = { plant: 74, books: 112, lamp: 56, sofa: 134, rack: 75, board: 83 };
export const starter: Extension = [
  { key: 'books', x: 1.6, y: 1.35 }, { key: 'sofa', x: 5, y: 1.35 }, { key: 'lamp', x: 8.4, y: 1.35, flip: true },
];

// The ten-by-four furnishing area leaves a full tile of circulation at both ends.
export function fits(items: Extension, item: Item, skip = -1) {
  const half = widths[item.key] / 100;
  return item.x >= half && item.x <= 10 - half && item.y >= 0.7 && item.y <= 3.3 &&
    !items.some((p, i) => i !== skip && Math.abs(item.y - p.y) < 1.45 && Math.abs(item.x - p.x) < half + widths[p.key] / 100 + 0.1);
}

export function firstSpace(items: Extension, key: Item['key']) {
  for (const y of [0.8, 3.2, 2]) {
    for (let i = 1; i < 40; i++) {
      const item = { key, x: i / 4, y };
      if (fits(items, item)) return item;
    }
  }
}

export interface Studio {
  lighting?: keyof typeof lighting;
  members?: Record<string, { character?: number; desk?: keyof typeof desks }>;
  wings?: Record<string, Extension | undefined>;
}

export function readStudio(key: string): Studio {
  try {
    // a layout saved before the product was renamed is read from its old key
    const saved: Studio = JSON.parse(localStorage.getItem(key) ?? localStorage.getItem(key.replace(/^simployees\./, 'nexus.')) ?? '{}');
    // Upgrade the original three-position layouts without changing the user's choices.
    for (const [id, items] of Object.entries(saved.wings ?? {})) {
      if (!items) continue;
      if (!Array.isArray(items)) {
        const slots = items as Record<string, Item['key']>;
        saved.wings![id] = starter.map((item, i) => ({ ...item, y: 2, key: slots[['left', 'center', 'right'][i]!]! }))
          .filter(item => Object.hasOwn(furnishings, item.key));
      } else if (!items.every((item, i) => item && Object.hasOwn(furnishings, item.key) && fits(items, item, i))) {
        delete saved.wings![id];
      }
    }
    if (saved && typeof saved === 'object') return saved;
  } catch { /* Storage may be unavailable. */ }
  return {};
}
