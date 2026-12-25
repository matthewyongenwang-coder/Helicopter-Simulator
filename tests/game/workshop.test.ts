import { describe, expect, it } from 'vitest';
import { AID } from '../../src/data/arms';
import { GROUND, VEHICLES, kindOf, type VehicleSpec } from '../../src/data/vehicles';
import { LOADOUTS } from '../../src/data/weapons';
import type { Helper } from '../../src/game/aid';
import { Combat } from '../../src/game/combat';
import { Workshop, type WorkshopScene } from '../../src/game/workshop';
import { FlatEnvironment } from '../../src/sim/environment';
import { Simulation } from '../../src/sim/simulation';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

const world = new World(424242);
const env = new FlatEnvironment();

/** A vehicle standing on flat ground, knocked about and empty. */
function rig(id: string, x = 0) {
  const data = VEHICLES[id];
  const sim = new Simulation(data, env, { x, y: 0, z: 0, heading: 0 });
  sim.run(2);
  const combat = new Combat(world, { hit: () => {} }, rng(3));
  combat.arm(id);
  sim.body.health = 0.4;
  sim.body.fuel = sim.body.fuelLimit() * 0.2;
  combat.gunAmmo = 0;
  combat.missilesLeft = 0;
  combat.shellsLeft = combat.shellsLeft.map(() => 0);
  return { data, sim, combat };
}
const truck = (o: Partial<Helper> = {}): Helper => ({ name: 'Sam', vehicle: 'repair', team: 0, destroyed: false, x: 9, y: 1.4, z: 0, vx: 0, vy: 0, vz: 0, ...o });
function work(id: string, seconds: number, o: Partial<WorkshopScene> = {}) {
  const r = rig(id), w = new Workshop();
  const s: WorkshopScene = { me: r.sim.body, spec: r.data, team: 0, combat: r.combat, mates: [truck()], parked: [], served: false, ...o };
  for (let t = 0; t < seconds; t += 0.05) w.update(0.05, s);
  return { ...r, w, s };
}

describe('the repair truck', () => {
  it('is the one ground vehicle with a workshop', () => {
    expect(Object.values(GROUND).filter((g) => g.workshop).map((g) => g.id)).toEqual(['repair']);
  });

  it.each(['mbt', 'ifv', 'humvee', 'attack', 'f16'])('mends, refuels and rearms a %s that stops beside it', (id) => {
    const a = work(id, AID.calm + 5);
    expect(a.sim.body.health).toBeGreaterThan(0.45);
    expect(a.sim.body.health).toBeLessThan(0.8);
    expect(a.w.text).toMatch(/^Sam's repair truck: repairs \d+%/);
    expect(a.w.weld.on).toBe(true);
    const b = work(id, 90);
    expect(b.sim.body.health).toBe(1);
    expect(b.sim.body.fuel).toBeCloseTo(b.sim.body.fuelLimit(), 1);
    expect(b.combat.fullyArmed).toBe(true);
    expect(b.w.text).toBeNull();
    expect(b.w.weld.on).toBe(false);
  });

  it('not from an enemy, a wreck, a truck on the move or one too far off; not someone on foot, nor another truck, nor twice at a supply point', () => {
    const half = VEHICLES.mbt.body.length / 2, reach = GROUND.repair.workshop!.reach;
    const none: [string, Partial<WorkshopScene>][] = [
      ['enemy', { mates: [truck({ team: 1 })] }], ['wreck', { mates: [truck({ destroyed: true })] }], ['moving', { mates: [truck({ vx: 6 })] }],
      ['far', { mates: [truck({ x: half + reach + 2 })] }], ['another vehicle', { mates: [truck({ vehicle: 'ifv' })] }], ['no side', { mates: null }], ['at a depot', { served: true }],
    ];
    for (const [why, o] of none) expect(work('mbt', 12, o).sim.body.health, why).toBe(0.4);
    expect(work('mbt', 12, { mates: [truck({ x: half + reach - 1 })] }).sim.body.health).toBeGreaterThan(0.4);
    expect(work('repair', 12).sim.body.health).toBe(0.4);
  });

  it('waits until the shooting stops', () => {
    const r = rig('mbt'), w = new Workshop();
    const s: WorkshopScene = { me: r.sim.body, spec: r.data, team: 0, combat: r.combat, mates: [truck()], parked: [], served: false };
    for (let t = 0; t < 20; t += 0.05) {
      const was = r.sim.body.health;
      if (Math.round(t / 0.05) % 40 === 0) r.sim.body.health -= 0.001;
      const hit = r.sim.body.health;
      w.update(0.05, s);
      if (t > 1) expect(r.sim.body.health, String(t)).toBeLessThanOrEqual(Math.max(was, hit));
    }
  });

  it('left standing by its own driver it serves them too, and its driver mends what they left beside it', () => {
    const shop = rig('repair', 9);
    const a = work('mbt', 90, { mates: null, parked: [{ data: VEHICLES.repair, sim: shop.sim, arms: shop.combat.stow() }] });
    expect(a.sim.body.health).toBe(1);
    expect(a.combat.fullyArmed).toBe(true);

    const tank = rig('mbt', 9), arms = tank.combat.stow() as { state: { shellsLeft: number[] } };
    const mine = rig('repair'), w = new Workshop();
    mine.combat.gunAmmo = 123;
    const s: WorkshopScene = { me: mine.sim.body, spec: VEHICLES.repair as VehicleSpec, team: 0, combat: mine.combat, mates: null, parked: [{ data: VEHICLES.mbt, sim: tank.sim, arms }], served: false };
    for (let t = 0; t < 4; t += 0.05) w.update(0.05, s);
    expect(w.text).toMatch(/^Servicing the .*: \d+%/);
    for (let t = 0; t < 90; t += 0.05) w.update(0.05, s);
    expect(tank.sim.body.health).toBe(1);
    expect(arms.state.shellsLeft).toEqual(LOADOUTS.mbt.cannon!.shells.map((q) => q.ammo));
    // Its own racks are as they were.
    expect(mine.combat.gunAmmo).toBe(123);
    expect(mine.combat.loadout.gun!.name).toBe(LOADOUTS.repair.gun!.name);
    expect(w.text).toBeNull();
  });

  it('tells its driver about a team mate it is mending', () => {
    const w = new Workshop(), r = rig('repair');
    const s: WorkshopScene = { me: r.sim.body, spec: r.data, team: 0, combat: r.combat, mates: [truck({ vehicle: 'mbt', health: 0.5, x: 10 })], parked: [], served: false };
    for (let t = 0; t < 2; t += 0.05) w.update(0.05, s);
    expect(w.text).toBe(`Repairing Sam's ${VEHICLES.mbt.name}`);
    expect(kindOf(VEHICLES.repair)).toBe('ground');
  });

  it.each(['repair', 'humvee', 'samtruck'])('a %s stands where it was stopped, on a slope too', (id) => {
    const hill = new FlatEnvironment(), slope = Math.tan((5 * Math.PI) / 180), flat = hill.surface.bind(hill);
    hill.surface = (x, z, y, out) => {
      flat(x, z, y, out);
      out.height = z * slope;
      out.ny = Math.cos(Math.atan(slope));
      out.nz = -Math.sin(Math.atan(slope));
      out.nx = 0;
      return out;
    };
    const sim = new Simulation(VEHICLES[id], hill, { x: 0, y: 0, z: 0, heading: 0 });
    sim.run(3);
    const z = sim.body.pos.z;
    sim.run(10);
    expect(Math.abs(sim.body.pos.z - z)).toBeLessThan(1);
    expect(sim.body.vel.len()).toBeLessThan(0.12);
  });
});
