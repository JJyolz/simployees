import { fitTo, type Camera, type Insets, type Rect } from './camera';
import { toScreen } from './iso';
import type { FloorLayout } from './layout';

/** World pixels above a room's floor that framing keeps in view (the tallest thing is the dashboard wall). */
export const HEADROOM = 130;
/**
 * The lowest zoom the opening view may use to show the whole building. Labels, status lights and badges
 * are counter-scaled, so they keep their screen size here; figures are about 24 px tall.
 */
export const READABLE_ZOOM = 0.2;
const PAD = 16;

/** Screen-space (world px) bounding box of a grid rect, with headroom for walls and figures. */
export function worldRect(x: number, y: number, w: number, h: number): Rect {
  const top = toScreen(x, y), right = toScreen(x + w, y), bottom = toScreen(x + w, y + h), left = toScreen(x, y + h);
  return { x: left.sx, y: top.sy - HEADROOM, w: right.sx - left.sx, h: bottom.sy - top.sy + HEADROOM };
}

/**
 * The part of the building a view frames. 'all': every room (the next-wing slot is left out).
 * 'core': the shared floor plus every wing row that starts within it, i.e. the first row of wings.
 */
export function buildingRect(l: FloorLayout, scope: 'core' | 'all'): Rect {
  let h = l.bounds.h;
  if (scope === 'core') {
    const first = l.wings.slice(0, 3);
    let coreH = Math.max(24, ...first.map((w) => w.y + w.h));
    for (const w of l.wings) if (w.y < coreH) coreH = Math.max(coreH, w.y + w.h);
    h = coreH;
  }
  return worldRect(-1, -1, l.bounds.w + 2, h + 2);
}

export function fitScope(l: FloorLayout, scope: 'core' | 'all', vw: number, vh: number, insets: Insets): Camera {
  return fitTo(buildingRect(l, scope), vw, vh, PAD, 1, insets, scope === 'all' ? 0.05 : READABLE_ZOOM);
}

/** The opening view: the whole building for up to two rows or whenever readable, else the shared floor and first wings. */
export function openingView(l: FloorLayout, vw: number, vh: number, insets: Insets): { scope: 'core' | 'all'; cam: Camera } {
  // the zoom the whole building needs, before the fit floor lifts it: below READABLE_ZOOM it would not fit, so open on the core
  const needed = fitTo(buildingRect(l, 'all'), vw, vh, PAD, 1, insets, 0).zoom;
  if (needed >= READABLE_ZOOM || l.wings.length <= 6) return { scope: 'all', cam: fitScope(l, 'all', vw, vh, insets) };
  return { scope: 'core', cam: fitScope(l, 'core', vw, vh, insets) };
}
