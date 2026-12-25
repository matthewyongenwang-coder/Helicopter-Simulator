import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isNukePassword } from '../../src/data/admin';
import { craterDelta, NUKE, nukeImpact, overpressure, shockHarm, shockRadius, shockTime, standing, type NukeFall } from '../../src/data/nuke';
import { bombCount, LOADOUTS, NUKE_BOMB, nukeLoadout } from '../../src/data/weapons';
import { Combat, type CombatInput, type PlayerState } from '../../src/game/combat';
import { Match } from '../../src/game/match';
import type { NukeEvent, NukeWar } from '../../src/game/nuke';
import { loadSettings, saveSettings } from '../../src/game/settings';
import { isEvent } from '../../src/net/protocol';
import { Arena } from '../../src/world/arena';
import { rng } from '../../src/world/rng';
import { COLLIDER_STRIDE, ColliderKind } from '../../src/world/structures';
import { World } from '../../src/world/world';
import { flatNukes } from './nukeStub';

const box = new Map<string, string>();
beforeEach(() => {
  box.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v) });
});

const EAR = { x: 0, y: 10, z: 0 };
/** Run a war on, collecting what it says. */
function run(war: NukeWar, secs: number, ear = EAR, dt = 0.05): NukeEvent[] {
  const out: NukeEvent[] = [];
  for (let t = 0; t < secs; t += dt) {
    war.update(dt, ear);
    out.push(...war.takeEvents());
  }
  return out;
}
const RELEASE = { x: 3000, y: 1310, z: -2000, vx: 0, vy: -4, vz: -210 };

describe('the unlock', () => {
  it('takes its own password only, and is asked for on every load', () => {
    expect(isNukePassword('Qwennotsobad')).toBe(true);
    for (const p of ['', 'qwennotsobad', 'Claudeontop', 'Qwennotsoba']) expect(isNukePassword(p)).toBe(false);
    const s = loadSettings();
    expect(s).toMatchObject({ nuke: false, nukeLoaded: false });
    Object.assign(s, { nuke: true, nukeLoaded: true });
    saveSettings(s);
    expect(loadSettings()).toMatchObject({ nuke: false, nukeLoaded: false });
    const [key] = box.keys();
    box.set(key, JSON.stringify({ nuke: true, nukeLoaded: true }));
    expect(loadSettings()).toMatchObject({ nuke: false, nukeLoaded: false });
  });

  it('one bomb goes in the bay in place of the Mk 84s and the MOP', () => {
    expect(LOADOUTS.b52.bombs).not.toContain(NUKE_BOMB);
    const l = nukeLoadout(LOADOUTS.b52);
    expect(l.bombs!.map((b) => b.kind)).toEqual(['mk82', 'cbu', 'jdam', 'nuke']);
    expect(bombCount(l)).toBe(51 + 12 + 12 + 1);
    expect(LOADOUTS.b52.bombs!.map((b) => b.kind)).toEqual(['mk82', 'mk84', 'cbu', 'jdam', 'mop']);
  });
});

describe('what nine megatons does', () => {
  it('has the radii of the real thing', () => {
    expect(overpressure(NUKE.kill)).toBeCloseTo(5, 5);
    expect(overpressure(NUKE.heavy)).toBeGreaterThan(19);
    expect(shockHarm(NUKE.kill)).toBeGreaterThan(1);
    expect(shockHarm(NUKE.kill + 1)).toBeLessThan(1);
    expect(shockHarm(NUKE.reach + 1000)).toBe(0);
  });

  it('the shock slows to the speed of sound, and arrives when it says it will', () => {
    let last = 0;
    for (let t = 0.1; t < 120; t += 0.1) {
      const r = shockRadius(t);
      expect(r).toBeGreaterThan(last);
      last = r;
    }
    for (const r of [500, 5000, 14500, 28000]) expect(shockRadius(shockTime(r))).toBeCloseTo(r, 0);
  });

  it('leaves less standing the nearer the burst', () => {
    let last = 0;
    for (let r = 0; r < 30000; r += 100) {
      expect(standing(r)).toBeGreaterThanOrEqual(last);
      last = standing(r);
    }
    expect(standing(1000)).toBeLessThan(0.05);
    expect(standing(NUKE.kill)).toBeLessThan(0.3);
    expect(standing(NUKE.reach)).toBe(1);
  });

  it('digs a crater with a lip, level with the country round it', () => {
    expect(craterDelta(0)).toBe(-NUKE.crater.depth);
    expect(craterDelta(NUKE.crater.r)).toBeCloseTo(NUKE.crater.lip, 5);
    expect(craterDelta(NUKE.crater.r * NUKE.crater.edge)).toBe(0);
  });
});

describe('the bomb', () => {
  it('comes down by parachute where the sight said, long enough after for the bomber to live', () => {
    const { war, dug } = flatNukes();
    const from: NukeFall = { ...RELEASE, age: 0, chute: 0, landed: false };
    const sight = nukeImpact(from, () => 10);
    const b = war.drop(RELEASE);
    expect(Math.hypot(b.at.x - sight.x, b.at.z - sight.z)).toBeLessThan(40);
    const ev = run(war, sight.t + 3);
    expect(ev.map((e) => e.type)).toEqual(expect.arrayContaining(['release', 'chute', 'burst']));
    const q = war.blasts[0];
    expect(Math.hypot(q.x - sight.x, q.z - sight.z)).toBeLessThan(60);
    expect(sight.t).toBeGreaterThanOrEqual(NUKE.fall.fuze);
    // Straight on at 230 m/s: past the edge of the kill radius before the shock has got there.
    let t = 0;
    while (shockRadius(t) < 230 * (sight.t + t) - Math.hypot(q.x - RELEASE.x, q.z - RELEASE.z)) t += 0.1;
    expect(shockRadius(t)).toBeGreaterThan(NUKE.kill);
    expect(dug()).toBe(1);
  });

  it('a second one waits for the first, and then for the clock', () => {
    const { war } = flatNukes();
    war.match = true;
    expect(war.hold()).toBeNull();
    war.drop(RELEASE);
    expect(war.hold()).toMatch(/already falling/);
    run(war, 60);
    expect(war.blasts).toHaveLength(1);
    expect(war.hold()).toMatch(/Next B53 in [12]:\d\d/);
    run(war, NUKE.cooldown, EAR, 0.25);
    expect(war.hold()).toBeNull();
  });

  it('can be shot to pieces on the way down', () => {
    const { war } = flatNukes();
    war.drop(RELEASE);
    run(war, 10);
    war.hurt(NUKE.target.hp - 1);
    expect(war.bomb).not.toBeNull();
    war.hurt(1);
    expect(war.bomb).toBeNull();
    expect(run(war, 80).map((e) => e.type)).toEqual(['defused']);
    expect(war.blasts).toHaveLength(0);
  });

  it('the shock is met once, going outward without a gap', () => {
    const { war, sweeps } = flatNukes();
    war.drop(RELEASE);
    const ev = run(war, 150, { x: 3000, y: 10, z: -17000 }, 0.1);
    for (let i = 1; i < sweeps.length; i++) expect(sweeps[i].from).toBe(sweeps[i - 1].to);
    expect(sweeps.at(-1)!.to).toBeGreaterThan(NUKE.reach);
    expect(ev.filter((e) => e.type === 'shock')).toHaveLength(1);
  });

  it('flattens the scenery as the shock crosses it, and a new round puts it all back', () => {
    const { war, colliders } = flatNukes(0);
    // One tower 40 m high in a cell 5 km out, and one far beyond it.
    const cell = () => {
      const d = new Float32Array(COLLIDER_STRIDE);
      d[0] = 20; d[1] = 20; d[2] = 20; d[3] = 8; d[4] = 20; d[5] = 8; d[6] = 1; d[8] = ColliderKind.Building;
      return d;
    };
    const near = cell(), far = cell();
    colliders.add('near', 5000, 0, near);
    colliders.add('far', 60000, 0, far);
    war.drop({ x: 0, y: 1000, z: 0, vx: 0, vy: 0, vz: 0 });
    run(war, 41);
    expect(war.blasts).toHaveLength(1);
    expect(colliders.topAt(5020, 20, 500)).toBeCloseTo(40, 3);
    run(war, 20);
    expect(colliders.topAt(5020, 20, 500)).toBeLessThan(40 * 0.13);
    expect(colliders.topAt(60020, 20, 500)).toBeCloseTo(40, 3);
    war.clear();
    expect(colliders.topAt(5020, 20, 500)).toBeCloseTo(40, 3);
    expect(war.hold()).toBeNull();
  });
});

describe('between players', () => {
  /** Two games joined by a wire that also checks the relay would pass each message on. */
  function pair() {
    const a = flatNukes().war, b = flatNukes().war;
    a.me = 1;
    b.me = 2;
    const wire = (to: NukeWar, from: number) => (id: string) => {
      expect(id.length).toBeLessThan(48);
      expect(isEvent({ t: 'ev', e: { k: 'bld', id } })).toBe(true);
      to.hear(id, from);
    };
    a.send = wire(b, 1);
    b.send = wire(a, 2);
    return { a, b };
  }

  it('both see the same bomb fall and burst in the same place', () => {
    const { a, b } = pair();
    a.drop(RELEASE);
    expect(b.bomb).toMatchObject({ by: 1, mine: false });
    expect(Math.hypot(b.bomb!.at.x - a.bomb!.at.x, b.bomb!.at.z - a.bomb!.at.z)).toBeLessThan(30);
    for (let t = 0; t < 70; t += 0.05) {
      a.update(0.05, EAR);
      b.update(0.05, EAR);
    }
    expect(b.blasts).toHaveLength(1);
    expect([b.blasts[0].x, b.blasts[0].z, b.blasts[0].serial]).toEqual([a.blasts[0].x, a.blasts[0].z, a.blasts[0].serial]);
    expect(b.blasts[0].t).toBeCloseTo(a.blasts[0].t, 0);
  });

  it('hits by the other side reach the game that dropped it, which says when it is done for', () => {
    const { a, b } = pair();
    a.drop(RELEASE);
    b.hurt(500);
    run(b, 1);
    expect(a.bomb!.hp).toBeLessThanOrEqual(NUKE.target.hp - 400);
    for (let i = 0; i < 3; i++) {
      b.hurt(400);
      run(b, 1);
    }
    expect(a.bomb).toBeNull();
    expect(b.bomb).toBeNull();
  });

  it('nobody but its owner can call it off', () => {
    const { a, b } = pair();
    a.drop(RELEASE);
    b.hear(`N:X:${a.bomb!.serial}`, 3);
    expect(b.bomb).not.toBeNull();
  });

  it('bursts without its owner if they leave', () => {
    const { a, b } = pair();
    a.drop(RELEASE);
    a.send = null;
    run(b, 70);
    expect(b.blasts).toHaveLength(1);
  });

  it('someone who joins later finds the crater, not the flash', () => {
    const { a } = pair(), late = flatNukes().war;
    a.drop(RELEASE);
    run(a, 120);
    for (const id of a.news()) late.hear(id, 1);
    expect(late.blasts).toHaveLength(1);
    expect(late.blasts[0]).toMatchObject({ old: true, met: true, crater: true });
    const shocks = run(late, 60).filter((e) => e.type === 'shock');
    expect(shocks).toHaveLength(0);
  });

  it('keeps every message short enough for the relay, however far out and whoever by', () => {
    const { war } = flatNukes(), ids: string[] = [];
    war.me = 46655;
    war.send = (id) => ids.push(id);
    war.drop({ x: -1500000, y: 15000, z: -1500000, vx: -250, vy: -250, vz: -250 });
    run(war, 120);
    expect(ids.length).toBe(2);
    for (const id of [...ids, ...war.news()]) expect(id.length).toBeLessThan(48);
  });

  it('shrugs off nonsense', () => {
    const { war } = flatNukes();
    for (const id of ['N:', 'N:R', 'N:R:0000:1:2', 'N:B:0000:x!:1:1:1', 'N:D:0000:-5', 'N:R:TOOLONGSERIAL:1:1:1:1:1:1:1:1', 'N:R:0000:0:0:0:zzzz:0:0:0:1']) expect(war.hear(id, 4)).toBe(true);
    expect(war.hear('T:1:2', 4)).toBe(false);
    expect(war.bomb).toBeNull();
    expect(war.blasts).toHaveLength(0);
  });
});

describe('in a match', () => {
  const arena = new Arena(0x1234567);
  it('wipes the board: zones neutral, flags home, points to the side that dropped it', () => {
    const m = new Match('dom', arena);
    m.state.owners.fill(1);
    m.state.zones.fill(1);
    m.nuke(0, 'Ace');
    expect(m.state.owners.every((o) => o === -1)).toBe(true);
    expect(m.state.scores[0]).toBe(NUKE.bonus.dom);
  });

  it('can win the round, once', () => {
    const m = new Match('dom', arena);
    m.state.scores[0] = m.def.scoreLimit - 1;
    m.nuke(0, 'Ace');
    expect(m.state).toMatchObject({ ended: true, winner: 0 });
    const s = m.state.scores[0];
    m.nuke(0, 'Ace');
    expect(m.state.scores[0]).toBe(s);
  });
});

describe('from the B-52', () => {
  const world = new World(424242);
  const y = world.height(40000, 40000) + 1300;
  const p: PlayerState = { x: 40000, y, z: 40000, vx: 0, vy: 0, vz: -200, qx: 0, qy: 0, qz: 0, qw: 1, radius: 20, agl: 1300, alive: true, fragility: 0.55 };
  const input = (o: Partial<CombatInput> = {}): CombatInput => ({ gun: false, missile: false, flares: false, ray: null, ...o });
  const armed = () => {
    const c = new Combat(world, { hit: () => {} }, rng(7));
    c.nuke = true;
    c.arm('b52');
    c.bombType = c.loadout.bombs!.findIndex((b) => b.kind === 'nuke');
    return c;
  };

  it('goes out once, handed over to the nuclear side and not to the ordinary bombs', () => {
    const c = armed();
    c.update(1 / 60, p, input({ bomb: true }), true);
    const ev = c.takeEvents();
    expect(ev.filter((e) => e.type === 'nukeRelease')).toHaveLength(1);
    expect(c.bullets.some((b) => b.bomb)).toBe(false);
    expect(c.bombStock[3]).toBe(0);
  });

  it('stays aboard while another is falling, and says why', () => {
    const c = armed();
    c.nukeHold = () => 'A B53 is already falling';
    c.update(1 / 60, p, input({ bomb: true }), true);
    expect(c.takeEvents().find((e) => e.type === 'nukeHeld')).toMatchObject({ why: 'A B53 is already falling' });
    expect(c.bombStock[3]).toBe(1);
  });

  it('is not aboard without the unlock, nor on anything but the B-52', () => {
    const c = new Combat(world, { hit: () => {} }, rng(7));
    c.arm('b52');
    expect(c.loadout.bombs!.some((b) => b.kind === 'nuke')).toBe(false);
    c.nuke = true;
    c.arm('f16');
    expect(c.loadout.bombs!.some((b) => b.kind === 'nuke')).toBe(false);
  });
});
