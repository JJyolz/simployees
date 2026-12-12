/** 2:1 isometric projection. Grid x runs to the screen's lower right, grid y to its lower left. */
export const TILE_W = 64;
export const TILE_H = 32;
const HW = TILE_W / 2;
const HH = TILE_H / 2;

export interface ScreenPoint { sx: number; sy: number }
export interface GridPoint { x: number; y: number }

/** Grid (x, y) and height z in screen pixels → screen position of that point. */
export function toScreen(x: number, y: number, z = 0): ScreenPoint {
  return { sx: (x - y) * HW, sy: (x + y) * HH - z };
}

/** Screen position → grid point on the floor (z = 0). */
export function toGrid(sx: number, sy: number): GridPoint {
  const a = sx / HW;
  const b = sy / HH;
  return { x: (a + b) / 2, y: (b - a) / 2 };
}
