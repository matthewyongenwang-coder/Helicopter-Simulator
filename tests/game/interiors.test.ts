import { describe, expect, it } from 'vitest';
import { SOLDIERS } from '../../src/data/soldiers';
import { ColliderSet, newSolidHit } from '../../src/game/colliders';
import { Interiors, type Hollow } from '../../src/game/interiors';
import { FlatEnvironment } from '../../src/sim/environment';
import { Simulation } from '../../src/sim/simulation';
import type { Soldier } from '../../src/sim/soldier';
import { SurfaceKind, type SphereContact, type SurfaceHit } from '../../src/sim/types';
import { FACADE, interior, openings, storeys, type Shell } from '../../src/world/interiors';
import { buildStructureCell } from '../../src/world/structures';
import { World } from '../../src/world/world';

const shell = (o: Partial<Shell> = {}): Shell => ({ sx: 24, height: 24, sz: 18, house: false, style: 2, seed: 300, rise: 0.05, fall: -0.05, ...o });

/** Flat ground and the boxes on it, as the game has them. */
class Street extends FlatEnvironment {
  readonly set = new ColliderSet();
  override surface(x: number, z: number, y: number, out: SurfaceHit): void {
    const top = this.set.topAt(x, z, y + 0.75);
    out.height = Math.max(0, top);
    out.nx = out.nz = 0;
    out.ny = 1;
    out.kind = top > 0 ? SurfaceKind.Structure : SurfaceKind.Terrain;
  }
  collide(x: number, y: number, z: number, r: number, out: SphereContact): boolean {
    return this.set.sphere(x, y, z, r, out);
  }
}

/** A city cell of the real world, everything enterable in it, and someone on foot. */
function town(seed = 77, turn = 0) {
  const world = new World(seed, 'arena');
  const env = new Street(), all: Hollow[] = [];
  const s = world.settlements.within(0, 0, 4000).sort((a, b) => b.radius - a.radius)[0];
  const cell = buildStructureCell(world, Math.floor(s.x / 1000) - turn, Math.floor(s.z / 1000));
  env.set.add('0,0', cell.x0, cell.z0, cell.colliders);
  const inside = new Interiors(env.set, (x, z) => world.height(x, z), () => false, { open: (h) => all.push(h), shut: () => {} });
  inside.addCell('0,0', cell);
  return { world, env, cell, inside, all };
}

describe('the inside of a building', () => {
  it('is the same every time, with storeys that always stay under what shelling leaves', () => {
    expect(interior(shell())).toEqual(interior(shell()));
    for (let h = 5.5; h < 60; h += 0.7) {
      const b = shell({ height: h }), n = storeys(b);
      expect(n).toBeGreaterThan(0);
      expect(interior(b)!.top).toBeLessThan(h >= 13 ? h * 0.5 + 0.2 : h);
    }
    expect(storeys(shell({ rise: 0.5, fall: -0.4 }))).toBe(0);
    expect(storeys(shell({ style: 18 }))).toBe(0);
  });

  it('nothing stands in a window or a doorway', () => {
    for (let k = 0; k < 160; k++) {
      const house = k % 3 === 0;
      const b = house ? shell({ house, sx: 7 + (k % 9), sz: 6 + (k % 7), height: k % 2 ? 3.4 : 6.1, seed: k * 5 }) : shell({ sx: 15 + (k % 13), sz: 12 + (k % 17), style: k % 7 + (k % 5 === 1 ? 8 : 0), seed: k * 6, height: 9 + (k % 30) });
      const r = interior(b);
      if (!r) continue;
      const solid = r.boxes.filter((q) => !q.show);
      for (const alongX of [true, false]) for (const side of [1, -1]) {
        const half = (alongX ? b.sx : b.sz) / 2, off = side * ((alongX ? b.sz : b.sx) / 2 - 0.15);
        for (const o of openings(b, half, r.levels, r.floors[0], alongX)) for (const u of [o.u0 + 0.1, (o.u0 + o.u1) / 2, o.u1 - 0.1]) for (const y of [o.y0 + 0.1, o.y1 - 0.1]) {
          const x = alongX ? u : off, z = alongX ? off : u;
          // Two openings may share an edge; the wall itself must be clear.
          const at = solid.filter((q) => q.outer !== undefined && Math.abs(q.x - x) < q.hx && Math.abs(q.y - y) < q.hy && Math.abs(q.z - z) < q.hz);
          expect(at, `${k} ${u} ${y}`).toHaveLength(0);
        }
      }
    }
  });
});

describe('going in', () => {
  const env0 = town();
  it('a fair share of a real city can be entered', () => {
    const { inside, env, cell } = env0, before = env.set.count;
    let n = 0;
    for (let x = 40; x < 1000; x += 60) for (let z = 40; z < 1000; z += 60) for (let k = 0; k < 6; k++) {
      inside.update([{ x: cell.x0 + x, z: cell.z0 + z }]);
      expect(inside.open.size).toBeLessThanOrEqual(16);
      n = Math.max(n, inside.open.size);
    }
    expect(n).toBeGreaterThan(4);
    expect(new Set(env0.all).size).toBeGreaterThan(60);
    // Shut again when nobody is about, and the boxes are as they were.
    inside.update([]);
    expect(inside.open.size).toBe(0);
    expect(env.set.count).toBe(before);
  });

  it('people walk in at every door and climb to the top floor; vehicles are stopped by the wall', () => {
    const { env, inside } = env0, seen = new Set<Hollow>(env0.all);
    let doors = 0, climbs = 0;
    for (const h of [...seen].filter((_, i) => i % 5 === 0).slice(0, 40)) {
      for (let k = 0; k < 20 && ![...inside.open.values()].includes(h); k++) inside.update([{ x: h.x, z: h.z }]);
      if (![...inside.open.values()].includes(h)) continue;
      const at = (u: number, v: number) => ({ x: h.x + u * h.cos - v * h.sin, z: h.z + u * h.sin + v * h.cos });
      const r = h.inside!;
      env.set.walkIn = true;
      const to = (b: Soldier, sim: Simulation, u: number, v: number, seconds: number) => {
        const g = at(u, v);
        for (let t = 0; t < seconds && Math.hypot(b.pos.x - g.x, b.pos.z - g.z) > 0.25; t += 1 / 30) {
          b.lookYaw = Math.atan2(g.x - b.pos.x, -(g.z - b.pos.z));
          sim.run(1 / 30);
        }
        return Math.hypot(b.pos.x - g.x, b.pos.z - g.z);
      };
      // Neighbours stand close in places: only doors with a street in front of them.
      for (const d of r.doors) {
        const out = at(d.x + d.nx * 2.5, d.z + d.nz * 2.5), c = { depth: 0, nx: 0, ny: 0, nz: 0 };
        if (env.set.sphere(out.x, h.y + 1.6, out.z, 0.6, c)) continue;
        // The street here is flat at the building's own height.
        const sim = new Simulation(SOLDIERS.rifleman, shifted(env, h.y), { x: out.x, y: 0, z: out.z }), b = sim.body as Soldier;
        sim.keyDown('KeyW');
        expect(to(b, sim, d.x - d.nx * 1.6, d.z - d.nz * 1.6, 5), `door of ${h.shell.sx}x${h.shell.sz} ${JSON.stringify(d)}`).toBeLessThan(0.3);
        expect(b.feet).toBeCloseTo(r.floors[0], 1);
        doors++;
      }
      if (r.stairs) {
        const s = r.stairs, p = (u: number) => (s.swap ? at(s.z, u) : at(u, s.z));
        const start = p(s.x0 - 0.7), sim = new Simulation(SOLDIERS.rifleman, shifted(env, h.y), { x: start.x, y: r.floors[0], z: start.z }), b = sim.body as Soldier;
        sim.keyDown('KeyW');
        const left = s.swap ? to(b, sim, s.z, s.x1 + 0.6, 6) : to(b, sim, s.x1 + 0.6, s.z, 6);
        expect(left, `stairs of ${h.shell.sx}x${h.shell.sz} house ${h.shell.house}`).toBeLessThan(0.3);
        expect(b.feet).toBeCloseTo(r.floors[1], 1);
        climbs++;
      }
      env.set.walkIn = false;
      const c = { depth: 0, nx: 0, ny: 0, nz: 0 };
      expect(env.set.sphere(h.x, h.y + 1.5, h.z, 0.5, c)).toBe(true);
      env.set.walkIn = true;
    }
    expect(doors).toBeGreaterThan(40);
    expect(climbs).toBeGreaterThan(8);
    env.set.walkIn = false;
  });

  it('rounds go through a window and stop at the wall beside it', () => {
    const { env, inside } = env0, h = [...inside.open.values()].find((q) => !q.shell.house && q.shell.style < 8 && q.shell.sz > 14)!;
    const at = (u: number, v: number) => ({ x: h.x + u * h.cos - v * h.sin, z: h.z + u * h.sin + v * h.cos });
    const d = h.shell.sz / 2, hit = newSolidHit(), y = h.y + 2;
    const shot = (u: number) => {
      const a = at(u, d + 1), b = at(u, d - 0.6);
      return env.set.segment(a.x, y, a.z, b.x, y, b.z, hit);
    };
    expect(shot(FACADE.shop / 2)).toBe(false);
    expect(shot(0.05)).toBe(true);
    // The building's own wall, as if it were solid.
    expect(hit.inner).toBe(false);
    expect(hit.hz).toBeCloseTo(d, 3);
    const a = at(0.05, d - 1), b = at(0.05, d + 1);
    expect(env.set.segment(a.x, y, a.z, b.x, y, b.z, hit)).toBe(true);
    expect(hit.inner).toBe(true);
  });
});

/** The street, moved so that its ground is at 0. */
function shifted(env: Street, y0: number): FlatEnvironment {
  const s = new (class extends FlatEnvironment {
    override surface(x: number, z: number, y: number, out: SurfaceHit): void {
      const top = env.set.topAt(x, z, y + y0 + 0.75) - y0;
      out.height = Math.max(0, top);
      out.nx = out.nz = 0;
      out.ny = 1;
      out.kind = top > 0 ? SurfaceKind.Structure : SurfaceKind.Terrain;
    }
    collide(x: number, y: number, z: number, r: number, out: SphereContact): boolean {
      return env.set.sphere(x, y + y0, z, r, out);
    }
  })();
  return s;
}
