import { describe, expect, it } from 'vitest';
import { fitTo, zoomAt, ZOOM_MAX, ZOOM_MIN } from './camera';

describe('camera', () => {
  it('fits a large world below the wheel minimum, down to the fit floor', () => {
    const c = fitTo({ x: 0, y: 0, w: 4000, h: 2000 }, 1200, 800, 0, 1);
    expect(c.zoom).toBeCloseTo(0.3);
    expect(fitTo({ x: 0, y: 0, w: 100000, h: 10 }, 1200, 800, 0, 1).zoom).toBe(0.2);
  });

  it('keeps the fitted rect inside the space the insets leave free', () => {
    const r = { x: -500, y: 100, w: 1000, h: 600 };
    const c = fitTo(r, 1200, 800, 20, 2, { top: 100, bottom: 80 });
    const top = r.y * c.zoom + c.y, bottom = (r.y + r.h) * c.zoom + c.y;
    expect(top).toBeGreaterThanOrEqual(100 + 20 - 1e-9);
    expect(bottom).toBeLessThanOrEqual(800 - 80 - 20 + 1e-9);
  });

  it('wheel zoom stays within its range unless given a lower fit floor, and keeps the pointer point', () => {
    const c = { x: 0, y: 0, zoom: 0.6 };
    zoomAt(c, 0.1, 0, 0);
    expect(c.zoom).toBe(ZOOM_MIN);
    zoomAt(c, 0.1, 0, 0, 0.3);
    expect(c.zoom).toBe(0.3);
    const d = { x: 10, y: 20, zoom: 1 };
    zoomAt(d, 100, 300, 200);
    expect(d.zoom).toBe(ZOOM_MAX);
    expect((300 - d.x) / d.zoom).toBeCloseTo(290);
  });
});
