import { widths, type desks, type Extension } from './studio';
import type { Prop } from './furniture';
import type { Graphics } from 'pixi.js';
import { toScreen } from './iso';
import { mix, type Palette } from './palette';

/** Every kind of room the HQ can hold. Shared rooms are fixed; the rest belong to a department wing. */
export type RoomType =
  | 'ceo_office' | 'chief_of_staff' | 'exec_meeting' | 'kpi_wall'
  | 'reception' | 'meeting_room' | 'conference_hall' | 'break_room' | 'training_room' | 'knowledge_center' | 'server_room'
  | 'wing' | 'qa_lab' | 'research_library' | 'ops_wall';

export interface Room {
  id: string;
  type: RoomType;
  label: string;
  /** Footprint in grid tiles. */
  x: number; y: number; w: number; h: number;
  /** Set for rooms inside a department wing (null: the unassigned wing). */
  departmentId?: string | null;
  /** Desks in a wing room. */
  desks?: number;
  workstations?: (keyof typeof desks)[];
  extension?: Extension;
}

export interface Spot { x: number; y: number; farSide?: boolean }
export type SpotPools = { desk: Spot[]; idle: Spot[]; meeting: Spot[]; qa: Spot[]; research: Spot[] };

/** Draws into the scene. Implemented by OfficeScene; rooms.ts never creates Pixi objects itself. */
export interface Painter {
  /** Under everything: floors, low partitions, wall panels. */
  floor: Graphics;
  chair(seat: Spot): void;
  block(x: number, y: number, w: number, h: number): void;
  window(x: number, y: number, length: number, alongX: boolean): void;
  prop(key: Prop, x: number, y: number, width: number, flip?: boolean): void;
  /** Furniture sorted by depth with the employees; depth = gx + gy of the piece's centre. */
  piece(depth: number): Graphics;
  /** A room or wing name at a grid point. */
  label(text: string, gx: number, gy: number, kind: 'room' | 'wing'): void;
  /** Text on a back-wall screen (the plane y = gy), kept under `key` for live updates. */
  wallText(key: string, text: string, gx: number, gy: number, z: number, size: number, color: number): void;
}

export interface RoomDef {
  label: string;
  spots?(r: Room): Partial<SpotPools>;
  draw(r: Room, p: Painter, pal: Palette, tint: number): void;
}

// ---- drawing kit (static scene only: allocation here is fine) ----

type G = Graphics;
const P = (x: number, y: number, z = 0) => toScreen(x, y, z);

function quad(g: G, x: number, y: number, w: number, h: number, z: number, color: number, alpha = 1) {
  const a = P(x, y, z), b = P(x + w, y, z), c = P(x + w, y + h, z), d = P(x, y + h, z);
  g.poly([a.sx, a.sy, b.sx, b.sy, c.sx, c.sy, d.sx, d.sy]).fill({ color, alpha });
}

function outline(g: G, x: number, y: number, w: number, h: number, z: number, color: number, alpha: number, width = 1) {
  const a = P(x, y, z), b = P(x + w, y, z), c = P(x + w, y + h, z), d = P(x, y + h, z);
  g.poly([a.sx, a.sy, b.sx, b.sy, c.sx, c.sy, d.sx, d.sy]).stroke({ color, alpha, width });
}

/** An iso box from height z0 to z1: lit top, mid front-left face (+y), dark front-right face (+x). */
function box(g: G, x: number, y: number, w: number, h: number, z0: number, z1: number, color: number, pal: Palette) {
  const l = [P(x, y + h, z0), P(x + w, y + h, z0), P(x + w, y + h, z1), P(x, y + h, z1)];
  g.poly(l.flatMap((q) => [q.sx, q.sy])).fill(mix(color, pal.sunken, 0.28));
  const r = [P(x + w, y, z0), P(x + w, y + h, z0), P(x + w, y + h, z1), P(x + w, y, z1)];
  g.poly(r.flatMap((q) => [q.sx, q.sy])).fill(mix(color, pal.sunken, 0.5));
  quad(g, x, y, w, h, z1, color);
  // crisp lit front edges on the top face
  line(g, x, y + h, x + w, y + h, z1, pal.ink, 0.16);
  line(g, x + w, y, x + w, y + h, z1, pal.ink, 0.1);
}

/** A flat panel standing in the plane y = const (a back wall), from x to x + w. */
function panelY(g: G, x: number, y: number, w: number, z0: number, z1: number, color: number, alpha = 1) {
  const q = [P(x, y, z0), P(x + w, y, z0), P(x + w, y, z1), P(x, y, z1)];
  g.poly(q.flatMap((v) => [v.sx, v.sy])).fill({ color, alpha });
}

/** A flat panel in the plane x = const (the other back wall), from y to y + h. */
function panelX(g: G, x: number, y: number, h: number, z0: number, z1: number, color: number, alpha = 1) {
  const q = [P(x, y, z0), P(x, y + h, z0), P(x, y + h, z1), P(x, y, z1)];
  g.poly(q.flatMap((v) => [v.sx, v.sy])).fill({ color, alpha });
}

function line(g: G, x0: number, y0: number, x1: number, y1: number, z: number, color: number, alpha: number, width = 1) {
  const a = P(x0, y0, z), b = P(x1, y1, z);
  g.moveTo(a.sx, a.sy).lineTo(b.sx, b.sy).stroke({ color, alpha, width });
}

/** Soft pool of light on the floor: layered ellipses, no filters. */
function glow(g: G, cx: number, cy: number, r: number, color: number, alpha: number) {
  const c = P(cx, cy);
  for (let i = 4; i >= 1; i--) g.ellipse(c.sx, c.sy, r * 32 * (i / 4), r * 16 * (i / 4)).fill({ color, alpha: alpha / 4 });
}

const WOOD = 0xe7aa70;

// Panoramic dusk windows on the outside walls only. Everything shares the room projection.
function windows(p: Painter, r: Pick<Room, 'x' | 'y' | 'w' | 'h'>, alongX: boolean) {
  const g = p.floor;
  const length = alongX ? r.w : r.h;
  const pane = (d: number, w: number, lo: number, hi: number, color: number, alpha = 1) =>
    alongX ? panelY(g, r.x + d, r.y, w, lo, hi, color, alpha)
      : panelX(g, r.x, r.y + d, w, lo, hi, color, alpha);
  pane(0, length, 0, 120, 0x472c39);
  p.window(r.x, r.y, length, alongX);
  pane(0, length, 116, 123, 0xffdeb2);
  pane(0, length, 10, 14, 0xf6b47b);
}

function shell(r: Room, p: Painter, pal: Palette, tint: number, floorMix: number) {
  const g = p.floor;
  const { x, y, w, h, type } = r;
  if (!x) windows(p, r, false);
  if (!y && type !== 'kpi_wall') windows(p, r, true);
  const accent = type === 'ceo_office' ? 0x226054 : type === 'wing' ? mix(tint, 0x302445, 0.32)
    : mix(0x494666, tint, floorMix * 10);
  const edge = type === 'wing' ? 0.45 : 0.65;
  quad(g, x + edge, y + edge, w - edge * 2, h - edge * 2, 0, accent);
  for (const d of [edge + 0.08, edge + 0.22])
    outline(g, x + d, y + d, w - d * 2, h - d * 2, 0, 0xffe6b3, 0.68, 2);
  for (let i = 1; i < h - 1; i += 0.5)
    line(g, x + 0.8, y + i, x + w - 0.8, y + i, 0, pal.ink, 0.065, 2);
  if (x) {
    p.block(x - 0.2, y, 0.4, h - 2);
    panelX(g, x, y, h - 2, 0, 22, 0xc78c68);
    panelX(g, x, y, h - 2, 18, 23, 0xffdbab);
  }
  if (type === 'wing' && y) {
    const studio = /design|creative|marketing/i.test(r.label);
    const product = /product|strategy|planning/i.test(r.label);
    const lab = /dev|engineer|quality|qa|ops|operation/i.test(r.label);
    const wall = product ? 0x493a5c : studio ? 0x754761 : lab ? 0x233852 : 0x45564c;
    panelY(g, x, y, w - 2, 22, 72, wall);
    for (let i = 0; i < (studio ? 7 : 4); i++) {
      const step = studio ? 1.3 : 2.35;
      const left = x + 0.5 + step * i;
      panelY(g, left, y, step - 0.17, 29, 65, studio ? [0xffbc72, 0xd586b0, 0x84d6ce][i % 3]! : mix(wall, tint, 0.32));
      if (product) {
        panelY(g, left + 0.1, y, 1.9, 59, 62, 0xffd79c);
        for (let j = 0; j < 5 - i; j++) {
          const z = 47 - Math.floor(j / 2) * 8;
          panelY(g, left + 0.16 + j % 2, y, 0.78, z, z + 6, [0xffcd76, 0xb2e4ef, 0xf9a2bf][(i + j) % 3]!);
        }
      }
      if (lab) for (let j = 0; j < 4; j++)
        panelY(g, left + 0.2, y, 0.45 + ((i + j * 3) % 5) * 0.27, 35 + j * 7, 37 + j * 7, j % 2 ? 0x8bc9eb : 0x92f9c0);
    }
    panelY(g, x, y, w - 2, 71, 74, mix(0xffefbf, tint, 0.45));
  }
  if (y) {
    p.block(x, y - 0.2, w - 2, 0.4);
    panelY(g, x, y, w - 2, 0, 22, 0xaa6954);
    panelY(g, x, y, w - 2, 18, 23, 0xffdba8);
  }
  glow(g, x + 2, y + 2, 2.3, 0xffce83, 0.3);
}

function table(p: Painter, pal: Palette, x: number, y: number, w: number, h: number, accent?: number) {
  p.block(x - 0.28, y - 0.28, w + 0.56, h + 0.56);
  const g = p.piece(x + y + (w + h) / 2);
  if (w >= 3) for (const seat of tableSeats(x, y, w, h)) p.chair(seat);
  quad(p.floor, x + 0.15, y + 0.15, w, h, 0, 0x23172f, 0.3);
  for (const a of [0.15, w - 0.38]) for (const b of [0.15, h - 0.38])
    box(g, x + a, y + b, 0.22, 0.22, 0, 24, 0x6a4134, pal);
  box(g, x, y, w, h, 23, 29, WOOD, pal);
  if (accent !== undefined) outline(g, x + 0.12, y + 0.12, w - 0.24, h - 0.24, 29, 0xffe2a0, 0.8, 2);
  quad(g, x + 0.35, y + 0.35, 0.6, 0.55, 30, 0xfff7ed);
  line(g, x + 0.4, y + 0.5, x + 0.85, y + 0.5, 30, 0x796fab, 1, 2);
  if (w > 2) box(g, x + w - 0.8, y + 0.4, 0.27, 0.27, 30, 41, 0xf3e3c5, pal);
}

function plant(p: Painter, x: number, y: number) {
  p.prop('plant', x + 0.5, y + 0.5, 68);
}

function lamp(p: Painter, x: number, y: number) {
  glow(p.floor, x, y, 2, 0xffda79, 0.55);
  p.prop('lamp', x, y, 54);
}

function shelf(p: Painter, x: number, y: number, w: number, alongX: boolean) {
  const count = Math.max(1, Math.floor(w / 2.6));
  for (let i = 0; i < count; i++) {
    const d = (i + 0.5) * w / count;
    p.prop('books', x + (alongX ? d : 0.4), y + (alongX ? 0.4 : d), 98, !alongX);
  }
}

/** Leave space between neighbours and offset opposing seats in projection. */
function tableSeats(x: number, y: number, w: number, h: number): Spot[] {
  const spots: Spot[] = [];
  for (let i = 0.5; i < w; i += 2.4) {
    spots.push({ x: x + i, y: y - 0.75, farSide: true }, { x: x + i, y: y + h + 0.75 });
  }
  return spots;
}

// ---- wing geometry, shared with layout.ts ----

export const DESK_COLS = 3;
const ROW_PITCH = 5.2;
export function deskAt(r: Room, n: number): Spot {
  const col = n % DESK_COLS;
  const row = Math.floor(n / DESK_COLS);
  const count = Math.min(DESK_COLS, (r.desks ?? 0) - row * DESK_COLS);
  return { x: r.x + r.w / 2 + (col - (count - 1) / 2) * 3.6, y: r.y + 2 + row * ROW_PITCH };
}
export const deskRows = (desks: number) => Math.max(1, Math.ceil(desks / DESK_COLS));
export const WING_W = 12;
export const wingRoomH = (desks: number) => 8.6 + (deskRows(desks) - 1) * ROW_PITCH;
export const PROP_H = 7;

/** Furnish spare space below short departments without allocating desks or changing the layout. */
export function lounge(p: Painter, pal: Palette, x: number, y: number) {
  if (x === 0) windows(p, { x, y, w: WING_W, h: 7 }, false);
  quad(p.floor, x + 2, y + 1.3, 7.7, 4.7, 0, 0xc67655);
  outline(p.floor, x + 2.2, y + 1.5, 7.3, 4.3, 0, 0xffdda4, 0.9, 3);
  p.prop('sofa', x + 4.3, y + 2.2, 138);
  p.prop('sofa', x + 8.7, y + 3, 115, true);
  table(p, pal, x + 5.1, y + 3.6, 2.1, 1.1);
  lamp(p, x + 1.8, y + 1.2);
  plant(p, x + 9.8, y + 4);
}

// ---- the registry ----

export const ROOMS: Record<RoomType, RoomDef> = {
  ceo_office: {
    label: 'CEO office · you',
    draw(r, p, pal) {
      shell(r, p, pal, pal.action, 0.025);
      quad(p.floor, r.x + 1.7, r.y + 1.35, 4.6, 3.5, 0, 0x133d3a);
      for (const d of [0, 0.14])
        outline(p.floor, r.x + 1.7 + d, r.y + 1.35 + d, 4.6 - d * 2, 3.5 - d * 2, 0, 0xeac481, 0.85, 1.6);
      p.chair({ x: r.x + 3.9, y: r.y + 2.1, farSide: true });
      p.prop('executive', r.x + 4.1, r.y + 3.5, 172);
      p.prop('books', r.x + 1.7, r.y + 0.8, 108);
      lamp(p, r.x + 6.7, r.y + 1);
      plant(p, r.x + 0.5, r.y + 4.3);
      p.prop('sofa', r.x + 6, r.y + 5.3, 104, true);
    },
  },
  chief_of_staff: {
    label: 'Chief of staff',
    draw(r, p, pal) {
      shell(r, p, pal, pal.action, 0.015);
      p.prop('code', r.x + 3.3, r.y + 3.1, 115);
      plant(p, r.x + r.w - 1.2, r.y + 0.3);
      shelf(p, r.x + 0.2, r.y + 2, 3, false);
    },
  },
  exec_meeting: {
    label: 'Executive meeting room',
    spots: (r) => ({ meeting: tableSeats(r.x + 2, r.y + 2.8, 5, 1.6) }),
    draw(r, p, pal) {
      shell(r, p, pal, pal.action, 0.02);
      panelY(p.floor, r.x + 2.5, r.y + 0.05, 4, 22, 48, mix(pal.sunken, pal.surface2, 0.3));
      table(p, pal, r.x + 2, r.y + 2.8, 5, 1.6, pal.action);
    },
  },
  kpi_wall: {
    label: 'Company dashboard',
    draw(r, p, pal) {
      shell(r, p, pal, pal.action, 0.02);
      const g = p.floor;
      // one long display on the building's back wall, three real figures on it (filled in live by the scene)
      panelY(g, r.x + 0.5, r.y + 0.02, r.w - 1, 22, 112, mix(pal.sunken, pal.surface, 0.5));
      panelY(g, r.x + 0.65, r.y + 0.03, r.w - 1.3, 26, 108, mix(pal.surface2, pal.ink, 0.04));
      line(g, r.x + 0.65, r.y + 0.03, r.x + r.w - 0.65, r.y + 0.03, 108, pal.action, 0.75, 1.5);
      const span = (r.w - 1.6) / 3;
      const keys = [['working', 'Working'], ['approvals', 'Needs you'], ['tasks', 'Open tasks']] as const;
      keys.forEach(([k, label], i) => {
        const x = r.x + 1.1 + i * span;
        p.wallText(`kpi.${k}.label`, label, x, r.y + 0.03, 104, 24, pal.ink2);
        p.wallText(`kpi.${k}`, '0', x, r.y + 0.03, 76, 42, pal.ink);
        if (i > 0) panelY(g, x - 0.3, r.y + 0.035, 0.04, 40, 98, pal.ink, 0.14);
      });
      // a low lounge facing the wall
      p.prop('sofa', r.x + 5, r.y + 4.3, 151);
      plant(p, r.x + 9, r.y + 2);
    },
  },
  reception: {
    label: 'Reception',
    draw(r, p, pal) {
      shell(r, p, pal, pal.action, 0.02);
      p.block(r.x + 2.5, r.y + 3, 4, 1);
      p.block(r.x + 5.5, r.y + 4, 1, 1.5);
      const g = p.piece(r.x + r.y + 6);
      box(g, r.x + 2.5, r.y + 3, 4, 1, 0, 16, mix(WOOD, pal.ink, 0.04), pal);
      box(g, r.x + 5.5, r.y + 3, 1, 2.5, 0, 16, mix(WOOD, pal.ink, 0.04), pal);
      line(g, r.x + 2.5, r.y + 4, r.x + 5.5, r.y + 4, 8, pal.action, 0.6, 1.5);
      line(g, r.x + 6.5, r.y + 3, r.x + 6.5, r.y + 5.5, 8, pal.action, 0.4, 1.5);
      plant(p, r.x + r.w - 1.3, r.y + r.h - 1.3);
      plant(p, r.x + r.w - 1.3, r.y + 0.3);
      p.prop('sofa', r.x + 2, r.y + 5.5, 110, true);
      lamp(p, r.x + 1, r.y + 1);
    },
  },
  meeting_room: {
    label: 'Meeting room',
    spots: (r) => ({ meeting: tableSeats(r.x + 2, r.y + 3, 3, 1.6) }),
    draw(r, p, pal) {
      shell(r, p, pal, pal.light.meeting, 0.03);
      panelY(p.floor, r.x + 1.5, r.y + 0.05, 3.5, 20, 44, mix(pal.ink2, pal.surface, 0.75));
      table(p, pal, r.x + 2, r.y + 3, 3, 1.6);
    },
  },
  conference_hall: {
    label: 'Conference hall',
    spots: (r) => ({ meeting: tableSeats(r.x + 2, r.y + 3, 7, 1.6) }),
    draw(r, p, pal) {
      shell(r, p, pal, pal.light.meeting, 0.025);
      panelY(p.floor, r.x + 2.5, r.y + 0.05, 6, 18, 58, pal.sunken);
      panelY(p.floor, r.x + 2.65, r.y + 0.06, 5.7, 21, 55, mix(pal.sunken, pal.surface, 0.5));
      table(p, pal, r.x + 2, r.y + 3, 7, 1.6);
      plant(p, r.x + r.w - 1.2, r.y + r.h - 1.2);
    },
  },
  break_room: {
    label: 'Break room',
    draw(r, p, pal) {
      shell(r, p, pal, pal.light.debugging, 0.02);
      p.block(r.x, r.y, r.w - 1, 1.2);
      const g = p.piece(r.x + r.y + 2);
      box(g, r.x + 0.3, r.y + 0.3, r.w - 2, 0.9, 0, 16, mix(WOOD, pal.ink, 0.03), pal);
      box(g, r.x + 1, r.y + 0.35, 0.6, 0.5, 16, 26, 0x303047, pal);
      p.prop('sofa', r.x + 3.2, r.y + 4.5, 140, true);
      lamp(p, r.x + 1, r.y + 2);
      table(p, pal, r.x + 5.5, r.y + 3, 1.6, 1.6);
      plant(p, r.x + r.w - 1.2, r.y + r.h - 1.2);
    },
  },
  training_room: {
    label: 'Training room',
    draw(r, p, pal) {
      shell(r, p, pal, pal.light.thinking, 0.02);
      panelY(p.floor, r.x + 2, r.y + 0.05, 4.5, 20, 48, mix(pal.ink2, pal.surface, 0.75));
      p.prop('board', r.x + 1.4, r.y + 1.4, 73);
      table(p, pal, r.x + 3, r.y + 3, 4, 1.4);
    },
  },
  knowledge_center: {
    label: 'Knowledge center',
    spots: (r) => ({ research: [...tableSeats(r.x + 3, r.y + 3, 3, 1.4)] }),
    draw(r, p, pal) {
      shell(r, p, pal, pal.light.researching, 0.03);
      shelf(p, r.x + 0.2, r.y + 0.2, r.w - 0.6, true);
      shelf(p, r.x + 0.2, r.y + 1, r.h - 1.4, false);
      table(p, pal, r.x + 3, r.y + 3, 3, 1.4);
    },
  },
  server_room: {
    label: 'Server room',
    draw(r, p, pal) {
      shell(r, p, pal, pal.light.reading, 0.02);
      for (let i = 0; i < 3; i++) p.prop('rack', r.x + 1.4 + i * 2, r.y + 2.4, 76);
    },
  },
  wing: {
    label: 'Department',
    spots(r) {
      const desk = Array.from({ length: r.desks ?? 0 }, (_, n) => {
        const d = deskAt(r, n);
        return { x: d.x, y: d.y + 1.65 };
      });
      return { desk, idle: desk.map(d => ({ x: d.x + 0.15, y: d.y + 1.35 })) };
    },
    draw(r, p, pal, tint) {
      shell(r, p, pal, tint, 0.03);
      const design = /design|product|creative|marketing/i.test(r.label);
      const tech = /engineering|dev|quality|test|qa|ops|operation/i.test(r.label);
      for (let i = 0; i < (r.desks ?? 0); i++) {
        const d = deskAt(r, i);
        const choice = r.workstations?.[i];
        const desk = choice === 'design' || choice === 'code' || choice === 'executive' ? choice : design ? 'design' : 'code';
        const mat = mix(tint, [0x66e7e2, 0xffb569, 0xfa94ca][i % 3]!, 0.55);
        quad(p.floor, d.x - 1.55, d.y - 1.1, 3.1, 3.4, 0, mat, 0.23);
        line(p.floor, d.x - 1.55, d.y + 2.3, d.x + 1.55, d.y + 2.3, 0, mat, 0.9, 3);
        p.prop(desk, d.x, d.y, 128);
      }
      if (r.extension) {
        const y = r.y + r.h - 5;
        quad(p.floor, r.x + 1, y, r.w - 2, 4, 0, 0x211c37, 0.35);
        outline(p.floor, r.x + 1, y, r.w - 2, 4, 0, 0xffdbab, 0.65, 2);
        for (const item of r.extension)
          p.prop(item.key, r.x + 1 + item.x, y + item.y, widths[item.key], item.flip);
      }
      if (!r.desks) p.prop('sofa', r.x + 5, r.y + 3.5, 166);
      p.prop(design ? 'board' : tech ? 'rack' : 'books', r.x + 1, r.y + 0.95, 74);
      lamp(p, r.x + r.w - 1, r.y + 1);
      plant(p, r.x + r.w - 1.1, r.y + wingRoomH(r.desks ?? 0) - 3.9);
      if ((r.desks ?? 0) < 3) p.prop('sofa', r.x + 1.6, r.y + 4.4, 114, true);
    },
  },
  qa_lab: {
    label: 'Verification lab',
    spots: (r) => ({ qa: [0, 1, 2].map((i) => ({ x: r.x + 2 + i * 3.5, y: r.y + 3.6 })) }),
    draw(r, p, pal, tint) {
      shell(r, p, pal, pal.light.testing, 0.035);
      for (let i = 0; i < 3; i++) {
        p.prop(i === 2 ? 'rack' : 'code', r.x + 2 + i * 3.5, r.y + 2, i === 2 ? 70 : 120);
      }
      line(p.floor, r.x + 0.5, r.y + 5.5, r.x + r.w - 0.5, r.y + 5.5, 0, tint, 0.3);
    },
  },
  research_library: {
    label: 'Research library',
    spots: (r) => ({ research: tableSeats(r.x + 4, r.y + 3, 4, 1.4) }),
    draw(r, p, pal) {
      shell(r, p, pal, pal.light.researching, 0.035);
      shelf(p, r.x + 0.2, r.y + 0.2, r.w - 0.6, true);
      shelf(p, r.x + 0.2, r.y + 1, r.h - 1.6, false);
      table(p, pal, r.x + 4, r.y + 3, 4, 1.4);
    },
  },
  ops_wall: {
    label: 'Monitoring wall',
    draw(r, p, pal, tint) {
      shell(r, p, pal, pal.light.reading, 0.03);
      // a wall of dark screens; no invented figures on them
      for (let i = 0; i < 4; i++) {
        const x = r.x + 0.8 + i * 2.6;
        panelY(p.floor, x, r.y + 0.05, 2.3, 18, 46, pal.sunken);
        panelY(p.floor, x + 0.1, r.y + 0.06, 2.1, 20, 44, mix(pal.sunken, tint, 0.1));
      }
      p.prop('code', r.x + 3, r.y + 3.2, 128);
      p.prop('code', r.x + 7, r.y + 3.2, 128);
      plant(p, r.x + 9.5, r.y + 2);
    },
  },
};

/** Spot pools a room offers, empty where it has none. */
export function roomSpots(r: Room): SpotPools {
  const s = ROOMS[r.type].spots?.(r) ?? {};
  return { desk: s.desk ?? [], idle: s.idle ?? [], meeting: s.meeting ?? [], qa: s.qa ?? [], research: s.research ?? [] };
}
