import { expect, it } from 'vitest';
import { Routes, Walker } from './routes';

it('takes the open end of a partition and keeps the exact seat coordinates', () => {
  const floor = new Routes(9, 9);
  floor.block(4, 0, 0.2, 5);
  const seat = { x: 6.12, y: 2.15 };
  const route = floor.path({ x: 2, y: 2 }, seat);
  expect(route.at(-1)).toEqual(seat);
  expect(route.some(p => p.y > 5)).toBe(true);
});

it('routes around people and furniture and detects a closed corridor', () => {
  const floor = new Routes(10, 10);
  const a = { x: 1, y: 4 }, b = { x: 9, y: 4 };
  expect(floor.path(a, b)).toEqual([b]);
  expect(floor.path(a, b, [{ x: 4, y: 4 }]).some(p => Math.abs(p.y - 4) >= 1)).toBe(true);
  floor.furniture(5, 4, 128);
  expect(floor.path(a, b).length).toBeGreaterThan(1);
  floor.block(5, 0, 1, 10);
  expect(floor.path(a, b)).toEqual([]);
});

it.each([false, true])('lets people pass head-on without overlap, narrow aisle = %s', narrow => {
  const floor = new Routes(12, 10);
  if (narrow) {
    floor.block(4, 0, 3, 4.5);
    floor.block(4, 5.5, 3, 4.5);
  }
  const people = [new Walker('a'), new Walker('b')];
  const spots = [{ x: 1, y: 5 }, { x: 10, y: 5 }];
  people.forEach((w, i) => {
    w.place(spots[i]!);
    w.start(floor.path(w.location, spots[1-i]!));
  });
  let min = Infinity;
  for (let frame = 0; frame < 300; frame++) {
    for (const w of people) w.advance(1/30, people, floor);
    min = Math.min(min, Math.hypot(people[0]!.gx - people[1]!.gx, people[0]!.gy - people[1]!.gy));
  }
  expect(min).toBeGreaterThanOrEqual(0.78);
  expect(people.map(p => p.location)).toEqual(spots.reverse());
});
