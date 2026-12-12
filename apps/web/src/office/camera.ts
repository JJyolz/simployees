/** Camera maths for the office view. Pure: the scene applies the result to its world container. */
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2.5;
/** Fitting a large building may go below ZOOM_MIN, never below this. */
export const FIT_ZOOM_FLOOR = 0.2;

/** screen = world * zoom + (x, y) */
export interface Camera { x: number; y: number; zoom: number }
export interface Rect { x: number; y: number; w: number; h: number }
/** Parts of the view covered by overlays; fitting keeps the building clear of them. */
export interface Insets { top: number; bottom: number; left?: number; right?: number }

export const clampZoom = (z: number, min = ZOOM_MIN) => Math.min(ZOOM_MAX, Math.max(min, z));

/** Zoom by `factor`, keeping the screen point (px, py) over the same world point. `min` lowers the floor to a fit level. */
export function zoomAt(c: Camera, factor: number, px: number, py: number, min = ZOOM_MIN): void {
  const z = clampZoom(c.zoom * factor, min);
  const k = z / c.zoom;
  c.x = px - (px - c.x) * k;
  c.y = py - (py - c.y) * k;
  c.zoom = z;
}

/**
 * The camera that shows the world rect `r` whole and centred in the part of a vw × vh view left free by
 * `insets`, at most `maxZoom` and at least `minZoom` (fitting may go below the wheel's ZOOM_MIN).
 */
export function fitTo(r: Rect, vw: number, vh: number, pad: number, maxZoom = 1.4, insets: Insets = { top: 0, bottom: 0 }, minZoom = FIT_ZOOM_FLOOR): Camera {
  const left = insets.left ?? 0;
  const w = vw - left - (insets.right ?? 0);
  const h = vh - insets.top - insets.bottom;
  const zoom = clampZoom(Math.min((w - pad * 2) / r.w, (h - pad * 2) / r.h, maxZoom), minZoom);
  return { zoom, x: left + w / 2 - (r.x + r.w / 2) * zoom, y: insets.top + h / 2 - (r.y + r.h / 2) * zoom };
}

/** The camera centred on world point (wx, wy) at the given zoom. */
export function centreOn(wx: number, wy: number, zoom: number, vw: number, vh: number): Camera {
  return { zoom, x: vw / 2 - wx * zoom, y: vh / 2 - wy * zoom };
}
