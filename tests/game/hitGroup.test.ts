import { describe, expect, it } from 'vitest';
import { armourFace } from '../../src/game/armour';
import { hitGroup } from '../../src/game/multiplayer';
import { GROUND } from '../../src/data/vehicles';

const tank = { x: 0, z: 0, heading: 0, vehicle: 'mbt' };
const ifv = { x: 0, z: 0, heading: 0, vehicle: 'ifv' };
const hit = (fx: number, fz: number, pen = 40, missile = false) => ({ id: 3, missile, pen, fx, fz });

/** What the target decides for a message: the armour face of its one origin, by its own pose. */
const judged = (g: { fx?: number; fz?: number }, heading: number) => armourFace(g.fx!, g.fz!, 0, 0, heading);

describe('hit grouping', () => {
  it('hits that share a message carry one origin, so the target judges them all alike', () => {
    // From almost the same bearing (well inside 2°), far and near.
    const a = hitGroup(hit(1, -300), tank), b = hitGroup(hit(2, -500), tank);
    expect(a.key).toBe(b.key);
    expect([a.fx, a.fz]).toEqual([b.fx, b.fz]);
  });

  it('hits from different bearings never share, however the target sees itself turned', () => {
    // The case from review: the sender sees the IFV facing 0, the IFV itself is at -0.28 rad.
    const a = hitGroup(hit(5, -10), ifv), b = hitGroup(hit(6, -10), ifv);
    expect(a.key).not.toBe(b.key);
    // Each message is judged by the direction its hits came from: front for one, side for the
    // other, the same as their own true origins.
    expect(judged(a, -0.28)).toBe(armourFace(5, -10, 0, 0, -0.28));
    expect(judged(b, -0.28)).toBe(armourFace(6, -10, 0, 0, -0.28));
    expect(judged(a, -0.28)).toBe('front');
    expect(judged(b, -0.28)).toBe('side');
    // And so the 40 mm round fails on the front and passes on the side.
    expect(40 < GROUND.ifv.armor.front).toBe(true);
    expect(40 >= GROUND.ifv.armor.side).toBe(true);
  });

  it('for any pose the target may have, a grouped message gets the face its hits came in on', () => {
    // A sweep of origins round the tank, and target headings up to ±0.6 rad off the sender's view.
    for (let deg = 0; deg < 360; deg += 0.7) {
      const r = (deg * Math.PI) / 180;
      const fx = Math.sin(r) * 150, fz = -Math.cos(r) * 150;
      const g = hitGroup(hit(fx, fz), tank);
      for (const heading of [-0.6, -0.28, -0.05, 0, 0.05, 0.28, 0.6]) {
        // Within the 1° of rounding to the bin, the face is the hit's own.
        const own = armourFace(fx, fz, 0, 0, heading);
        const edgeNear = [Math.PI / 4, (3 * Math.PI) / 4].some((e) => Math.abs(Math.abs(Math.atan2(Math.sin(r - heading), Math.cos(r - heading))) - e) < (1.01 * Math.PI) / 180);
        if (!edgeNear) expect(judged(g, heading), `${deg}° at ${heading}`).toBe(own);
      }
    }
  });

  it('penetration and missiles never share', () => {
    const gun = hitGroup(hit(0, -300, 12), tank).key;
    expect(hitGroup(hit(0, -300, 40), tank).key).not.toBe(gun);
    expect(hitGroup(hit(0, -300, 12, true), tank).key).not.toBe(gun);
  });

  it('aircraft have no armour faces, so one group per round', () => {
    const jet = { x: 0, z: 0, heading: 0, vehicle: 'f16' };
    expect(hitGroup({ id: 4, missile: false, pen: 12, fx: 4, fz: -6 }, jet).key).toBe(hitGroup({ id: 4, missile: false, pen: 12, fx: 6, fz: -4 }, jet).key);
  });

  it('goes by what the Osprey is just now: armour only on its wheels', () => {
    const at = (kind: 'heli' | 'ground') => ({ x: 0, z: 0, heading: 0, vehicle: 'osprey', kind });
    expect(hitGroup(hit(0, -300), at('heli')).key.endsWith('|-')).toBe(true);
    expect(hitGroup(hit(0, -300), at('ground')).key.endsWith('|b0')).toBe(true);
  });
});
