import { describe, expect, it } from 'vitest';
import { Combat, type CombatEvent, type CombatInput, type PlayerState } from '../../src/game/combat';
import { OSPREY_ID } from '../../src/data/osprey';
import { VEHICLES } from '../../src/data/vehicles';
import { LOADOUTS, matchLoadout } from '../../src/data/weapons';
import { compoundsNear } from '../../src/world/compounds';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

const world = new World(424242);
const X = 9000, Z = 9000;
const gy = Math.max(0, world.height(X, Z - 800));

function osprey(x = X, y = gy + 300, z = Z): PlayerState {
  return { x, y, z, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 5, agl: 300, alive: true, fragility: 0.3 };
}
function armed(match = false): Combat {
  const c = new Combat(world, { hit: () => {} }, rng(5));
  c.home = { x: X + 60000, z: Z };
  c.matchRules = match;
  c.arm(OSPREY_ID);
  return c;
}
const at = (p: PlayerState, tx: number, ty: number, tz: number, more: Partial<CombatInput> = {}): CombatInput => {
  const dx = tx - p.x, dy = ty - p.y, dz = tz - p.z, l = Math.hypot(dx, dy, dz);
  return { gun: false, missile: false, flares: false, ray: { ox: p.x, oy: p.y, oz: p.z, dx: dx / l, dy: dy / l, dz: dz / l }, ...more };
};

describe('admin Osprey weapons', () => {
  it('each minigun round is a howitzer shell', () => {
    const g = LOADOUTS[OSPREY_ID].gun!, h = LOADOUTS.ac130.battery![0];
    expect([g.damage, g.splash, g.pen, g.blast]).toEqual([h.damage, h.splash, h.pen, h.blast]);
    expect(g.muzzles).toHaveLength(4);
    expect(g.ammo).toBeGreaterThan(900_000);
  });

  it('pours out a hundred rounds a second and shows their bursts a few at a time', () => {
    const c = armed(), p = osprey(), ev: CombatEvent[] = [];
    for (let t = 0; t < 180; t++) {
      c.update(1 / 60, p, at(p, X, gy, Z - 800, { gun: true }), true);
      ev.push(...c.takeEvents());
    }
    const fired = LOADOUTS[OSPREY_ID].gun!.ammo - c.gunAmmo, booms = ev.filter((e) => e.type === 'explosion');
    expect(fired).toBeGreaterThan(280);
    expect(booms.length).toBeGreaterThan(8);
    expect(booms.length).toBeLessThan(60);
    for (const b of booms) expect(b.type === 'explosion' && b.size).toBeGreaterThan(2);
  });

  it('never runs out of missiles', () => {
    const c = armed(), p = osprey();
    let n = 0;
    for (let t = 0; t < 600; t++) {
      c.update(1 / 60, p, at(p, X, gy, Z - 800, { missileHeld: true }), true);
      n += c.takeEvents().filter((e) => e.type === 'missileLaunch' && !e.enemy).length;
    }
    expect(n).toBeGreaterThan(45);
    expect(c.missilesLeft).toBe(8);
  });

  for (const match of [false, true]) {
    it(`locks another aircraft from almost 7 km ${match ? 'in a match' : 'in the open world'}, and not from beyond`, () => {
      const c = armed(match), p = osprey(X, gy + 1500, Z);
      const q = { id: 7, x: X, y: gy + 1500, z: Z - 6800, vx: 0, vy: 0, vz: 0, radius: 5, alive: true, air: true, vehicle: 'heavy' };
      (c.pilots as unknown[]).push(q);
      for (let t = 0; t < 90; t++) c.update(1 / 60, p, at(p, q.x, q.y, q.z), true);
      expect(c.lock.locked).toBe(true);
      q.z = Z - 7100;
      for (let t = 0; t < 30; t++) c.update(1 / 60, p, at(p, q.x, q.y, q.z), true);
      expect(c.lock.locked).toBe(false);
    });
  }

  it('locks a compound from over 6 km', () => {
    const site = compoundsNear(world, 0, 0, 40000)[0];
    const p = osprey(site.x, site.y + 1800, site.z + 6300);
    const c = armed();
    for (let t = 0; t < 240; t++) c.update(1 / 60, p, at(p, site.x, site.y + 2, site.z), true);
    expect(c.lock.locked).toBe(true);
  });

  it('moves its guns with its shape, keeping its ammunition', () => {
    const c = armed(), p = osprey();
    for (let t = 0; t < 30; t++) c.update(1 / 60, p, at(p, X, gy, Z - 800, { gun: true }), true);
    const left = c.gunAmmo, low = c.loadout.gun!.muzzles[0][1];
    c.remount('ground');
    expect(c.loadout.gun!.onTurret).toBe(true);
    expect(c.loadout.missile!.elev).toBeGreaterThan(10);
    expect(c.gunAmmo).toBe(left);
    c.remount('jet');
    expect(c.loadout.gun!.onTurret).toBeUndefined();
    expect(c.loadout.gun!.muzzles[0][1]).toBe(low);
  });

  it('is the only vehicle whose lock range a match leaves alone', () => {
    for (const id of Object.keys(VEHICLES)) {
      const m = LOADOUTS[id]?.missile;
      if (!m || m.guidance === 'saclos') continue;
      const r = matchLoadout(id, LOADOUTS[id]).missile!.lockRange;
      if (id === OSPREY_ID) expect(r).toBe(m.lockRange);
      else expect(r).toBeLessThanOrEqual(2000);
    }
  });
});
