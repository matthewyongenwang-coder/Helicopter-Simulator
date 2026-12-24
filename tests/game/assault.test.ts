import { describe, expect, it } from 'vitest';
import { ASSAULT, GARRISON, GUNS, HOLD } from '../../src/data/squads';
import { Assault } from '../../src/game/assault';
import { Combat, type PlayerState } from '../../src/game/combat';
import { Garrisons } from '../../src/game/garrisons';
import { Holds, inYard } from '../../src/game/holds';
import { count, SquadFight } from '../../src/game/squadFight';
import type { TransportEvent } from '../../src/game/transport';
import { COMPOUNDS } from '../../src/data/weapons';
import { compoundsNear } from '../../src/world/compounds';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';
import { squadWorld } from './navHelp';

const IDLE = { gun: false, missile: false, flares: false, ray: null };
const DT = 1 / 20;

/** A real compound, and a friendly squad put down `out` metres from its middle. Nobody there hurts them unless it is `guarded`: by its 'guns' alone, or by soldiers too (true). */
function scene(seed: number, out: number, guarded: boolean | 'guns' = false) {
  const world = new World(seed), site = compoundsNear(world, 0, 0, 16000)[0];
  const { sim, nav } = squadWorld(world);
  const hits: number[] = [];
  const combat = new Combat(world, { hit: (a) => hits.push(a) }, rng(seed));
  combat.home = { x: 1e6, z: 0 };
  combat.arm('utility');
  const fight = (combat.troops = new SquadFight(sim, combat, rng(seed + 6))), rake = fight.rake.bind(fight);
  fight.rake = (...a) => guarded && rake(...a);
  const guard = new Garrisons(sim, combat), assault = new Assault(sim, combat), holds = new Holds(sim, combat);
  // The player watches from high up and out of the fight.
  const p: PlayerState = { x: site.x, y: 900, z: site.z + 1500, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 4, agl: 900, alive: false, fragility: 1 };
  let a = seed, x = 0, z = 0;
  do {
    x = site.x + Math.sin(a) * out;
    z = site.z + Math.cos(a) * out;
    a += 1.1;
  } while (nav.open(Math.floor(x / 4), Math.floor(z / 4)) !== 1);
  const q = sim.add(0, x, z, 0), said: TransportEvent[] = [];
  combat.update(DT, p, IDLE, true);
  const c = combat.compounds.get(site.id)!;
  const run = (seconds: number, until?: () => boolean) => {
    let t = 0;
    for (; t < seconds && !until?.(); t += DT) {
      combat.update(DT, p, IDLE, true);
      if (guarded === true) guard.update(DT, p.x, p.z);
      assault.update(DT);
      holds.update(DT);
      sim.update(DT);
      combat.takeEvents();
      said.push(...assault.takeEvents(), ...holds.takeEvents());
    }
    return t;
  };
  const from = () => Math.hypot(q.x - site.x, q.z - site.z);
  return { sim, combat, holds, site, c, q, p, hits, said, run, from };
}

describe('squads attack compounds', () => {
  it('put down in the middle of one, they open fire at once and bring it down', () => {
    const s = scene(1000, 14);
    expect(s.run(5, () => !!s.q.target || s.q.state === 'move')).toBeLessThan(3);
    s.run(30, () => s.c.hp < s.c.maxHp);
    expect(s.c.hp).toBeLessThan(s.c.maxHp);
    expect(s.run(240, () => s.c.destroyed)).toBeLessThan(240);
    expect(count(s.q.alive)).toBe(6);
  });

  it('put down 400 m away, they walk in and bring it down', () => {
    const s = scene(8919, 440);
    s.run(60, () => s.q.state === 'move');
    expect(s.q.run, 'ready to stop and fight').toBe(false);
    expect(s.run(400, () => s.c.destroyed)).toBeLessThan(400);
    expect(s.from()).toBeLessThan(s.site.half * 1.5 + ASSAULT.engage);
    expect(s.said).toEqual([{ type: 'attacking', name: s.site.name, squad: 1 }]);
  });

  it('the guns go first', () => {
    const s = scene(1000, 14);
    s.run(120, () => s.c.parts.some((k) => k.dead));
    expect(s.c.parts.find((k) => k.dead)!.type.weapon).toBeTruthy();
  });

  it('too far off, they stay where they are', () => {
    const s = scene(8919, 40 + ASSAULT.reach + 60), was = s.from();
    s.run(30);
    expect(s.from()).toBe(was);
    expect(s.said).toEqual([]);
  });

  it('with a lake in between they say so once and stay', () => {
    const s = scene(88109, 445), was = s.from();
    s.run(120);
    expect(s.said).toEqual([{ type: 'cutOff', name: s.site.name, squad: 1 }]);
    expect(Math.abs(s.from() - was)).toBeLessThan(5);
  }, 20000);

  it('called to a helicopter, they come, and go back to it afterwards', () => {
    const s = scene(8919, 440);
    s.run(60, () => s.q.state === 'move');
    const x = s.q.x + 20, z = s.q.z;
    s.sim.order(s.q.id, x, z, true);
    s.run(1);
    expect(s.q.run).toBe(true);
    s.run(30, () => s.q.state === 'hold');
    expect(Math.hypot(s.q.x - x, s.q.z - z)).toBeLessThan(8);
    s.run(30, () => s.q.jog && s.q.state === 'move');
    expect(s.q.jog).toBe(true);
  });

  it('once it has fallen, they go after whoever is left', () => {
    const s = scene(1000, 14);
    const foe = s.sim.add(1, ...open(s), 0);
    foe.alive = 1;
    s.combat.destroyCompound(s.c);
    s.run(90, () => !foe.alive);
    expect(foe.alive).toBe(0);
  });

  it('their fire never touches the player', () => {
    const s = scene(1000, 14);
    // Parked right beside them.
    Object.assign(s.p, { x: s.q.x + 6, y: s.q.y + 1.5, z: s.q.z, agl: 1, alive: true });
    s.c.parts.forEach((k) => (k.cool = k.reload = 1e9));
    s.run(40);
    expect(s.c.hp).toBeLessThan(s.c.maxHp);
    expect(s.hits).toEqual([]);
  });

  it('against a garrison it is a real fight, and one squad can win it', () => {
    const s = scene(1000, 14, true);
    s.run(300, () => s.c.destroyed || !s.q.alive);
    expect(s.sim.squads.filter((o) => o.team === 1).every((o) => o.skill === GARRISON.skill)).toBe(true);
    expect(s.c.destroyed).toBe(true);
    expect(count(s.q.alive)).toBeLessThan(6);
  });
});

describe('taking and holding a compound', () => {
  const kinds = (s: ReturnType<typeof scene>) => s.said.map((e) => e.type);

  it('from the first shot to the flag: they bring it down, go in and take it', () => {
    const s = scene(8919, 440);
    s.run(500, () => s.c.held);
    expect(s.c.held).toBe(true);
    expect(inYard(s.c, s.q.x, s.q.z)).toBe(true);
    expect(kinds(s)[0]).toBe('attacking');
    expect(kinds(s).at(-1)).toBe('captured');
    expect(s.holds.count).toBe(1);
    // And there they stay, once they have reached the middle.
    s.run(30);
    const x = s.q.x, z = s.q.z;
    s.run(60);
    expect(Math.hypot(s.q.x - x, s.q.z - z)).toBeLessThan(5);
  });

  it('a squad put down by a ruin takes it, in the time it should', () => {
    const s = scene(1000, 90);
    s.combat.destroyCompound(s.c);
    s.run(120, () => s.c.taking > 0);
    expect(kinds(s)).toEqual(['securing']);
    expect(s.holds.near(s.site.x, s.site.z, 100)).toBe(s.c);
    const t = s.run(60, () => s.c.held);
    expect(t).toBeGreaterThan(HOLD.take - 1);
    expect(t).toBeLessThan(HOLD.take + 1);
  });

  it('a player on foot in the yard takes it alone, and it comes back after they leave', () => {
    const s = scene(1000, 14);
    s.sim.takeAway(s.q);
    s.combat.destroyCompound(s.c);
    s.holds.man = { x: s.site.x, z: s.site.z };
    const t = s.run(HOLD.take + 10, () => s.c.held);
    expect(t).toBeLessThan(HOLD.take + 2);
    s.holds.man = null;
    s.run(2);
    expect(s.c.held).toBe(false);
  });

  it('not while there are enemies about', () => {
    const s = scene(1000, 14);
    s.combat.destroyCompound(s.c);
    const foe = s.sim.add(1, ...open(s), 0);
    s.sim.patrol(foe.id, []);
    s.combat.sight = () => false;
    s.run(HOLD.take * 2);
    expect(s.c.held).toBe(false);
    foe.alive = 0;
    // They had gone out after them, and walk back in.
    s.run(150, () => s.c.held);
    expect(s.c.held).toBe(true);
  });

  it('the enemy stays away while it is held, and comes back the usual time after they leave', () => {
    const s = scene(1000, 14);
    s.combat.destroyCompound(s.c);
    s.run(60, () => s.c.held);
    // The player goes off, and keeps far enough away for it to be rebuilt.
    s.p.z = s.site.z + 4000;
    s.run(COMPOUNDS.respawnTime + 20);
    expect(s.c.destroyed).toBe(true);
    s.sim.takeAway(s.q);
    s.run(COMPOUNDS.respawnTime - 5);
    expect(kinds(s).at(-1)).toBe('abandoned');
    expect(s.c.destroyed).toBe(true);
    s.run(10);
    expect(s.c.destroyed).toBe(false);
    expect(s.c.taking).toBe(0);
  });

  it('dead or picked up before it is done, and it starts over', () => {
    const s = scene(1000, 14);
    s.combat.destroyCompound(s.c);
    s.run(60, () => s.c.taking > 0.5);
    s.sim.takeAway(s.q);
    s.run(1);
    expect(s.c.taking).toBe(0);
    expect(s.holds.count).toBe(0);
  });
});

describe("a compound's guns on squads", () => {
  /** Only one gun left, a guard tower, and a squad `d` metres in front of it. */
  const range = (d: number, team: 0 | 1 = 0) => {
    const s = scene(1000, 14, 'guns');
    s.sim.remove(s.q.id);
    const gun = s.c.parts.find((k) => k.type.name === 'Guard tower')!;
    for (const k of s.c.parts) if (k !== gun) k.dead = true;
    // Straight out from the corner the tower stands on, clear of the walls' shadow.
    const a = Math.atan2(gun.cx - s.site.x, gun.cz - s.site.z);
    const q = s.sim.add(team, gun.cx + Math.sin(a) * d, gun.cz + Math.cos(a) * d, 0);
    s.sim.patrol(q.id, []);
    s.combat.sight = () => true;
    // Too tough to be shot out of the test.
    gun.hp = 1e9;
    return { ...s, q, gun };
  };

  it('they cut a squad down, but never their own', () => {
    const f = range(60);
    f.run(120);
    expect(count(f.q.alive)).toBeLessThan(6);
    const own = range(60, 1);
    own.run(30);
    expect(count(own.q.alive)).toBe(6);
    expect(own.gun.squad).toBeNull();
  });

  it('beyond their reach, or out of sight, a squad is safe', () => {
    const f = range(GUNS.range + 15);
    f.run(40);
    expect(count(f.q.alive)).toBe(6);
    const hid = range(60);
    hid.combat.sight = () => false;
    hid.run(40);
    expect(count(hid.q.alive)).toBe(6);
  });

  it('they shoot at whichever is nearer, the squad or the player', () => {
    const f = range(60);
    f.combat.lineOfSight = () => true;
    f.p.alive = true;
    Object.assign(f.p, { x: f.gun.mx + 300, y: f.gun.my + 40, z: f.gun.mz, agl: 40 });
    f.run(8);
    expect(f.gun.squad).toBe(f.q.id);
    expect(f.hits, 'the player is left alone meanwhile').toEqual([]);
    f.p.x = f.gun.mx + 25;
    f.run(8, () => f.hits.length > 0);
    expect(f.gun.squad).toBeNull();
    expect(f.hits.length).toBeGreaterThan(0);
  });
});

/** Open ground just outside the walls. */
function open(s: ReturnType<typeof scene>): [number, number] {
  for (let a = 0; ; a += 0.3) {
    const x = s.site.x + Math.sin(a) * (s.site.half * 1.45), z = s.site.z + Math.cos(a) * (s.site.half * 1.45);
    if (s.sim.nav.open(Math.floor(x / 4), Math.floor(z / 4)) === 1) return [x, z];
  }
}
