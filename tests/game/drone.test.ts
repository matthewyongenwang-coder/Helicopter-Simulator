import { describe, expect, it } from 'vitest';
import { GROUND } from '../../src/data/vehicles';
import { LOADOUTS } from '../../src/data/weapons';
import { Combat, type CombatEvent, type CombatInput, type PilotTarget, type PlayerState } from '../../src/game/combat';
import { droneStick, flyDrone, newDrone, type DroneStick, type DroneWorld } from '../../src/game/drone';
import { newSolidHit } from '../../src/game/colliders';
import { Simulation } from '../../src/sim/simulation';
import { FlatEnvironment } from '../../src/sim/environment';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';
import { compoundsNear, PART_TYPES } from '../../src/world/compounds';

const spec = LOADOUTS.drone.missile!, D = spec.drone!;
const still = (): DroneStick => ({ x: 0, y: 0, z: 0, yaw: 0 });

/** Over flat ground, the truck at the origin. */
function flight(over: Partial<DroneWorld> = {}) {
  const m = { x: 0, y: 40, z: -10, dx: 0, dy: 0, dz: -1, speed: 0, age: 2 }, d = newDrone(0, spec.life);
  d.vy = 0;
  const w: DroneWorld = { truck: { x: 0, y: 1, z: 0, alive: true }, sight: () => true, surface: () => 0, solids: null, ...over };
  const fly = (seconds: number, stick: DroneStick) => {
    for (let t = 0; t < seconds; t += 1 / 120) { m.age += 1 / 120; flyDrone(m, d, spec, stick, w, 1 / 120, newSolidHit()); }
  };
  return { m, d, w, fly };
}

describe('an attack drone in the air', () => {
  it('flies where its pilot looks, faster in a dive, and hovers when let go', () => {
    const f = flight();
    f.fly(4, droneStick(spec, 0, 0, 1, 0, 0, still()));
    expect(f.m.speed).toBeCloseTo(spec.speed, 0);
    expect(f.m.z).toBeLessThan(-90);
    expect(f.m.y).toBeCloseTo(40, 0);
    const dive = droneStick(spec, 0, -1, 1, 0, 0, still());
    expect(Math.hypot(dive.x, dive.y, dive.z)).toBeGreaterThan(spec.speed + 8);
    expect(dive.y).toBeLessThan(-30);
    f.fly(4, still());
    expect(f.m.speed).toBeLessThan(0.5);
    expect(f.d.lost).toBeNull();
  });

  it('sidesteps, backs off level and climbs on the keys', () => {
    const right = droneStick(spec, Math.PI / 2, 0, 0, 1, 0, still());
    expect(right.z).toBeCloseTo(D.side, 5);
    const back = droneStick(spec, 0, -0.9, -1, 0, 0, still());
    expect(back.z).toBeCloseTo(D.side, 5);
    expect(back.y).toBeCloseTo(0, 5);
    expect(droneStick(spec, 0, 0, 0, 0, 1, still()).y).toBe(D.climb);
  });

  it('settles on the ground instead of going off', () => {
    const f = flight({ surface: () => 2 });
    f.m.y = 5;
    f.fly(3, { x: 0, y: -4, z: 0, yaw: 0 });
    expect(f.m.y).toBeCloseTo(2.35, 2);
    expect(f.d.lost).toBeNull();
  });

  it('falls when the battery is empty, out of radio range, or with its truck gone', () => {
    const flat = flight();
    flat.d.battery = 0.5;
    flat.fly(1.5, still());
    expect(flat.d.lost).toBe('battery');
    expect(flat.m.y).toBeLessThan(36);
    const far = flight();
    far.m.z = -D.reach + 20;
    far.fly(3, droneStick(spec, 0, 0, 1, 0, 0, still()));
    expect(far.d.lost).toBe('signal');
    const orphan = flight({ truck: { x: 0, y: 1, z: 0, alive: false } });
    orphan.fly(0.1, still());
    expect(orphan.d.lost).toBe('truck');
  });

  it('has a weaker picture behind a hill, but is not lost there', () => {
    const f = flight({ sight: () => false });
    f.fly(5, still());
    expect(f.d.signal).toBeLessThan(0.8);
    expect(f.d.signal).toBeGreaterThan(0.6);
    expect(f.d.lost).toBeNull();
  });
});

const world = new World(424242);
/** Open, fairly level ground well away from any compound. */
const field = (() => {
  for (let r = 3000; r < 30000; r += 211) for (let k = 0; k < 16; k++) {
    const x = Math.cos(k / 2.55) * r, z = Math.sin(k / 2.55) * r, y = world.height(x, z);
    if (y > 2 && [40, 80, 120, 160].every((d) => Math.abs(world.height(x, z - d) - y) < 3 && Math.abs(world.height(x + d, z) - y) < 3)) return { x, y, z };
  }
  throw new Error('no field');
})();
const none: CombatInput = { gun: false, missile: false, flares: false, ray: null };

function truck() {
  const combat = new Combat(world, { hit: () => {} }, rng(7));
  combat.home = { x: field.x + 50000, z: field.z };
  combat.arm('drone');
  const p: PlayerState = { x: field.x, y: field.y + 1.6, z: field.z, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 4, agl: 0, alive: true, fragility: 1 };
  const events: CombatEvent[] = [];
  const run = (s: number, input: Partial<CombatInput> = {}, each?: () => void) => {
    for (let t = 0; t < s; t += 1 / 60) {
      each?.();
      combat.update(1 / 60, p, { ...none, ...input }, true);
      events.push(...combat.takeEvents());
      input = {};
    }
  };
  return { combat, p, events, run };
}
const tank = (o: Partial<PilotTarget> = {}): PilotTarget => ({ id: 7, x: field.x, y: world.height(field.x, field.z - 120) + 1.4, z: field.z - 120, vx: 0, vy: 0, vz: 0, radius: 2.8, alive: true, vehicle: 'mbt', ...o });

describe('the drone truck', () => {
  it('launches one at a time, clear of the truck, and reloads for the next', () => {
    const { combat, run, events } = truck();
    expect(combat.missilesLeft).toBe(8);
    run(1.2, { missile: true });
    const m = combat.drone!;
    expect(m).not.toBeNull();
    expect(m.y).toBeGreaterThan(field.y + 6);
    expect(combat.missilesLeft).toBe(7);
    run(5, { missile: true });
    expect(combat.missilesLeft).toBe(7);
    expect(events.filter((e) => e.type === 'droneLaunch')).toHaveLength(1);
    combat.setOffDrone();
    expect(combat.drone).toBeNull();
    run(0.2, { missile: true });
    expect(combat.missilesLeft).toBe(6);
  });

  it('goes through a tank\u2019s roof in a dive, and not through its front armour along the ground', () => {
    const strike = (dive: boolean) => {
      const { combat, run } = truck(), t = tank();
      combat.pilots = [t];
      run(1, { missile: true });
      const m = combat.drone!, up = dive ? 60 : 0;
      Object.assign(m, { x: t.x, y: t.y + up, z: t.z + (dive ? 45 : 60) });
      const dx = t.x - m.x, dy = t.y - m.y, dz = t.z - m.z, l = Math.hypot(dx, dy, dz);
      run(6, {}, () => Object.assign(combat.droneStick, { x: (dx / l) * 40, y: (dy / l) * 40, z: (dz / l) * 40, yaw: 0 }));
      expect(combat.drone).toBeNull();
      expect(combat.pvpHits).toHaveLength(1);
      return combat.pvpHits[0];
    };
    expect(strike(true).pen).toBeGreaterThan(GROUND.mbt.armor.front);
    expect(strike(false).pen).toBeLessThan(GROUND.mbt.armor.front);
  });

  it('is brought down by an enemy player\u2019s fire beside it, and warns its pilot', () => {
    const { combat, run, events } = truck();
    run(2, { missile: true });
    const m = combat.drone!;
    combat.blastDrone(m.x + 60, m.y, m.z, 1);
    expect(combat.drone).toBe(m);
    combat.blastDrone(m.x + 3, m.y, m.z, 0.5);
    expect(combat.drone).toBeNull();
    run(0.1);
    expect(events.some((e) => e.type === 'droneLost' && e.why === 'shot')).toBe(true);
  });

  it('is what another player\u2019s gun ranges on', () => {
    const { combat, p, run, events } = truck();
    combat.arm('mbt');
    combat.trackRemoteMissile(5, 1, field.x, field.y + 14, field.z - 60, 0, 0, -1, 1, 2, false, { foe: true });
    const m = combat.missiles.find((o) => o.theirs)!, d = Math.hypot(m.x - p.x, m.y - p.y - 5, m.z - p.z);
    const ray = { ox: p.x, oy: p.y + 5, oz: p.z, dx: (m.x - p.x) / d, dy: (m.y - p.y - 5) / d, dz: (m.z - p.z) / d };
    run(0.2, { ray });
    run(0.1, { ray });
    expect(combat.aim.dist).toBeLessThan(d + 1);
    expect(events.some((e) => e.type === 'explosion')).toBe(false);
  });

  it('is shot down by an outpost\u2019s guns if it loiters in their sight, and wrecks what it dives into', () => {
    const site = compoundsNear(world, 0, 0, 30000).find((c) => c.parts.some((q) => PART_TYPES[q.kind].weapon === 'mg'))!;
    const at = (o: { x: number; y: number; z: number }) => {
      const t = truck();
      Object.assign(t.p, { x: site.x, z: site.z + 1500, y: Math.max(0, world.height(site.x, site.z + 1500)) + 1.6 });
      t.run(1, { missile: true });
      const m = t.combat.drone!;
      Object.assign(m, o);
      return { ...t, m };
    };
    const slow = at({ x: site.x, y: site.y + 45, z: site.z + 180 });
    slow.run(60);
    expect(slow.events.some((e) => e.type === 'droneLost' && e.why === 'shot')).toBe(true);
    const q = site.parts[0], quick = at({ x: q.x, y: q.y + 60, z: q.z });
    const whole = () => quick.combat.compounds.get(site.id)!.parts.reduce((n, o) => n + o.hp, 0);
    const before = whole();
    quick.run(4, {}, () => Object.assign(quick.combat.droneStick, { x: 0, y: -45, z: 0, yaw: 0 }));
    expect(quick.combat.drone).toBeNull();
    expect(whole()).toBeLessThan(before - 200);
  });

  it('stands on its brakes while its driver flies', () => {
    const sim = new Simulation(GROUND.drone, new FlatEnvironment(), { x: 0, y: 0, z: 0, heading: 0 });
    sim.run(2);
    sim.hold = true;
    sim.keyDown('KeyW');
    sim.run(4);
    expect(sim.body.tel.groundSpeed).toBeLessThan(0.1);
    sim.hold = false;
    sim.run(4);
    expect(sim.body.tel.groundSpeed).toBeGreaterThan(3);
  });
});
