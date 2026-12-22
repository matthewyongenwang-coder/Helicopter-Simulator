import { describe, expect, it } from 'vitest';
import { BuildingDamage, buildingId } from '../../src/game/buildings';
import { ColliderSet, newSolidHit } from '../../src/game/colliders';

/** One 20 × 20 × 30 m building at (100, 100). */
function setup() {
  const c = new ColliderSet();
  const data = new Float32Array([100, 15, 100, 10, 15, 10, 1, 0, 0]);
  c.add('0,0', 0, 0, data);
  return { c, b: new BuildingDamage(c), data };
}

describe('buildings', () => {
  it('a round stops on the wall and leaves a hole', () => {
    const { c, b } = setup();
    const h = newSolidHit();
    expect(c.segment(100, 10, 60, 100, 10, 140, h)).toBe(true);
    expect(h.z).toBeCloseTo(90, 3);
    expect(h.nz).toBe(-1);
    b.shot(h, 20);
    expect(b.takeEvents()[0].type).toBe('damaged');
  });

  it('enough blasts bring it down to rubble, and its collider drops', () => {
    const { c, b, data } = setup();
    for (let i = 0; i < 20; i++) b.blast(100, 10, 88, 1500, 12);
    expect(b.takeEvents().some((e) => e.type === 'collapsed')).toBe(true);
    expect(data[1] + data[4]).toBeLessThan(8);
    expect(c.topAt(100, 100, 1000)).toBeLessThan(8);
  });

  it('loses its top floors before it falls, and what is left still stands', () => {
    const { c, b } = setup();
    let sheared = 0;
    for (let i = 0; i < 60 && !sheared; i++) {
      b.blast(100, 10, 88, 260, 12);
      const ev = b.takeEvents();
      expect(ev.some((e) => e.type === 'collapsed')).toBe(false);
      sheared = ev.filter((e) => e.type === 'sheared').length;
    }
    expect(sheared).toBe(1);
    const top = c.topAt(100, 100, 1000);
    expect(top).toBeLessThan(25);
    expect(top).toBeGreaterThan(12);
  });

  it('falls at once when another player brings it down, untouched here and already loaded', () => {
    const { c, b } = setup();
    b.collapse(buildingId('0,0', 100, 100));
    const ev = b.takeEvents();
    expect(ev.some((e) => e.type === 'collapsed' && e.remote)).toBe(true);
    expect(c.topAt(100, 100, 1000)).toBeLessThan(8);
  });

  it('takes its rooftop helipad down with it', () => {
    const c = new ColliderSet();
    // The building, and a pad on its roof at 30 m.
    const data = new Float32Array([100, 15, 100, 10, 15, 10, 1, 0, 0, 100, 29.85, 100, 8, 0.15, 8, 1, 0, 2]);
    c.add('0,0', 0, 0, data);
    const b = new BuildingDamage(c);
    for (let i = 0; i < 20; i++) b.blast(100, 10, 88, 1500, 12);
    expect(data[10] + data[13]).toBeLessThan(0);
  });

  it('stays down when its cell streams back in', () => {
    const { b } = setup();
    for (let i = 0; i < 20; i++) b.blast(100, 10, 88, 1500, 12);
    const fresh = new Float32Array([100, 15, 100, 10, 15, 10, 1, 0, 0]);
    b.restore('0,0', fresh, 0, 0);
    expect(fresh[1] + fresh[4]).toBeLessThan(8);
  });
});
