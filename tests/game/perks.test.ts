import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '../../src/data/aircraft';
import { NO_PERKS, PERKS, perkEffects, perkLoadout, perksOf } from '../../src/data/perks';
import { VEHICLE_ORDER } from '../../src/data/vehicles';
import { ENEMY, LOADOUTS, matchLoadout } from '../../src/data/weapons';
import { Combat, type CombatEvent, type CombatInput, type PlayerState } from '../../src/game/combat';
import { FieldRepair, Resupply } from '../../src/game/resupply';
import type { Body } from '../../src/sim/body';
import { FlatEnvironment } from '../../src/sim/environment';
import { Simulation } from '../../src/sim/simulation';
import { compoundsNear, PART_TYPES, type CompoundSite } from '../../src/world/compounds';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

const world = new World(424242);
const site = compoundsNear(world, 0, 0, 30000).find((s) => s.parts.some((p) => PART_TYPES[p.kind].weapon === 'sam')) as CompoundSite;

function player(dist: number, alt: number): PlayerState {
  return { x: site.x, y: site.y + alt, z: site.z + dist, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 4, agl: alt, alive: true, fragility: 0.8 };
}

function run(combat: Combat, p: PlayerState, seconds: number, input: () => CombatInput): CombatEvent[] {
  const all: CombatEvent[] = [];
  for (let t = 0; t < seconds; t += 1 / 60) {
    combat.update(1 / 60, p, input(), true);
    all.push(...combat.takeEvents());
  }
  return all;
}

const quiet = (): CombatInput => ({ gun: false, missile: false, flares: false, ray: null });

describe('perk declarations', () => {
  it('every vehicle declares at least two named perks, each of which changes something', () => {
    const keys = new Set(Object.keys(NO_PERKS));
    for (const id of VEHICLE_ORDER) {
      const list = perksOf(id);
      expect(list.length, id).toBeGreaterThanOrEqual(2);
      for (const p of list) {
        expect(p.name.length, id).toBeGreaterThan(2);
        expect(p.text.length, id).toBeGreaterThan(10);
        const effects = Object.entries(p.effects);
        expect(effects.length, `${id}: ${p.name}`).toBeGreaterThan(0);
        for (const [k, v] of effects) {
          expect(keys.has(k), `${id}: ${k}`).toBe(true);
          expect(v, `${id}: ${k}`).not.toBe(NO_PERKS[k as keyof typeof NO_PERKS]);
        }
      }
    }
    // Nothing declared for a vehicle that does not exist.
    for (const id of Object.keys(PERKS)) expect(VEHICLE_ORDER).toContain(id);
  });

  it('no two vehicles share the same pair of perks', () => {
    const sets = VEHICLE_ORDER.map((id) => perksOf(id).map((p) => p.name).sort().join('|'));
    expect(new Set(sets).size).toBe(sets.length);
  });

  it('the Nightjar is the hardest helicopter to lock', () => {
    const e = perkEffects('medium');
    expect(e.seekerRange).toBeLessThan(1);
    expect(e.seekerTime).toBeGreaterThan(1);
    for (const id of ['scout', 'utility', 'heavy', 'attack', 'gunship', 'rescue']) {
      expect(perkEffects(id).seekerRange).toBeGreaterThan(e.seekerRange);
    }
  });

  it('an unknown vehicle has no perks', () => {
    expect(perkEffects('nope')).toBe(NO_PERKS);
    expect(perkEffects(undefined)).toBe(NO_PERKS);
    expect(perksOf('nope')).toEqual([]);
  });

  it("apply to the vehicle's own weapons, on top of the match rules", () => {
    expect(perkLoadout('attack', LOADOUTS.attack).missile!.lockTime).toBeCloseTo(LOADOUTS.attack.missile!.lockTime * 0.6);
    expect(perkLoadout('gunship', matchLoadout('gunship', LOADOUTS.gunship)).missile!.lockRange).toBeCloseTo(1500 * 1.25);
    expect(perkLoadout('ifv', LOADOUTS.ifv).missile!.reload).toBeLessThan(LOADOUTS.ifv.missile!.reload);
    expect(perkLoadout('spaa', LOADOUTS.spaa).gun!.lead).toBeGreaterThan(LOADOUTS.spaa.gun!.lead!);
    const arty = perkLoadout('rocket', LOADOUTS.rocket).artillery!;
    expect(arty.rocket.spread).toBeCloseTo(LOADOUTS.rocket.artillery!.rocket.spread / 2);
    // A vehicle without that perk keeps its loadout's numbers.
    expect(perkLoadout('scout', LOADOUTS.scout).missile).toEqual(LOADOUTS.scout.missile);
    // The source tables are never changed.
    expect(LOADOUTS.attack.missile!.lockTime).toBe(0.7);
  });
});

describe('perks in combat', () => {
  /** A Shrike (5 km seeker) looking at another pilot `dist` metres ahead, in `vehicle`. */
  function duel(dist: number, vehicle: string | undefined) {
    const combat = new Combat(world, { hit: () => {} }, rng(7));
    combat.home = { x: site.x + 50000, z: site.z };
    combat.arm('attack');
    const p = player(9000, 300);
    const other = { id: 7, x: p.x, y: p.y + 10, z: p.z - dist, vx: 0, vy: 0, vz: 0, radius: 3.5, alive: true, air: true, vehicle };
    combat.pilots = [other];
    const d = Math.hypot(0, 7, -dist);
    const ray = { ox: p.x, oy: p.y + 3, oz: p.z, dx: 0, dy: 7 / d, dz: -dist / d };
    return { combat, p, ray };
  }

  /** Seconds to lock, or Infinity. */
  function timeToLock(dist: number, vehicle: string | undefined): number {
    const { combat, p, ray } = duel(dist, vehicle);
    for (let t = 0; t < 4; t += 1 / 60) {
      combat.update(1 / 60, p, { gun: false, missile: false, flares: false, ray }, true);
      if (combat.lock.locked) return t;
    }
    return Infinity;
  }

  it("other players' seekers lock the Nightjar only from closer in", () => {
    // 4 km: inside the Shrike's 5 km reach, outside 60% of it.
    expect(timeToLock(4000, 'attack')).toBeLessThan(2);
    expect(timeToLock(4000, 'scout')).toBeLessThan(2);
    expect(timeToLock(4000, 'medium')).toBe(Infinity);
    expect(timeToLock(2500, 'medium')).toBeLessThan(2);
  });

  it('and take longer to lock it', () => {
    const plain = timeToLock(600, 'scout'), stealthy = timeToLock(600, 'medium');
    expect(stealthy / plain).toBeGreaterThan(1.3);
    expect(stealthy / plain).toBeLessThan(1.5);
  });

  function samLaunches(vehicle: string, dist: number, alt: number): boolean {
    const combat = new Combat(world, { hit: () => {} }, rng(7));
    combat.home = { x: site.x + 50000, z: site.z };
    combat.arm(vehicle);
    return run(combat, player(dist, alt), 20, quiet).some((e) => e.type === 'missileLaunch' && e.enemy);
  }

  it('SAM sites cannot see the Nightjar flying low, or lock it from as far', () => {
    // 25 m up: high enough for the SAM radar to see anyone else.
    expect(25).toBeGreaterThan(ENEMY.sam.minAgl);
    expect(samLaunches('attack', 900, 25)).toBe(true);
    expect(samLaunches('medium', 900, 25)).toBe(false);
    // 2.4 km out at height: inside the SAM's reach, outside 60% of it.
    expect(samLaunches('attack', 2400, 150)).toBe(true);
    expect(samLaunches('medium', 2400, 150)).toBe(false);
    expect(samLaunches('medium', 900, 150)).toBe(true);
  });

  it("small vehicles are fired on from closer in by the compound's guns", () => {
    const fired = (vehicle: string, dist: number) => {
      const combat = new Combat(world, { hit: () => {} }, rng(7));
      combat.home = { x: site.x + 50000, z: site.z };
      combat.arm(vehicle);
      // Low, so the SAM stays quiet and only the guns are in play.
      return run(combat, player(dist, 10), 10, quiet).some((e) => e.type === 'enemyFire');
    };
    // Just inside the longest-reaching gun the compound has.
    const guns = site.parts.map((q) => PART_TYPES[q.kind].weapon).filter((w): w is 'mg' | 'aaa' => w === 'mg' || w === 'aaa');
    const reach = Math.max(...guns.map((w) => ENEMY[w].range)) * 0.85;
    expect(fired('attack', reach)).toBe(true);
    expect(fired('scout', reach)).toBe(false);
  });

  it('armour takes less from a SAM, and redundant systems lose the tail rotor less often', () => {
    const taken = (vehicle: string) => {
      const hits: { a: number; c: number }[] = [];
      const combat = new Combat(world, { hit: (a, r, c) => { if (r.includes('surface-to-air')) hits.push({ a, c }); } }, rng(7));
      combat.home = { x: site.x + 50000, z: site.z };
      combat.arm(vehicle);
      run(combat, player(1200, 150), 25, quiet);
      return hits;
    };
    const plain = taken('scout'), tub = taken('attack'), atlas = taken('heavy');
    expect(plain.length && tub.length && atlas.length).toBeGreaterThan(0);
    expect(Math.max(...tub.map((h) => h.a))).toBeLessThan(Math.max(...plain.map((h) => h.a)));
    expect(Math.max(...atlas.map((h) => h.c))).toBeLessThan(Math.max(...plain.map((h) => h.c)) * 0.5);
  });
});

describe('perks off the battlefield', () => {
  function body(health: number): Body {
    const b = { health, destroyed: false, repair(n: number) { b.health = Math.min(1, b.health + n); } };
    return b as unknown as Body;
  }

  it('field repair waits for a quiet spell, then patches up to its cap', () => {
    const b = body(0.2), f = new FieldRepair(), perk = perkEffects('rescue');
    const step = (s: number) => { for (let t = 0; t < s; t += 0.1) f.update(0.1, b, perk); };
    step(perk.fieldRepairDelay - 1);
    expect(b.health).toBe(0.2);
    step(3);
    expect(b.health).toBeGreaterThan(0.2);
    // A hit starts the wait again.
    b.health -= 0.05;
    const after = b.health;
    step(perk.fieldRepairDelay - 1);
    expect(b.health).toBe(after);
    step(60);
    expect(b.health).toBeCloseTo(perk.fieldRepairTo, 6);
  });

  it('vehicles without it do not repair themselves', () => {
    const b = body(0.2), f = new FieldRepair();
    for (let t = 0; t < 60; t += 0.1) f.update(0.1, b, perkEffects('attack'));
    expect(b.health).toBe(0.2);
  });

  it('a faster crew turns the vehicle around sooner at a supply point', () => {
    const healed = (resupply: number) => {
      const sim = new Simulation(AIRCRAFT.attack, new FlatEnvironment(), { x: 0, y: 0, z: 0, airborne: false });
      const combat = new Combat(world, { hit: () => {} }, rng(3));
      combat.arm('attack');
      combat.perk = { ...NO_PERKS, resupply };
      sim.heli.health = 0.3;
      const supply = new Resupply(world);
      supply.setHome(0, 0, 0, 0);
      for (let t = 0; t < 4; t += 1 / 30) {
        sim.run(1 / 30);
        supply.update(1 / 30, sim.heli, combat);
      }
      return sim.heli.health - 0.3;
    };
    const base = healed(1);
    expect(base).toBeGreaterThan(0);
    expect(healed(2) / base).toBeGreaterThan(1.6);
  });
});
