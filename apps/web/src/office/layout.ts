import type { Department, Employee } from '@simployees/shared';
import type { Studio } from './studio';
import type { SpotKind } from './behavior';
import { PROP_H, roomSpots, WING_W, wingRoomH, type Room, type RoomType, type Spot } from './rooms';

/** The fixed shared zone, in grid tiles. Departments' wings are appended below it. */
const SHARED: { type: RoomType; label?: string; x: number; y: number; w: number; h: number; n?: number }[] = [
  { type: 'kpi_wall', x: 0, y: 0, w: 12, h: 7 },
  { type: 'ceo_office', x: 13, y: 0, w: 8, h: 7 },
  { type: 'chief_of_staff', x: 22, y: 0, w: 6, h: 7 },
  { type: 'exec_meeting', x: 29, y: 0, w: 9, h: 7 },
  { type: 'reception', x: 0, y: 8, w: 10, h: 8 },
  { type: 'meeting_room', label: 'Meeting room 1', x: 11, y: 8, w: 7, h: 8, n: 1 },
  { type: 'meeting_room', label: 'Meeting room 2', x: 19, y: 8, w: 7, h: 8, n: 2 },
  { type: 'conference_hall', x: 27, y: 8, w: 11, h: 8 },
  { type: 'break_room', x: 0, y: 17, w: 10, h: 7 },
  { type: 'training_room', x: 11, y: 17, w: 9, h: 7 },
  { type: 'knowledge_center', x: 21, y: 17, w: 9, h: 7 },
  { type: 'server_room', x: 31, y: 17, w: 7, h: 7 },
];
export const SHARED_ROOM_TYPES: readonly RoomType[] = [...new Set(SHARED.map((r) => r.type))];
const SHARED_H = 24;
const WINGS_START = SHARED_H + 2;
const WING_PITCH = WING_W + 1;
const WINGS_PER_ROW = 3;
const ROW_GAP = 2;

export interface Wing {
  id: string;
  departmentId: string | null;
  label: string;
  /** Department order, picks the tint when the department has no colour. */
  index: number;
  color: string | null;
  x: number; y: number; w: number; h: number;
}

export interface Seat { wingId: string; desk: Spot; idle: Spot; /** Order in the whole company, for shared pools. */ index: number }

export interface FloorLayout {
  rooms: Room[];
  wings: Wing[];
  seats: Record<string, Seat>;
  /** Shared seats for meetings, in fill order. */
  meeting: Spot[];
  /** Per wing: research then QA spots, own wing first. */
  research: Record<string, Spot[]>;
  qa: Record<string, Spot[]>;
  bounds: { x: number; y: number; w: number; h: number };
  /** Where the next department's wing will go (not drawn; spare floor gets a lounge instead). */
  next: { x: number; y: number; w: number; h: number };
}

/** The department-specific room a wing gets, from its name. */
export function propFor(name: string): RoomType | null {
  if (/\b(qa|quality|test(ing)?|verification|security)\b/i.test(name)) return 'qa_lab';
  if (/research|data|analy|science|insight/i.test(name)) return 'research_library';
  if (/operation|\bops\b|devops|infra|platform|monitor|reliab/i.test(name)) return 'ops_wall';
  return null;
}

const byAge = <T extends { createdAt: string; id: string }>(a: T, b: T) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * The floor plan: the shared zone plus one wing per live department, oldest first, three to a row.
 * A wing's place depends only on the wings before it, so adding a department never moves a room.
 */
export function buildLayout(departments: Department[], employees: Employee[], studio: Studio = {}): FloorLayout {
  const rooms: Room[] = SHARED.map((s) => ({ id: s.n ? `${s.type}:${s.n}` : s.type, type: s.type, label: s.label ?? '', x: s.x, y: s.y, w: s.w, h: s.h }));
  const deps = departments.filter((d) => !d.archivedAt).sort(byAge);
  const live = new Set(deps.map((d) => d.id));
  const staff = employees.filter((e) => e.status !== 'archived').sort(byAge);
  const members = new Map<string | null, Employee[]>();
  for (const e of staff) {
    const k = e.departmentId && live.has(e.departmentId) ? e.departmentId : null;
    members.set(k, [...(members.get(k) ?? []), e]);
  }
  const groups: { dep: Department | null; people: Employee[] }[] = deps.map((d) => ({ dep: d, people: members.get(d.id) ?? [] }));
  if (members.get(null)?.length) groups.push({ dep: null, people: members.get(null)! });

  const wings: Wing[] = [];
  const seats: Record<string, Seat> = {};
  const research: Record<string, Spot[]> = {};
  const qa: Record<string, Spot[]> = {};
  const wingQa: Spot[][] = [];
  let rowY = WINGS_START;
  let rowH = 0;
  let order = 0;
  const index = new Map(staff.map((e, i) => [e.id, i]));
  groups.forEach(({ dep, people }, i) => {
    const col = i % WINGS_PER_ROW;
    if (i > 0 && col === 0) { rowY += rowH + ROW_GAP; rowH = 0; }
    const id = `wing:${dep?.id ?? 'unassigned'}`;
    const x = col * WING_PITCH;
    const main: Room = { id, type: 'wing', label: dep?.name ?? 'Unassigned', x, y: rowY, w: WING_W, h: wingRoomH(people.length), departmentId: dep?.id ?? null, desks: people.length };
    const extension = studio.wings?.[id];
    if (extension) {
      main.extension = extension;
      main.h += 4;
    }
    main.workstations = people.map(e => studio.members?.[e.id]?.desk ?? 'auto');
    rooms.push(main);
    const prop = dep ? propFor(dep.name) : null;
    let h = main.h;
    const own = { research: [] as Spot[], qa: [] as Spot[] };
    if (prop) {
      const pr: Room = { id: `${id}:${prop}`, type: prop, label: '', x, y: rowY + main.h + 1, w: WING_W, h: PROP_H, departmentId: dep!.id };
      rooms.push(pr);
      h += 1 + PROP_H;
      const s = roomSpots(pr);
      own.research = s.research;
      own.qa = s.qa;
    }
    rowH = Math.max(rowH, h);
    wings.push({ id, departmentId: dep?.id ?? null, label: dep?.name ?? 'Unassigned', index: order++, color: dep?.color ?? null, x, y: rowY, w: WING_W, h });
    const spots = roomSpots(main);
    people.forEach((e, n) => {
      seats[e.id] = { wingId: id, desk: spots.desk[n]!, idle: spots.idle[n] ?? spots.desk[n]!, index: index.get(e.id)! };
    });
    research[id] = own.research;
    qa[id] = own.qa;
    wingQa.push(own.qa);
  });

  const shared = (type: RoomType) => rooms.filter((r) => r.type === type).flatMap((r) => roomSpots(r).meeting.concat(roomSpots(r).research));
  const meeting = [...shared('meeting_room'), ...shared('conference_hall'), ...shared('exec_meeting')];
  const knowledge = shared('knowledge_center');
  const allQa = wingQa.flat();
  for (const w of wings) {
    research[w.id] = [...research[w.id]!, ...knowledge];
    qa[w.id] = [...qa[w.id]!, ...allQa.filter((s) => !qa[w.id]!.includes(s))];
  }

  const col = groups.length % WINGS_PER_ROW;
  const next = { x: col * WING_PITCH, y: groups.length > 0 && col === 0 ? rowY + rowH + ROW_GAP : rowY, w: WING_W, h: wingRoomH(0) };
  const maxX = Math.max(...rooms.map((r) => r.x + r.w));
  const maxY = Math.max(...rooms.map((r) => r.y + r.h));
  return { rooms, wings, seats, meeting, research, qa, bounds: { x: 0, y: 0, w: maxX, h: maxY }, next };
}

/**
 * Where an employee stands for a spot kind. Shared pools (meeting, research, QA) take a slot the scene
 * hands out first-free so people gather; without one, the employee's company order picks it.
 * No QA lab anywhere: tests run at the desk. 'away' is the own desk (the sprite is shown inactive).
 */
export function resolveSpot(l: FloorLayout, employeeId: string, kind: SpotKind, slot?: number): Spot {
  const seat = l.seats[employeeId];
  if (!seat) return { x: 0, y: 0 };
  if (kind === 'idle') return seat.idle;
  const pool = spotPool(l, employeeId, kind);
  return pool?.length ? pool[(slot ?? seat.index) % pool.length]! : seat.desk;
}

/** The shared pool behind a spot kind (meeting, research, QA), or null for the employee's own places. */
export function spotPool(l: FloorLayout, employeeId: string, kind: SpotKind): Spot[] | null {
  const seat = l.seats[employeeId];
  if (!seat) return null;
  if (kind === 'meeting') return l.meeting;
  if (kind === 'research') return l.research[seat.wingId] ?? [];
  if (kind === 'qa') return l.qa[seat.wingId] ?? [];
  return null;
}

/** Reserve one table per running meeting, preferring the smallest that fits. */
export function meetingSeats(layout: FloorLayout, groups: string[][]) {
  const tables = ['meeting_room', 'conference_hall', 'exec_meeting']
    .flatMap(type => layout.rooms.filter(r => r.type === type).map(r => roomSpots(r).meeting))
    .sort((a, b) => a.length - b.length);
  const seats = new Map<string, Spot>();
  for (const group of groups) {
    const members = group.filter(id => layout.seats[id] && !seats.has(id));
    if (!members.length || !tables.length) continue;
    const index = tables.findIndex(table => table.length >= members.length);
    const table = tables.splice(index < 0 ? tables.length - 1 : index, 1)[0]!;
    members.slice(0, table.length).forEach((id, i) => seats.set(id, table[i]!));
  }
  return seats;
}
