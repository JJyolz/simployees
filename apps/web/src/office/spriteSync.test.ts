import { describe, expect, it } from 'vitest';
import { avatarLook, infoKey, planSprites, type SpriteInfo } from './spriteSync';

const a: SpriteInfo = { id: 'emp_a', name: 'Ada', simulated: true, tint: 0x112233 };
const b: SpriteInfo = { id: 'emp_b', name: 'Ben', simulated: false, tint: 0x445566 };
const current = new Map([[a.id, infoKey(a)], [b.id, infoKey(b)]]);

describe('planSprites', () => {
  it('leaves unchanged sprites alone', () => {
    expect(planSprites(current, [a, b])).toEqual({ add: [], update: [], remove: [] });
  });

  it('adds new people and removes those who left', () => {
    const c = { ...a, id: 'emp_c', name: 'Cleo' };
    expect(planSprites(current, [a, c])).toEqual({ add: [c], update: [], remove: ['emp_b'] });
  });

  it('redraws a sprite whose department tint, name or simulated flag changed', () => {
    const moved = { ...a, tint: 0x998877 };
    const renamed = { ...b, name: 'Benedict' };
    expect(planSprites(current, [moved, renamed]).update).toEqual([moved, renamed]);
    expect(planSprites(current, [{ ...a, simulated: false }, b]).update).toEqual([{ ...a, simulated: false }]);
  });
});

describe('avatar', () => {
  it('reads the Studio avatar colour and shape, ignoring anything else', () => {
    expect(avatarLook({ color: '#8ab4f8', shape: 'hexagon' })).toEqual({ bodyColor: 0x8ab4f8, shape: 'hexagon' });
    expect(avatarLook({ color: 'red', shape: 'star' })).toEqual({});
    expect(avatarLook(undefined)).toEqual({});
  });

  it('redraws a sprite whose avatar colour or shape changed', () => {
    expect(planSprites(current, [{ ...a, bodyColor: 0x8ab4f8 }, b]).update).toEqual([{ ...a, bodyColor: 0x8ab4f8 }]);
    expect(planSprites(current, [a, { ...b, shape: 'square' }]).update).toEqual([{ ...b, shape: 'square' }]);
  });
});
