import { describe, expect, it } from 'vitest';
import { ASSAULT, GARRISON } from '../../src/data/squads';
import { Assault } from '../../src/game/assault';
import { Combat, type PlayerState } from '../../src/game/combat';
import { Garrisons } from '../../src/game/garrisons';
import { count, SquadFight } from '../../src/game/squadFight';
import type { TransportEvent } from '../../src/game/transport';
import { compoundsNear } from '../../src/world/compounds';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';
import { squadWorld } from './navHelp';

const IDLE = { gun: false, missile: false, flares: false, ray: null };
const DT = 1 / 20;

/** A real compound, and a friendly squad put down `out` metres from its middle. */
function scene(seed: number, out: number, guarded = false) {
  const world = new World(seed), site = compoundsNear(world, 0, 0, 16000)[0];
  const { sim, nav } = squadWorld(world);
  const hits: number[] = [];
  const combat = new Combat(world, { hit: (a) => hits.push(a) }, rng(seed));
  combat.home = { x: 1e6, z: 0 };
  combat.arm('utility');
  combat.troops = new SquadFight(sim, combat, rng(seed + 6));
  const guard = new Garrisons(sim, combat), assault = new Assault(sim, combat);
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
      if (guarded) guard.update(DT, p.x, p.z);
      assault.update(DT);
      sim.update(DT);
      combat.takeEvents();
      said.push(...assault.takeEvents());
    }
    return t;
  };
  const from = () => Math.hypot(q.x - site.x, q.z - site.z);
  return { sim, combat, site, c, q, p, hits, said, run, from };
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
    expect(s.said).toEqual([{ type: 'attacking', name: s.site.name }]);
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
    expect(s.said).toEqual([{ type: 'cutOff', name: s.site.name }]);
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

/** Open ground just outside the walls. */
function open(s: ReturnType<typeof scene>): [number, number] {
  for (let a = 0; ; a += 0.3) {
    const x = s.site.x + Math.sin(a) * (s.site.half * 1.45), z = s.site.z + Math.cos(a) * (s.site.half * 1.45);
    if (s.sim.nav.open(Math.floor(x / 4), Math.floor(z / 4)) === 1) return [x, z];
  }
}
