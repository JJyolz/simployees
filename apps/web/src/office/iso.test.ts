import { describe, expect, it } from 'vitest';
import { TILE_H, TILE_W, toGrid, toScreen } from './iso';

describe('isometric projection (2:1, tile 64×32)', () => {
  it('uses a 64×32 tile', () => {
    expect([TILE_W, TILE_H]).toEqual([64, 32]);
  });

  it('maps the grid axes to the screen diagonals', () => {
    expect(toScreen(0, 0)).toEqual({ sx: 0, sy: 0 });
    expect(toScreen(1, 0)).toEqual({ sx: 32, sy: 16 });
    expect(toScreen(0, 1)).toEqual({ sx: -32, sy: 16 });
    expect(toScreen(1, 1)).toEqual({ sx: 0, sy: 32 });
  });

  it('lifts by z', () => {
    expect(toScreen(2, 3, 10)).toEqual({ sx: -32, sy: 70 });
  });

  it('round-trips grid → screen → grid', () => {
    for (const [x, y] of [[0, 0], [3, 7], [12.5, 4.25], [-2, 9], [40, 0.5]] as const) {
      const { sx, sy } = toScreen(x, y);
      const g = toGrid(sx, sy);
      expect(g.x).toBeCloseTo(x, 9);
      expect(g.y).toBeCloseTo(y, 9);
    }
  });
});
