import { describe, expect, it } from 'vitest';
import { armourFace } from '../../src/game/armour';
import { hitGroup } from '../../src/game/multiplayer';

const tank = { x: 0, z: 0, heading: 0, vehicle: 'mbt' };

describe('hit grouping', () => {
  it('hits meeting different armour faces go out apart, even from close by', () => {
    // Nose to the north (−z): one shot meets the front, its neighbour the side.
    expect(armourFace(4, -6, 0, 0, 0)).toBe('front');
    expect(armourFace(6, -4, 0, 0, 0)).toBe('side');
    const a = hitGroup({ id: 3, missile: false, pen: 40, fx: 4, fz: -6 }, tank);
    const b = hitGroup({ id: 3, missile: false, pen: 40, fx: 6, fz: -4 }, tank);
    expect(a).not.toBe(b);
  });

  it('hits on the same face with the same round share a message', () => {
    const a = hitGroup({ id: 3, missile: false, pen: 40, fx: 1, fz: -300 }, tank);
    const b = hitGroup({ id: 3, missile: false, pen: 40, fx: -20, fz: -280 }, tank);
    expect(a).toBe(b);
  });

  it('penetration and missiles never share', () => {
    const gun = hitGroup({ id: 3, missile: false, pen: 12, fx: 0, fz: -300 }, tank);
    expect(hitGroup({ id: 3, missile: false, pen: 40, fx: 0, fz: -300 }, tank)).not.toBe(gun);
    expect(hitGroup({ id: 3, missile: true, pen: 12, fx: 0, fz: -300 }, tank)).not.toBe(gun);
  });

  it('aircraft have no armour faces, so one group per round', () => {
    const jet = { x: 0, z: 0, heading: 0, vehicle: 'f16' };
    expect(hitGroup({ id: 4, missile: false, pen: 12, fx: 4, fz: -6 }, jet)).toBe(hitGroup({ id: 4, missile: false, pen: 12, fx: 6, fz: -4 }, jet));
  });
});
