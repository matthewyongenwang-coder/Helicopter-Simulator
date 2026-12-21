import { describe, expect, it } from 'vitest';
import { Combat, type CombatEvent, type CombatInput, type PlayerState } from '../../src/game/combat';
import { JETS } from '../../src/data/vehicles';
import { LOADOUTS } from '../../src/data/weapons';
import { FlatEnvironment } from '../../src/sim/environment';
import type { Jet } from '../../src/sim/jet';
import { Simulation } from '../../src/sim/simulation';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

const world = new World(424242);
// Over open ground well away from the origin's compounds is good enough: rounds meet the terrain.
const X = 9000, Z = 9000;
const gy = world.height(X - 1500, Z);

/** The gunship flying north at 85 m/s, level, 1300 m over the ground 1500 m to its left. */
function gunship(): PlayerState {
  return { x: X, y: gy + 1300, z: Z, vx: 0, vy: 0, vz: -85, qx: 0, qy: 0, qz: 0, qw: 1, radius: 8, agl: 1300, alive: true, fragility: 0.4 };
}

function setup() {
  const combat = new Combat(world, { hit: () => {} }, rng(5));
  combat.home = { x: X + 60000, z: Z };
  combat.arm('ac130');
  return combat;
}

const input = (gun: boolean, dx: number, dy: number, dz: number, p: PlayerState): CombatInput => {
  const l = Math.hypot(dx, dy, dz);
  return { gun, missile: false, flares: false, ray: { ox: p.x, oy: p.y, oz: p.z, dx: dx / l, dy: dy / l, dz: dz / l } };
};

describe('AC-130 gunship', () => {
  it('the howitzer puts a shell on the point under the sight, out of the left side', () => {
    const combat = setup();
    const p = gunship();
    const at = input(false, -1500, gy - p.y, 0, p);
    combat.update(1 / 60, p, at, true);
    const aim = { ...combat.aim };
    expect(aim.dist).toBeGreaterThan(1500);
    expect(combat.battery.bears).toBe(true);
    expect(combat.battery.tof).toBeGreaterThan(3);
    const all: CombatEvent[] = [];
    combat.update(1 / 60, p, input(true, -1500, gy - p.y, 0, p), true);
    all.push(...combat.takeEvents());
    expect(all.some((e) => e.type === 'batteryFire')).toBe(true);
    expect(combat.batteryAmmo[0]).toBe(LOADOUTS.ac130.battery![0].ammo - 1);
    for (let t = 0; t < 15; t += 1 / 60) {
      // The aircraft flies on; the shell carries its velocity and the fire control allowed for it.
      p.z += p.vz / 60;
      combat.update(1 / 60, p, input(false, -1500, gy - p.y, 0, p), true);
      all.push(...combat.takeEvents());
      if (all.some((e) => e.type === 'explosion')) break;
    }
    const boom = all.find((e) => e.type === 'explosion');
    expect(boom).toBeDefined();
    if (boom?.type !== 'explosion') return;
    expect(Math.hypot(boom.x - aim.x, boom.z - aim.z)).toBeLessThan(25);
    // A 105 mm shell's burst is the biggest the battery makes.
    expect(boom.size).toBeGreaterThan(2);
  });

  it('holds fire when the sight is off to the right, and steps through its guns', () => {
    const combat = setup();
    const p = gunship();
    combat.update(1 / 60, p, input(true, 1500, gy - p.y, 0, p), true);
    expect(combat.battery.bears).toBe(false);
    expect(combat.takeEvents().some((e) => e.type === 'batteryFire')).toBe(false);
    combat.update(1 / 60, p, { ...input(false, -1500, gy - p.y, 0, p), switchAmmo: true }, true);
    expect(combat.gunSel).toBe(1);
  });

  it('the warning system answers a missile with a salvo of flares and chaff by itself', () => {
    const combat = setup();
    const p = gunship();
    const f0 = combat.flaresLeft, c0 = combat.chaffLeft;
    combat.extraIncoming = 1;
    combat.update(1 / 60, p, input(false, -1500, gy - p.y, 0, p), true);
    expect(combat.autoSalvos).toBe(1);
    expect(f0 - combat.flaresLeft).toBe(LOADOUTS.ac130.salvo);
    expect(c0 - combat.chaffLeft).toBe(LOADOUTS.ac130.chaffSalvo);
    // The cascade keeps pouring out over the next moments.
    for (let t = 0; t < 1; t += 1 / 60) combat.update(1 / 60, p, input(false, -1500, gy - p.y, 0, p), true);
    expect(combat.flares.length).toBeGreaterThan(30);
    expect(combat.chaff.length).toBeGreaterThan(10);
    // The same missile does not set it off again.
    expect(combat.autoSalvos).toBe(1);
  });

  it('locks an area and flies the left-hand orbit round it', () => {
    const sim = new Simulation(JETS.ac130, new FlatEnvironment(), { x: 0, y: 1200, z: 0, heading: 0, airborne: true, speed: 90 });
    const j = sim.body as Jet;
    sim.run(1);
    expect(j.orbit.engage(j, 3000, 0, -2000)).toBe(true);
    sim.run(150);
    expect(j.destroyed).toBe(false);
    expect(j.orbit.phase).toBe('orbit');
    const d = Math.hypot(j.pos.x - 3000, j.pos.z + 2000);
    expect(Math.abs(d - JETS.ac130.gunship!.orbitRadius)).toBeLessThan(250);
    expect(Math.abs(j.pos.y - JETS.ac130.gunship!.orbitHeight)).toBeLessThan(150);
    // Banked left, round the point.
    expect(j.att.roll).toBeLessThan(-0.2);
  });
});
