import { describe, expect, it } from 'vitest';
import type { Department, Employee } from '@simployees/shared';
import type { Insets } from './camera';
import { openingView, READABLE_ZOOM } from './framing';
import { toScreen } from './iso';
import { buildLayout } from './layout';

const t0 = Date.parse('2026-12-01T00:00:00Z');
const dep = (i: number, name: string): Department => ({
  id: `dep_${i}`, name, description: '', instructions: '', managerId: null, parentId: null, budgetUsd: null, color: null,
  archivedAt: null, createdAt: new Date(t0 + i * 1000).toISOString(),
});
const emp = (i: number, departmentId: string): Employee => ({
  id: `emp_${i}`, name: `E${i}`, title: '', role: 'r', departmentId, managerId: null, provider: 'mock', model: null, instructions: '',
  avatar: {}, permissionProfile: 'standard', permissions: {}, autonomy: 'assisted', budgetUsd: null, maxOpenTasks: 5,
  status: 'active', createdAt: new Date(t0 + i * 1000).toISOString(), updatedAt: new Date(t0).toISOString(),
} as Employee);

// The HQ canvas at 1440×900: the window minus the 232 px nav rail and the 64 px top bar; expanded-view overlays.
const VW = 1208, VH = 836;
const EXPANDED: Insets = { top: 128, bottom: 92 };
const SIX = ['General', 'Engineering', 'Research', 'Quality Assurance', 'Operations', 'Business'].map((n, i) => dep(i, n));

describe('openingView', () => {
  it('opens on the whole building for six departments at 1440×900, every wing clear of the overlays', () => {
    const l = buildLayout(SIX, Array.from({ length: 9 }, (_, i) => emp(i, `dep_${i % 6}`)));
    const { scope, cam } = openingView(l, VW, VH, EXPANDED);
    expect(scope).toBe('all');
    expect(cam.zoom).toBeGreaterThanOrEqual(READABLE_ZOOM);
    for (const w of l.wings) {
      for (const [gx, gy] of [[w.x, w.y], [w.x + w.w, w.y], [w.x + w.w, w.y + w.h], [w.x, w.y + w.h]] as const) {
        const p = toScreen(gx, gy);
        const sx = p.sx * cam.zoom + cam.x, sy = p.sy * cam.zoom + cam.y;
        expect(sx, w.label).toBeGreaterThanOrEqual(0);
        expect(sx, w.label).toBeLessThanOrEqual(VW);
        expect(sy, w.label).toBeGreaterThanOrEqual(EXPANDED.top);
        expect(sy, w.label).toBeLessThanOrEqual(VH - EXPANDED.bottom);
      }
    }
  });

  it('U6: at 1280×720 (a 1048×656 canvas) four departments still open on the whole building, nothing cropped at an edge', () => {
    const four = ['General', 'Engineering', 'Research', 'Quality Assurance'].map((n, i) => dep(i, n));
    const l = buildLayout(four, Array.from({ length: 5 }, (_, i) => emp(i, `dep_${i % 4}`)));
    const vw = 1048, vh = 656;
    const { scope, cam } = openingView(l, vw, vh, EXPANDED);
    expect(scope).toBe('all');
    for (const r of l.rooms) {
      for (const [gx, gy] of [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]] as const) {
        const p = toScreen(gx, gy);
        const sx = p.sx * cam.zoom + cam.x, sy = p.sy * cam.zoom + cam.y;
        expect(sx, r.id).toBeGreaterThanOrEqual(0);
        expect(sx, r.id).toBeLessThanOrEqual(vw);
        expect(sy, r.id).toBeGreaterThanOrEqual(EXPANDED.top);
        expect(sy, r.id).toBeLessThanOrEqual(vh - EXPANDED.bottom);
      }
    }
  });

  it('opens on the shared floor and first wings when the whole building would be too small to read', () => {
    const many = Array.from({ length: 60 }, (_, i) => dep(i, `Dept ${i}`));
    const l = buildLayout(many, Array.from({ length: 120 }, (_, i) => emp(i, `dep_${i % 60}`)));
    const { scope, cam } = openingView(l, VW, VH, EXPANDED);
    expect(scope).toBe('core');
    expect(cam.zoom).toBeGreaterThanOrEqual(READABLE_ZOOM);
  });

  it('fits more of the building on a bigger screen', () => {
    const l = buildLayout(SIX, []);
    expect(openingView(l, 2400, 1400, EXPANDED).cam.zoom).toBeGreaterThan(openingView(l, VW, VH, EXPANDED).cam.zoom);
  });
});
