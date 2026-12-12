import { ACTIVITIES, type Activity } from '@simployees/shared';

/** Scene colours, read from the design tokens (src/styles/tokens.css) at mount. Never a raw colour in the scene. */
export interface Palette {
  bg: number; sunken: number; surface: number; surface2: number;
  ink: number; ink2: number; muted: number; action: number; danger: number; simulated: number;
  /** Status light per activity, plus 'unknown' for a stale connection. */
  light: Record<Activity | 'unknown', number>;
  /**
   * Department tints, picked by department order when a department has no colour of its own. A ramp of its
   * own (the accent's lightness, hue stepped, saturation lowered) so a wing never reads as a status colour.
   */
  dept: number[];
}

/** '#rrggbb' or '#rgb' (the build minifies some tokens to the short form) → 0xRRGGBB. */
export const hex = (v: string): number | null => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!;
  return parseInt(h, 16);
};

export function readPalette(el: Element = document.documentElement): Palette {
  const css = getComputedStyle(el);
  const tok = (name: string) => hex(css.getPropertyValue(name)) ?? 0x808080;
  const light = {} as Record<Activity | 'unknown', number>;
  for (const a of ACTIVITIES) light[a] = tok(`--act-${a.replaceAll('_', '-')}`);
  light.unknown = tok('--muted');
  return {
    bg: tok('--bg'), sunken: tok('--bg-sunken'), surface: tok('--surface'), surface2: tok('--surface-2'),
    ink: tok('--ink'), ink2: tok('--ink-2'), muted: tok('--muted'), action: tok('--action'), danger: tok('--danger'),
    simulated: tok('--simulated'), light,
    dept: deptRamp(tok('--action')),
  };
}

/** A department's own colour (#rrggbb) if set, else a tint from the token set. */
export function deptTint(p: Palette, color: string | null | undefined, index: number): number {
  return (color ? hex(color) : null) ?? p.dept[index % p.dept.length]!;
}

/** Linear mix of two 0xRRGGBB colours; t = 0 gives a, 1 gives b. */
export function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t) << s;
  return ch(16) | ch(8) | ch(0);
}

/** Hues for the department ramp: away from the accent's own hue first, never violet (270-330). */
const DEPT_HUES = [190, 30, 150, 215, 50, 175, 12, 235];

/** Department tints derived from the accent: same lightness, hue stepped, saturation lowered to 38 %. */
export function deptRamp(accent: number): number[] {
  const [, , l] = toHsl(accent);
  return DEPT_HUES.map((h) => fromHsl(h, 0.38, Math.min(0.68, l)));
}

function toHsl(c: number): [number, number, number] {
  const r = ((c >> 16) & 255) / 255, g = ((c >> 8) & 255) / 255, b = (c & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function fromHsl(h: number, s: number, l: number): number {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const ch = (v: number) => Math.round((v + m) * 255);
  return (ch(r) << 16) | (ch(g) << 8) | ch(b);
}
