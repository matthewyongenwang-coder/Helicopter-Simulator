import { describe, expect, it } from 'vitest';
import { World } from '../../src/world/world';

const seeds = [0x1234567, 0xdeadbee, 42];

describe('battlefield', () => {
  for (const seed of seeds) {
    it(`seed ${seed}: bounded map with a river, bridges, a city, flat bases and no outposts`, () => {
      const w = new World(seed, 'arena');
      const A = w.arena!;
      // The river is water down the middle.
      let wet = 0;
      for (let z = -3000; z <= 3000; z += 500) if (w.height(A.riverX(z), z) < 0) wet++;
      expect(wet).toBeGreaterThan(9);
      // Roads exist and cross the river on bridges.
      const roads = w.roads.inRect(-4000, -4000, 4000, 4000);
      expect(roads.length).toBeGreaterThanOrEqual(5);
      expect(roads.reduce((n, r) => n + r.bridges.length, 0)).toBeGreaterThanOrEqual(3);
      // A city with built-up density in the middle.
      expect(w.density(A.settlements[0].x, A.settlements[0].z)).toBeGreaterThan(0.6);
      // Bases and runways are level, dry ground.
      for (const b of A.bases) {
        const h0 = w.height(b.x, b.z);
        expect(h0).toBeGreaterThan(2);
        expect(Math.abs(w.height(b.x + 60, b.z + 60) - h0)).toBeLessThan(2.5);
        const r = b.runway;
        const r0 = w.height(r.x, r.z), r1 = w.height(r.x, r.z - r.length);
        expect(Math.abs(r1 - r0)).toBeLessThan(3);
      }
      // Hills beyond the edge.
      expect(w.height(A.half + 2500, 0)).toBeGreaterThan(w.height(A.half - 800, 0) + 40);
      // No AI outposts; neutral depots instead.
      expect(w.compoundAt(0, 0)).toBeNull();
      expect(w.arenaSupplies().length).toBeGreaterThanOrEqual(3);
    });
  }

  it('is the same map for everyone on the same code', () => {
    const a = new World(99, 'arena'), b = new World(99, 'arena');
    for (const [x, z] of [[0, 0], [1234, -567], [-2500, 1800]]) expect(a.height(x, z)).toBe(b.height(x, z));
  });
});
