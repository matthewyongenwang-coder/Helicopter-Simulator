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

describe('river landings', () => {
  it.each([1, 7, 1234, 99, 4321])('slope gently out of the water on both banks, clear of the bridges and the city (seed %i)', (seed) => {
    const w = new World(seed, 'arena'), A = w.arena!;
    expect(A.landings.length).toBe(6);
    for (const z of A.landings) {
      for (const b of [-1700, A.settlements[0].z, 1700]) expect(Math.abs(z - b)).toBeGreaterThan(110);
      for (const s of [-1, 1]) {
        let steepest = 0;
        for (let d = 18; d < 130; d += 4) steepest = Math.max(steepest, Math.abs(w.height(A.riverX(z) + s * (d + 4), z) - w.height(A.riverX(z) + s * d, z)) / 4);
        expect(steepest).toBeLessThan(0.55);
      }
      expect(A.landingAt(A.riverX(z) + 50, z)).toBe(1);
      expect(A.landingAt(A.riverX(z) + 50, z + 90)).toBe(0);
    }
  });
});
