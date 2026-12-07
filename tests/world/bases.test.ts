import { describe, expect, it } from 'vitest';
import { AIRFIELD, GARAGE } from '../../src/data/weapons';
import { along, runwayEnds } from '../../src/world/bases';
import { suppliesNear } from '../../src/world/supply';
import { World } from '../../src/world/world';

const world = new World(424242);
const airfields = world.airfieldsNear(0, 0, 40000);
const garages = world.garagesNear(0, 0, 25000);

describe('airfields', () => {
  it('are spread across the map, most of them air bases jets can start from', () => {
    expect(airfields.length).toBeGreaterThan(10);
    expect(airfields.filter((a) => a.base).length).toBeGreaterThan(4);
    expect(Math.min(...airfields.map((a) => Math.hypot(a.x, a.z)))).toBeLessThan(20000);
  });

  it('are a pure function of the seed', () => {
    const key = (a: { id: string; x: number; z: number; heading: number }) => `${a.id}@${a.x.toFixed(2)},${a.z.toFixed(2)}/${a.heading.toFixed(4)}`;
    expect(new World(424242).airfieldsNear(0, 0, 40000).map(key)).toEqual(airfields.map(key));
  });

  it('have the ground graded smooth and straight under the whole runway, at a gentle slope', () => {
    for (const a of airfields) {
      expect(Math.abs(a.grade)).toBeLessThanOrEqual(AIRFIELD.maxGrade + 1e-9);
      for (let u = -a.length / 2; u <= a.length / 2; u += 50) {
        for (const v of [-a.halfWidth, 0, a.halfWidth]) {
          const [x, z] = along(a.x, a.z, a.heading, u, v);
          expect(Math.abs(world.height(x, z) - (a.y + a.grade * u))).toBeLessThan(0.3);
        }
      }
      // Clear of trees and towns.
      const [x, z] = along(a.x, a.z, a.heading, 100, a.halfWidth + 10);
      expect(world.surfaceAt(x, z).trees).toBeLessThan(0.01);
      expect(world.density(a.x, a.z)).toBe(0);
    }
  });

  it('have an arming pad at each end, on the runway, facing down it', () => {
    for (const a of airfields) {
      const ends = runwayEnds(a);
      expect(Math.hypot(ends[0][0] - ends[1][0], ends[0][1] - ends[1][1])).toBeCloseTo(a.length - 2 * AIRFIELD.zoneIn, 3);
      const sites = suppliesNear(world, a.x, a.z, a.length).filter((s) => s.id.startsWith(`${a.id}:`));
      expect(sites).toHaveLength(2);
      for (const s of sites) {
        expect(s.serves).toBe('jet');
        expect(s.spawn).toBe(a.base);
        expect(Math.abs(world.height(s.x, s.z) - s.y)).toBeLessThan(0.3);
      }
    }
  });
});

describe('garages', () => {
  it('motor pools and fuel points are never far away', () => {
    expect(garages.length).toBeGreaterThan(20);
    expect(garages.filter((g) => g.pool).length).toBeGreaterThan(8);
    for (const [x, z] of [[0, 0], [8000, -6000], [-12000, 4000]]) {
      expect(Math.min(...garages.map((g) => Math.hypot(g.x - x, g.z - z)))).toBeLessThan(6000);
    }
  });

  it('stand on fairly level ground, off the road, with the ground cleared', () => {
    for (const g of garages) {
      let lo = Infinity, hi = -Infinity;
      for (const u of [GARAGE.apronHalfD, 0, -GARAGE.apronHalfD]) {
        for (const v of [-GARAGE.apronHalfW, 0, GARAGE.apronHalfW]) {
          const [x, z] = along(g.x, g.z, g.heading, u, v);
          const h = world.height(x, z);
          lo = Math.min(lo, h);
          hi = Math.max(hi, h);
          const road = world.roadAt(x, z);
          if (road) expect(road.d).toBeGreaterThan(road.road!.halfWidth + 3);
        }
      }
      expect(hi - lo).toBeLessThan(GARAGE.maxRelief + 0.5);
      expect(world.surfaceAt(g.x, g.z).trees).toBeLessThan(0.01);
    }
  });

  it('are a pure function of the seed', () => {
    const key = (g: { id: string; x: number; z: number }) => `${g.id}@${g.x.toFixed(2)},${g.z.toFixed(2)}`;
    expect(new World(424242).garagesNear(0, 0, 25000).map(key)).toEqual(garages.map(key));
  });
});

describe('the battlefield', () => {
  const arena = new World(777, 'arena');
  const sites = arena.arenaSupplies();

  it('gives each team its own helipads, runway ends and motor pool, and leaves the depots neutral', () => {
    for (const team of [0, 1] as const) {
      const own = sites.filter((s) => s.team === team);
      expect(own.filter((s) => s.serves === 'heli' && s.spawn)).toHaveLength(3);
      expect(own.filter((s) => s.serves === 'jet' && s.style === 'runway')).toHaveLength(2);
      expect(own.filter((s) => s.serves === 'ground' && s.style === 'garage')).toHaveLength(1);
      // On this team's side of the map.
      for (const s of own) expect(Math.sign(s.x)).toBe(team === 0 ? -1 : 1);
    }
    const neutral = sites.filter((s) => s.team === undefined);
    expect(neutral.filter((s) => s.serves === 'heli')).toHaveLength(2);
    expect(neutral.filter((s) => s.serves === 'ground' && s.style === 'fuel')).toHaveLength(2);
  });

  it('runways lie on level ground', () => {
    for (const a of arena.arenaAirfields()) {
      for (let u = -a.length / 2; u <= a.length / 2; u += 100) {
        const [x, z] = along(a.x, a.z, a.heading, u, 0);
        expect(Math.abs(arena.height(x, z) - a.y)).toBeLessThan(0.3);
      }
    }
  });
});
