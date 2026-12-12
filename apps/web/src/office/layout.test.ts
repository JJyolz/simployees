import { Routes, Walker } from './routes';
import { ROOMS, type Painter } from './rooms';
import { readPalette } from './palette';
import { describe, expect, it } from 'vitest';
import type { Department, Employee } from '@simployees/shared';
import { buildLayout, meetingSeats, resolveSpot, SHARED_ROOM_TYPES } from './layout';

const t0 = Date.parse('2026-12-01T00:00:00Z');
const dep = (i: number, name: string): Department => ({
  id: `dep_${i}`, name, description: '', instructions: '', managerId: null, parentId: null, budgetUsd: null, color: null,
  archivedAt: null, createdAt: new Date(t0 + i * 1000).toISOString(),
});
const emp = (i: number, departmentId: string | null): Employee => ({
  id: `emp_${i}`, name: `E${i}`, title: '', role: 'r', departmentId, managerId: null, provider: 'mock', model: null, instructions: '',
  avatar: {}, permissionProfile: 'standard', permissions: {}, autonomy: 'assisted', budgetUsd: null, maxOpenTasks: 5,
  status: 'active', createdAt: new Date(t0 + i * 1000).toISOString(), updatedAt: new Date(t0).toISOString(),
} as Employee);

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('buildLayout', () => {
  it('has the whole shared zone with no departments', () => {
    const l = buildLayout([], []);
    const types = l.rooms.map((r) => r.type);
    for (const t of SHARED_ROOM_TYPES) expect(types).toContain(t);
    expect(types).toEqual(expect.arrayContaining(['ceo_office', 'chief_of_staff', 'exec_meeting', 'kpi_wall', 'reception',
      'conference_hall', 'break_room', 'training_room', 'knowledge_center', 'server_room']));
    expect(l.rooms.filter((r) => r.type === 'meeting_room')).toHaveLength(2);
    expect(l.wings).toEqual([]);
    expect(l.bounds.w).toBeGreaterThan(0);
  });

  it('gives each department a wing, and adding one never moves existing rooms', () => {
    const deps = [dep(1, 'Engineering'), dep(2, 'Research')];
    const emps = [emp(1, 'dep_1'), emp(2, 'dep_1'), emp(3, 'dep_2')];
    const before = buildLayout(deps, emps);
    expect(before.wings.map((w) => w.departmentId)).toEqual(['dep_1', 'dep_2']);
    const after = buildLayout([...deps, dep(3, 'Quality Assurance')], [...emps, emp(4, 'dep_3')]);
    expect(after.wings).toHaveLength(3);
    for (const r of before.rooms) {
      const same = after.rooms.find((x) => x.id === r.id)!;
      expect({ x: same.x, y: same.y, w: same.w, h: same.h }).toEqual({ x: r.x, y: r.y, w: r.w, h: r.h });
    }
  });

  it('never overlaps rooms, even with many departments', () => {
    const deps = Array.from({ length: 8 }, (_, i) => dep(i, `Dept ${i}`));
    const emps = Array.from({ length: 50 }, (_, i) => emp(i, `dep_${i % 8}`));
    const l = buildLayout(deps, emps);
    for (let i = 0; i < l.rooms.length; i++) for (let j = i + 1; j < l.rooms.length; j++) {
      expect(overlaps(l.rooms[i]!, l.rooms[j]!), `${l.rooms[i]!.id} vs ${l.rooms[j]!.id}`).toBe(false);
    }
  });

  it('sizes a wing by headcount and gives every employee their own desk', () => {
    const deps = [dep(1, 'Engineering')];
    const small = buildLayout(deps, [emp(1, 'dep_1')]);
    const big = buildLayout(deps, Array.from({ length: 14 }, (_, i) => emp(i, 'dep_1')));
    expect(big.wings[0]!.h).toBeGreaterThan(small.wings[0]!.h);
    const desks = Object.values(big.seats).map((s) => `${s.desk.x},${s.desk.y}`);
    expect(new Set(desks).size).toBe(14);
  });

  it('adds the department-specific room by name', () => {
    const l = buildLayout([dep(1, 'Quality Assurance'), dep(2, 'Research'), dep(3, 'Operations'), dep(4, 'Business')], []);
    const props = (id: string) => l.rooms.filter((r) => r.departmentId === id).map((r) => r.type);
    expect(props('dep_1')).toContain('qa_lab');
    expect(props('dep_2')).toContain('research_library');
    expect(props('dep_3')).toContain('ops_wall');
    expect(props('dep_4')).toEqual(['wing']);
  });

  it('skips archived departments and employees, and seats the unassigned in their own wing', () => {
    const gone = { ...dep(2, 'Old'), archivedAt: new Date(t0).toISOString() };
    const l = buildLayout([dep(1, 'Engineering'), gone], [emp(1, 'dep_1'), emp(2, null), { ...emp(3, 'dep_1'), status: 'archived' } as Employee]);
    expect(l.wings.map((w) => w.departmentId)).toEqual(['dep_1', null]);
    expect(Object.keys(l.seats).sort()).toEqual(['emp_1', 'emp_2']);
  });
});

describe('resolveSpot', () => {
  const deps = [dep(1, 'Engineering'), dep(2, 'Quality Assurance')];
  const l = buildLayout(deps, [emp(1, 'dep_1'), emp(2, 'dep_2')]);

  it('puts desk and away at the own desk', () => {
    expect(resolveSpot(l, 'emp_1', 'desk')).toEqual(l.seats.emp_1!.desk);
    expect(resolveSpot(l, 'emp_1', 'away')).toEqual(l.seats.emp_1!.desk);
  });

  it('sends meetings to a meeting room, research to the knowledge center, tests to the QA lab', () => {
    const inRoom = (type: string, p: { x: number; y: number }) => l.rooms.some((r) => (r.type === type) && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h);
    const m = resolveSpot(l, 'emp_1', 'meeting');
    expect(inRoom('meeting_room', m) || inRoom('conference_hall', m)).toBe(true);
    expect(inRoom('knowledge_center', resolveSpot(l, 'emp_1', 'research'))).toBe(true);
    expect(inRoom('qa_lab', resolveSpot(l, 'emp_1', 'qa'))).toBe(true);
  });

  it('falls back to the desk for tests when there is no QA lab', () => {
    const solo = buildLayout([dep(1, 'Engineering')], [emp(1, 'dep_1')]);
    expect(resolveSpot(solo, 'emp_1', 'qa')).toEqual(solo.seats.emp_1!.desk);
  });
});

it('expands a furnished wing, retaining desk ownership and clearance for other rooms', () => {
  const deps = ['QA', 'Product', 'Sales', 'Support'].map((name, i) => dep(i, name));
  const staff = [emp(0, 'dep_0'), emp(1, 'dep_0')];
  const before = buildLayout(deps, staff);
  const after = buildLayout(deps, staff, {
    wings: { 'wing:dep_0': [{ key: 'board', x: 3, y: 2 }] },
    members: { emp_1: { desk: 'design' } },
  });
  expect(after.wings[0]!.h).toBe(before.wings[0]!.h + 4);
  expect(after.wings[3]!.y).toBe(before.wings[3]!.y + 4);
  expect(after.seats).toEqual(before.seats);
  expect(after.rooms.find(r => r.id === 'wing:dep_0')!.workstations).toEqual(['auto', 'design']);
  for (const room of after.rooms) expect(after.rooms.some(r => room !== r && overlaps(room, r))).toBe(false);
});

it('keeps concurrent meetings at distinct tables and ignores absent participants', () => {
  const staff = Array.from({ length: 7 }, (_, i) => emp(i, null));
  const layout = buildLayout([], staff);
  const seats = meetingSeats(layout, [['emp_0', 'emp_1', 'missing'], staff.map(e => e.id)]);
  expect(seats.size).toBe(7);
  expect(seats.get('emp_0')!.x).toBeLessThan(18);
  expect(seats.get('emp_2')!.x).toBeGreaterThan(27);
  expect(new Set([...seats.values()].map(p => [p.x, p.y].join(','))).size).toBe(7);
});

it('routes a nine-person team to meetings and back around actual room furniture', () => {
  const deps = ['Engineering', 'Product', 'QA', 'Design', 'Ops'].map((name, i) => dep(i, name));
  const staff = [0,0,0,1,1,2,2,3,4].map((d,i) => emp(i, 'dep_' + d));
  const layout = buildLayout(deps, staff);
  const floor = new Routes(layout.bounds.w + 2, layout.bounds.h + 2);
  const graphics: Painter['floor'] = new Proxy({} as Painter['floor'], { get: () => () => graphics });
  const painter: Painter = {
    floor: graphics, piece: () => graphics, chair() {}, label() {}, window() {}, wallText() {},
    block: floor.block.bind(floor), prop: (_, x, y, width) => floor.furniture(x, y, width),
  };
  const palette = readPalette();
  for (const room of layout.rooms) ROOMS[room.type].draw(room, painter, palette, 0);
  const people = staff.map(e => new Walker(e.id));
  for (const w of people) w.place(layout.seats[w.id]!.idle);
  for (const targets of [layout.meeting.slice(0, people.length), people.map(w => layout.seats[w.id]!.desk)]) {
    people.forEach((w,i) => {
      const path = floor.path(w.location, targets[i]!, targets.filter((_,j) => j !== i));
      expect(path.length, w.id).toBeGreaterThan(0);
      w.start(path);
    });
    for (let frame = 0; frame < 900 && people.some(w => w.moving); frame++) {
      for (const w of people) w.advance(1/30, people, floor);
    }
    expect(people.map(w => w.location)).toEqual(targets.map(({ x, y }) => ({ x, y })));
  }
});
