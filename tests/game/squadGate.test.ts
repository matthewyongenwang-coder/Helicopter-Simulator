import { describe, expect, it } from 'vitest';
import { compoundsNear, localToWorld } from '../../src/world/compounds';
import { World } from '../../src/world/world';
import { march, SEEDS, squadWorld } from './navHelp';

describe('squads and compound walls', () => {
  it.each(SEEDS)('seed %i: through the gate of a compound', (seed) => {
    const world = new World(seed);
    const site = compoundsNear(world, 0, 0, 16000).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
    const { nav, sim } = squadWorld(world);
    // Behind it: the only gate is on the far side.
    const [sx, sz] = localToWorld(site.x, site.z, site.yaw, 20, -(site.half + 45));
    const q = sim.add(0, sx, sz, 0);
    sim.order(q.id, site.x, site.z, true);
    // Every soldier's way in, in the compound's own axes: the gate is the gap in the middle of the +z wall.
    const c = Math.cos(site.yaw), s = Math.sin(site.yaw);
    const local = (x: number, z: number) => {
      const dx = x - site.x, dz = z - site.z;
      return { x: dx * c - dz * s, z: dx * s + dz * c };
    };
    const inWalls = (p: { x: number; z: number }) => Math.max(Math.abs(p.x), Math.abs(p.z)) < site.half;
    const was = q.soldiers.map((m) => inWalls(local(m.x, m.z)));
    const entries: { x: number; z: number }[] = [];
    const r = march(world, nav, sim, q, 400, 0.05, () => {
      q.soldiers.forEach((m, k) => {
        const p = local(m.x, m.z), now = inWalls(p);
        if (now && !was[k]) entries.push(p);
        was[k] = now;
      });
    });
    expect(r.arrived, 'arrives').toBe(true);
    expect(q.blocked, 'finds a way').toBe(false);
    expect(inWalls(local(q.x, q.z)), 'stands inside the walls').toBe(true);
    expect(entries.length, 'all six come in').toBeGreaterThanOrEqual(6);
    for (const e of entries) {
      expect(e.z, 'by the gate side').toBeGreaterThan(site.half - 0.5);
      expect(Math.abs(e.x), 'through the gap').toBeLessThan(10);
    }
    expect(r.inside, 'never inside a wall').toBe(0);
  });
});
