import { describe, expect, it } from 'vitest';
import { deptRamp, hex } from './palette';

const hue = (c: number) => {
  const r = ((c >> 16) & 255) / 255, g = ((c >> 8) & 255) / 255, b = (c & 255) / 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

describe('palette', () => {
  it('reads long and short hex tokens (the build minifies #222222 to #222)', () => {
    expect(hex('#222')).toBe(0x222222);
    expect(hex(' #dafa9c ')).toBe(0xdafa9c);
    expect(hex('var(--x)')).toBeNull();
  });

  it('derives eight distinct department tints from the accent, none violet', () => {
    const ramp = deptRamp(0xdafa9c);
    expect(new Set(ramp).size).toBe(8);
    for (const c of ramp) expect(hue(c) >= 270 && hue(c) <= 330).toBe(false);
  });
});
