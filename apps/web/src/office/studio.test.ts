import { expect, it } from 'vitest';
import { firstSpace, fits, readStudio, starter } from './studio';

it('keeps walkways open and rejects overlapping objects', () => {
  expect(fits(starter, { key: 'lamp', x: 0, y: 2 })).toBe(false);
  expect(fits(starter, { key: 'plant', x: 5, y: 2 })).toBe(false);
  expect(fits(starter, { key: 'sofa', x: 5.2, y: 2 }, 1)).toBe(true);
  const next = firstSpace(starter, 'plant');
  expect(next).toBeDefined();
  expect(fits(starter, next!)).toBe(true);
});

it('preserves legacy placements and isolates saved companies', () => {
  localStorage.setItem('hq-demo', JSON.stringify({ wings: { design: { left: 'none', center: 'plant', right: 'rack' } } }));
  expect(readStudio('hq-demo').wings?.design?.map(i => i.key)).toEqual(['plant', 'rack']);
  expect(readStudio('hq-other')).toEqual({});
  localStorage.removeItem('hq-demo');
});
