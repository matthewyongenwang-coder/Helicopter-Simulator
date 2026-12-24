import { ARMS, type HandArm } from '../../src/data/arms';
import { describe, expect, it } from 'vitest';
import { FIRE, GARRISON, NAV, SQUAD } from '../../src/data/squads';
import { Combat, Owner, type CombatEvent, type CombatInput, type PlayerState } from '../../src/game/combat';
import { newSolidHit, type SolidHit } from '../../src/game/colliders';
import { Garrisons } from '../../src/game/garrisons';
import { count, SquadFight } from '../../src/game/squadFight';
import { SquadNav } from '../../src/game/squadNav';
import { SquadSim, type Squad } from '../../src/game/squads';
import { compoundsNear, localToWorld } from '../../src/world/compounds';
import type { NavTile } from '../../src/world/navTile';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';
import { squadWorld } from './navHelp';

const N = NAV.tileCells, Y = 10;
const IDLE: CombatInput = { gun: false, missile: false, flares: false, ray: null };

/** A wall along x at z = `z`, `top` metres above the ground, that stops everything. */
function wall(z: number, top: number): Combat['solids'] {
  return {
    test(ax, ay, az, bx, by, bz, out: SolidHit) {
      if ((az - z) * (bz - z) >= 0) return false;
      const t = (z - az) / (bz - az), y = ay + (by - ay) * t;
      if (y > Y + top) return false;
      Object.assign(out, newSolidHit(), { t, x: ax + (bx - ax) * t, y, z, nx: 0, ny: 0, nz: Math.sign(az - z) });
      return true;
    },
    hit() {},
  };
}

/** Flat, open ground, the player far off unless moved. */
function field(seed = 1, vehicle = 'attack') {
  const world = { seed, arena: {}, sample: () => Y } as unknown as World;
  const hits: { amount: number; reason: string }[] = [];
  const combat = new Combat(world, { hit: (amount, reason) => hits.push({ amount, reason }) }, rng(seed));
  combat.arm(vehicle);
  const nav = new SquadNav((tx, tz, done) => done({ tx, tz, y: new Float32Array(N * N).fill(Y), open: new Uint8Array(N * N).fill(1), boxes: new Float32Array(0) } satisfies NavTile));
  const sim = new SquadSim(nav, () => Y);
  const fight = new SquadFight(sim, combat, rng(seed + 99));
  combat.troops = fight;
  const p: PlayerState = { x: 9000, y: Y + 60, z: 9000, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 4, agl: 60, alive: true, fragility: 1 };
  const events: CombatEvent[] = [];
  const run = (seconds: number, until?: () => boolean, input: () => CombatInput = () => IDLE) => {
    let t = 0;
    for (; t < seconds && !until?.(); t += 1 / 60) {
      combat.update(1 / 60, p, input(), true);
      sim.update(1 / 60);
      events.push(...combat.takeEvents());
    }
    return t;
  };
  return { combat, sim, fight, p, hits, events, run };
}

/** One of the player's rounds, 60 m short of a soldier and heading for their chest. */
function fire(combat: Combat, q: Squad, k: number, high = 1) {
  const m = q.soldiers[k];
  combat.bullets.push({ x: m.x, y: m.y + high, z: m.z + 60, vx: 0, vy: 0, vz: -900, life: 2, owner: Owner.Player, damage: 7, splash: 0, tracer: false, nearMissed: true });
}

describe('shooting at soldiers', () => {
  it('a round puts down the soldier it hits, and nobody else', () => {
    const f = field(), q = f.sim.add(1, 0, 0, 0);
    // Soldier 2 has nobody in front of them from this side.
    const k = q.soldiers.reduce((b, m, i) => (m.z > q.soldiers[b].z ? i : b), 0);
    fire(f.combat, q, k);
    f.run(0.3);
    expect(q.alive).toBe(((1 << SQUAD.size) - 1) & ~(1 << k));
    expect(f.sim.fallen).toHaveLength(1);
    expect(f.events.filter((e) => e.type === 'hitConfirm' && e.kill)).toHaveLength(1);
  });

  it('a rifle needs two hits to the body, or one to the head; the marksman one', () => {
    const shots = (a: HandArm, high: number) => {
      const f = field(), q = f.sim.add(1, 0, 0, 0), k = q.soldiers.reduce((b, m, i) => (m.z > q.soldiers[b].z ? i : b), 0);
      for (let n = 1; n <= 6; n++) {
        const m = q.soldiers[k];
        f.combat.bullets.push({ x: m.x, y: m.y + high, z: m.z + 60, vx: 0, vy: 0, vz: -900, life: 2, owner: Owner.Player, damage: a.damage, flesh: a.flesh, reach: a.reach, splash: 0, tracer: false, nearMissed: true });
        f.run(0.2);
        if (!(q.alive & (1 << k))) return n;
      }
      return Infinity;
    };
    expect(shots(ARMS.carbine, 1.1)).toBe(2);
    expect(shots(ARMS.carbine, 1.66)).toBe(1);
    expect(shots(ARMS.marksman, 1.1)).toBe(1);
    expect(shots(ARMS.pistol, 1.1)).toBe(3);
  });

  it('a round over their heads misses', () => {
    const f = field(), q = f.sim.add(1, 0, 0, 0);
    for (let k = 0; k < SQUAD.size; k++) fire(f.combat, q, k, 2.3);
    f.run(0.3);
    expect(count(q.alive)).toBe(SQUAD.size);
  });

  it('your own fire never hurts friendly squads', () => {
    const f = field(), q = f.sim.add(0, 0, 0, 0);
    for (let k = 0; k < SQUAD.size; k++) fire(f.combat, q, k);
    f.run(0.3);
    f.combat.blast(0, Y + 1, 0, 2600, 34, true);
    expect(count(q.alive)).toBe(SQUAD.size);
  });

  it('a blast takes everyone in the open near it, and the squad is gone', () => {
    const f = field(), q = f.sim.add(1, 0, 0, 0);
    f.combat.blast(0, Y + 0.5, 3, 2100, 24, true);
    expect(q.alive).toBe(0);
    f.run(0.1);
    expect(f.sim.squads).toHaveLength(0);
    expect(f.sim.fallen).toHaveLength(SQUAD.size);
    expect(f.events.filter((e) => e.type === 'soldierDown' && e.last)).toHaveLength(1);
    f.run(FIRE.bodyTime + 1);
    expect(f.sim.fallen).toHaveLength(0);
  });

  it('a small burst only takes those beside it', () => {
    const f = field(), q = f.sim.add(1, 0, 0, 0), m = q.soldiers[0];
    // A 30 mm round landing a metre away.
    f.combat.blast(m.x + 1, Y, m.z, 16 * 0.35, 3, true);
    expect(count(q.alive)).toBe(SQUAD.size - 1);
  });

  it('a wall shelters them from a blast; the same blast on their side does not spare them', () => {
    const f = field(), q = f.sim.add(1, 0, 0, 0);
    f.combat.solids = wall(8, 5);
    f.combat.blast(0, Y + 0.5, 9, 2100, 24, true);
    expect(count(q.alive)).toBe(SQUAD.size);
    f.combat.blast(0, Y + 0.5, 7, 2100, 24, true);
    expect(q.alive).toBe(0);
  });

  it('missiles do not lock on to soldiers', () => {
    const f = field(), q = f.sim.add(1, 0, 0, 0);
    f.p.x = 0; f.p.z = 600;
    const d = Math.hypot(600, 60);
    f.run(4, undefined, () => ({ ...IDLE, ray: { ox: 0, oy: Y + 60, oz: 600, dx: 0, dy: -60 / d, dz: -600 / d } }));
    expect(q.alive).not.toBe(0);
    expect(f.combat.lock.locked).toBe(false);
    expect(f.combat.lock.progress).toBe(0);
  });
});

describe('soldiers shooting', () => {
  it('rifles hit a hovering helicopter in range, at rifle damage', () => {
    const f = field();
    f.sim.add(1, 0, 0, 0);
    f.p.x = 0; f.p.z = 200;
    f.run(20);
    expect(f.hits.length).toBeGreaterThan(5);
    for (const h of f.hits) expect([FIRE.rifle.damage, FIRE.by.marksman.damage].some((d) => Math.abs(h.amount - d) < 1e-6)).toBe(true);
    // One squad is a nuisance, not a death sentence: a hover in plain view lasts well over half a minute.
    expect(f.hits.reduce((a, h) => a + h.amount, 0)).toBeLessThan(0.7);
  });

  it('hold their fire out of range, behind a wall, and at their own side', () => {
    for (const [z, team, screen] of [[FIRE.rifle.range + 60, 1, false], [200, 1, true], [200, 0, false]] as const) {
      const f = field();
      f.sim.add(team, 0, 0, 0);
      if (screen) f.combat.solids = wall(12, 500);
      f.p.x = 0; f.p.z = z;
      f.run(10);
      expect(f.events.some((e) => e.type === 'enemyFire'), `at ${z}`).toBe(false);
    }
  });

  it('the launcher fires at ground vehicles only, once every reload, and does harm', () => {
    const f = field(1, 'apc');
    f.sim.add(1, 0, 0, 0);
    Object.assign(f.p, { x: 0, y: Y + 1.2, z: 150, agl: 0, ground: true, armor: 10, radius: 3 });
    f.run(40);
    const rockets = f.events.filter((e) => e.type === 'rocketFire').length;
    expect(rockets).toBeGreaterThanOrEqual(3);
    expect(rockets).toBeLessThanOrEqual(4);
    expect(f.events.some((e) => e.type === 'enemyFire')).toBe(false);
    expect(f.hits.length).toBeGreaterThan(0);
    for (const h of f.hits) expect(h.amount).toBeCloseTo(FIRE.launcher.damage, 6);
  });

  it('a rocket glances off armour it cannot get through', () => {
    const f = field(1, 'apc');
    f.sim.add(1, 0, 0, 0);
    Object.assign(f.p, { x: 0, y: Y + 1.2, z: 100, agl: 0, ground: true, armor: 10, radius: 3, armorFrom: () => 650 });
    f.run(30);
    expect(f.events.some((e) => e.type === 'rocketFire')).toBe(true);
    expect(f.hits).toHaveLength(0);
  });
});

describe('squad against squad', () => {
  it('two equal squads fight for 30 to 90 seconds, and either may win', () => {
    const times: number[] = [], won = [0, 0];
    for (let seed = 1; seed <= 60; seed++) {
      const f = field(seed), a = f.sim.add(0, 0, 0, 0), b = f.sim.add(1, 0, 120, 0);
      times.push(f.run(400, () => !a.alive || !b.alive));
      won[a.alive ? 0 : 1]++;
    }
    times.sort((x, y) => x - y);
    const mean = times.reduce((x, y) => x + y, 0) / times.length;
    expect(mean).toBeGreaterThan(40);
    expect(mean).toBeLessThan(80);
    // Nine fights in ten fall inside the range the plan asks for.
    expect(times.filter((t) => t >= 30 && t <= 90).length / times.length).toBeGreaterThanOrEqual(0.9);
    expect(Math.min(...won)).toBeGreaterThan(12);
  });

  it('the rounds they show hurt nobody, a player in the way included', () => {
    const f = field();
    Object.assign(f.p, { x: 0, y: Y + 2, z: 0, agl: 2 });
    const round = (show: boolean) => f.combat.bullets.push({ x: 0, y: Y + 2, z: 40, vx: 0, vy: 0, vz: -880, life: 1, owner: Owner.Rifle, damage: 0.004, splash: 0, tracer: true, nearMissed: true, team: 1, pen: 7, show });
    round(true);
    f.run(0.2);
    expect(f.hits).toHaveLength(0);
    round(false);
    f.run(0.2);
    expect(f.hits).toHaveLength(1);
  });

  it('do not see each other through a wall', () => {
    const f = field(), a = f.sim.add(0, 0, 0, 0), b = f.sim.add(1, 0, 120, 0);
    f.combat.solids = wall(60, 4);
    f.run(60);
    expect(count(a.alive) + count(b.alive)).toBe(12);
  });

  it('a squad on the way somewhere stops to fight, in line, and walks on when it has won', () => {
    const f = field(3), a = f.sim.add(0, 0, 0, 0);
    f.sim.order(a.id, 0, -260);
    f.run(20);
    expect(a.state).toBe('move');
    const b = f.sim.add(1, 0, a.z - 200, 0);
    b.alive = 1;
    f.run(5);
    expect(a.state).toBe('hold');
    // Drawn up across the way to the enemy: wide, not deep.
    const xs = a.soldiers.map((m) => m.x), zs = a.soldiers.map((m) => m.z);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(2 * (Math.max(...zs) - Math.min(...zs)));
    f.run(120, () => !b.alive);
    expect(b.alive).toBe(0);
    f.run(120, () => a.state === 'move');
    f.run(200, () => a.state === 'hold');
    expect(a.z).toBeCloseTo(-260, 1);
  });

  it('told to run, a squad runs on through fire', () => {
    const f = field(), a = f.sim.add(0, 0, 0, 0);
    f.sim.add(1, 0, 120, 0);
    f.run(1.5);
    f.sim.order(a.id, 0, -300, true);
    f.run(5);
    expect(a.state).toBe('move');
    expect(a.z).toBeLessThan(-12);
  });
});

describe('garrisons', () => {
  const world = new World(1000);
  const site = compoundsNear(world, 0, 0, 16000)[0];
  const setup = () => {
    const { sim } = squadWorld(world);
    const combat = new Combat(world, { hit() {} }, rng(5));
    combat.home = { x: site.x + 50000, z: site.z };
    combat.arm('attack');
    combat.troops = new SquadFight(sim, combat, rng(6));
    const guard = new Garrisons(sim, combat);
    const p: PlayerState = { x: site.x, y: site.y + 900, z: site.z + 1500, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 4, agl: 900, alive: true, fragility: 1 };
    const step = (n = 60) => {
      for (let k = 0; k < n; k++) {
        combat.update(1 / 60, p, IDLE, true);
        guard.update(1 / 60, p.x, p.z);
        sim.update(1 / 60);
      }
    };
    return { sim, combat, guard, p, step };
  };

  it('stand to as the player comes near, keep their losses, and are fresh once the compound is rebuilt', () => {
    const { sim, combat, guard, p, step } = setup();
    step();
    const squadsAt = (half: number) => (half >= GARRISON.largeHalf ? 2 : 1);
    const want = combat.active.filter((c) => c.dist < GARRISON.near).reduce((n, c) => n + squadsAt(c.site.half), 0);
    expect(want).toBeGreaterThan(0);
    expect(sim.squads).toHaveLength(want);
    expect(sim.squads.every((q) => q.team === 1)).toBe(true);
    sim.kill(sim.squads[0], 0, 0, 0);
    p.x += 60000;
    step();
    expect(sim.squads.some((q) => Math.hypot(q.x - site.x, q.z - site.z) < 5000)).toBe(false);
    p.x = site.x;
    step();
    expect(sim.squads).toHaveLength(want);
    expect(sim.squads.reduce((n, q) => n + count(q.alive), 0)).toBe(want * SQUAD.size - 1);
    for (const q of sim.squads) q.alive = 0;
    step();
    expect(sim.squads).toHaveLength(0);
    const c = combat.compounds.get(site.id)!;
    combat.destroyCompound(c);
    guard.rebuilt(site.id);
    combat.respawnCompound(c);
    step();
    expect(sim.squads).toHaveLength(squadsAt(site.half));
  });

  it('a ruin nobody defended stays empty', () => {
    const { sim, combat, step, p } = setup();
    p.z += GARRISON.near;
    step(2);
    combat.destroyCompound(combat.compounds.get(site.id)!);
    p.z -= GARRISON.near;
    step();
    expect(sim.squads.some((q) => Math.hypot(q.x - site.x, q.z - site.z) < 150)).toBe(false);
  });

  it('a squad with nowhere to stand keeps its strength for later', () => {
    const { sim, p, step } = setup();
    const real = sim.nav.open.bind(sim.nav);
    sim.nav.open = (i, j) => (real(i, j) < 0 ? -1 : 0);
    step();
    expect(sim.squads).toHaveLength(0);
    p.x += 60000;
    step();
    sim.nav.open = real;
    p.x = site.x;
    step();
    const here = sim.squads.filter((q) => Math.hypot(q.x - site.x, q.z - site.z) < site.half * 2 + 40);
    expect(here.length).toBeGreaterThanOrEqual(site.half >= GARRISON.largeHalf ? 2 : 1);
    expect(here.every((q) => count(q.alive) === SQUAD.size)).toBe(true);
  });

  it('the compound wall shelters a soldier behind it from level fire, not from above', () => {
    const { sim, combat, p, step } = setup();
    p.x += 6000;
    step(2);
    // Behind the back wall (the side away from the gate), shot at from outside.
    const at = (z: number) => localToWorld(site.x, site.z, site.yaw, site.half * 0.35, z);
    const [x, z] = at(-(site.half - 3)), [ox, oz] = at(-(site.half + 57));
    p.x = site.x + 900;
    combat.active = [combat.compounds.get(site.id) ?? combat.active[0]];
    // `h` metres above them, or level: from outside the wall, or `inside` it with the wall behind the muzzle.
    const shoot = (h: number, inside = false) => {
      const q = sim.add(1, x, z, 0), m = q.soldiers[0];
      m.x = x; m.z = z; m.y = world.height(x, z);
      const [ix, iz] = at(-(site.half - 3));
      if (inside) [m.x, m.z] = at(-(site.half - 12));
      const fx = inside ? ix : h ? x : ox, fy = m.y + 1 + h, fz = inside ? iz : h ? z + 1 : oz;
      const dx = m.x - fx, dy = m.y + 1 - fy, dz = m.z - fz, d = Math.hypot(dx, dy, dz);
      combat.bullets.push({ x: fx, y: fy, z: fz, vx: (dx / d) * 900, vy: (dy / d) * 900, vz: (dz / d) * 900, life: 2, owner: Owner.Player, damage: 7, splash: 0, tracer: false, nearMissed: true });
      for (let k = 0; k < 12; k++) combat.update(1 / 60, p, IDLE, false);
      const down = !(q.alive & 1);
      sim.remove(q.id);
      return down;
    };
    expect(combat.active[0].site.id).toBe(site.id);
    expect(shoot(0)).toBe(false);
    expect(shoot(60)).toBe(true);
    expect(shoot(0, true)).toBe(true);
  });
});

describe('a player on foot', () => {
  const stand = (f: ReturnType<typeof field>, z: number) => Object.assign(f.p, { x: 0, y: Y + 0.9, z, agl: 0, radius: 0.6, foot: true, fragility: 12 });

  it('is shot at with rifles, which hurt, and never with the launcher', () => {
    const f = field(3, 'rifleman');
    stand(f, 110);
    f.sim.add(1, 0, 0, 0);
    f.run(14);
    expect(f.hits.length).toBeGreaterThan(2);
    expect(f.hits.reduce((a, h) => a + h.amount, 0)).toBeGreaterThan(0.2);
    expect(f.events.some((e) => e.type === 'rocketFire')).toBe(false);
  });

  it('is left alone out of rifle range, and by their own side', () => {
    const far = field(3, 'rifleman');
    stand(far, FIRE.rifle.range + 40);
    far.sim.add(1, 0, 0, 0);
    far.run(10);
    expect(far.hits).toHaveLength(0);
    const own = field(3, 'rifleman');
    stand(own, 60);
    own.sim.add(0, 0, 0, 0);
    own.run(10);
    expect(own.hits).toHaveLength(0);
  });
});
