import { describe, expect, it } from 'vitest';
import { NAV, SHARE, SQUAD } from '../../src/data/squads';
import { matchRoom, openRoom, parseMatchRoom, parseOpenRoom } from '../../src/data/modes';
import { VEHICLES } from '../../src/data/vehicles';
import type { Combat, CompoundState } from '../../src/game/combat';
import { Game as RealGame } from '../../src/game/game';
import { Garrisons } from '../../src/game/garrisons';
import { Holds } from '../../src/game/holds';
import { SquadFight } from '../../src/game/squadFight';
import { At, type Carrier } from '../../src/game/squadMatch';
import { SquadNav } from '../../src/game/squadNav';
import { packPlaces, SquadShare, unpackPlaces, type Hit } from '../../src/game/squadShare';
import { SquadSim } from '../../src/game/squads';
import { Transport, type TransportEvent } from '../../src/game/transport';
import { cleanRoom, isEvent } from '../../src/net/protocol';
import { FlatEnvironment } from '../../src/sim/environment';
import { Simulation } from '../../src/sim/simulation';
import type { NavTile } from '../../src/world/navTile';

const N = NAV.tileCells, Y = 10, DT = 1 / 30, FULL = (1 << SQUAD.size) - 1;

/** Players in one open world on flat ground; every message goes through JSON and the relay's own check. */
class World {
  now = 100;
  readonly games: Player[] = [];
  private post: { at: number; from: number; to: Player; e: object }[] = [];
  /** While set, nothing arrives (a slow line). */
  held = false;
  private last = 0;

  constructor(readonly lag = 0.08) {}

  join(x = 0, z = 0): Player {
    const p = new Player(this, ++this.last, x, z);
    this.games.push(p);
    for (const g of this.games) g.S.greet();
    return p;
  }

  leave(p: Player): void {
    this.games.splice(this.games.indexOf(p), 1);
  }

  send(from: Player, e: object): void {
    const text = JSON.stringify({ t: 'ev', e });
    expect(text.length).toBeLessThan(2048);
    const m = JSON.parse(text);
    expect(isEvent(m), text).toBe(true);
    for (const to of this.games) if (to !== from) this.post.push({ at: this.now + this.lag, from: from.id, to, e: m.e });
  }

  run(seconds: number, until?: () => boolean): void {
    for (let t = 0; t < seconds && !until?.(); t += DT) {
      this.now += DT;
      const due = this.held ? [] : this.post.filter((p) => p.at <= this.now);
      this.post = this.post.filter((p) => !due.includes(p));
      for (const p of due) if (this.games.includes(p.to)) p.to.receive(p.e as never, p.from);
      for (const g of [...this.games]) if (!g.hidden) g.frame(DT);
    }
  }
}

class Player {
  readonly sim: Simulation;
  readonly squads: SquadSim;
  readonly T: Transport;
  readonly S: SquadShare;
  readonly fight: SquadFight;
  readonly combat: Combat;
  readonly events: TransportEvent[] = [];
  hidden = false;

  constructor(readonly world: World, readonly id: number, x: number, z: number) {
    const env = new FlatEnvironment();
    env.groundHeight = Y;
    this.sim = new Simulation(VEHICLES.medium, env, { x, y: Y, z, heading: 0.4, payload: 0 });
    const nav = new SquadNav((tx, tz, done) => done({ tx, tz, y: new Float32Array(N * N).fill(Y), open: new Uint8Array(N * N).fill(1), boxes: new Float32Array(0) } satisfies NavTile));
    this.squads = new SquadSim(nav, () => Y);
    this.combat = { sight: () => true, blocked: () => false, side: 0, perk: { spotRange: 1 }, active: [], threats: [], bullets: [], events: [], player: null, compounds: new Map(), rebuildLater() {} } as unknown as Combat;
    this.fight = new SquadFight(this.squads, this.combat, () => 0.5);
    this.T = new Transport(this.squads);
    this.T.serve(VEHICLES.medium);
    this.S = new SquadShare(this.squads, this.fight, this.T);
    this.put(x, z);
  }

  put(x: number, z: number, up = 0): void {
    const b = this.sim.body;
    b.pos.set(x, Y + b.restHeight + up, z);
    b.vel.set(0, 0, 0);
    b.tel.radarAlt = up;
    b.tel.onGround = up === 0;
  }

  as(): Carrier {
    const b = this.sim.body;
    return { x: b.pos.x, y: b.pos.y, z: b.pos.z, heading: b.att.heading, spec: VEHICLES.medium, team: 0, speed: 0, agl: b.tel.radarAlt, onGround: b.tel.onGround, heli: true, alive: true, stale: this.hidden };
  }

  receive(e: { k: string; s: number[] } | Hit, from: number): void {
    if (e.k === 'sq') this.S.unpack(e.s as number[], from);
    else this.S.hear(e as Hit, from);
  }

  frame(dt: number): void {
    const W = this.world, p = this.sim.body.pos;
    this.S.update(dt, W.now, this.id, true, p.x, p.z, (id) => W.games.find((o) => o.id === id)?.as() ?? null);
    for (const e of this.S.asks.splice(0)) W.send(this, e);
    if (W.games.length > 1) for (const s of this.S.pack()) W.send(this, { k: 'sq', s });
    this.T.update(dt, this.sim.body, false);
    this.fight.update(dt, { x: 0, y: 0, z: 0, alive: false } as never);
    this.squads.update(dt);
    this.events.push(...this.T.takeEvents());
  }

  /** What this game knows of the one squad there is. */
  get one() {
    expect(this.S.list.size, `game ${this.id}`).toBe(1);
    return [...this.S.list.values()][0];
  }

  /** Land by it and call it aboard. */
  load(): void {
    const s = this.one;
    this.put(s.q!.x + 14, s.q!.z);
    this.world.run(1);
    this.T.press();
    this.world.run(25, () => this.T.aboard.length > 0);
  }

  had(type: TransportEvent['type']): boolean {
    return this.events.some((e) => e.type === type);
  }
}

/** Two players and a squad put there by the first. */
const pair = () => {
  const w = new World(), a = w.join(0, 0), b = w.join(60, 0);
  a.squads.add(0, 30, 40, 0);
  w.run(2);
  return { w, a, b };
};

describe('rooms for a shared world', () => {
  it('the code says the seed and whether players may fight', () => {
    for (const pvp of [false, true]) {
      const room = openRoom({ pvp, seed: '37M2-QX9' });
      expect(cleanRoom(room)).toBe(room);
      expect(parseOpenRoom(room)).toEqual({ pvp, seed: '37M2-QX9' });
      expect(parseMatchRoom(room)).toBeNull();
    }
  });

  it('nothing else is one', () => {
    for (const r of ['', 'COOP', 'COOP-', 'COOP-37M2', 'coop-37M2-QX9', 'PVPX-37M2-QX9', matchRoom('tdm', '37M2-QX9')]) expect(parseOpenRoom(r), r).toBeNull();
  });
});

describe('who is on whose side', () => {
  const friend = (g: object, team: 0 | 1) => RealGame.prototype.friend.call(g as RealGame, team);
  it('a match goes by team, a shared world by its PvP switch, and alone there is nobody', () => {
    expect([friend({ match: {}, team: 1 }, 1), friend({ match: {}, team: 1 }, 0)]).toEqual([true, false]);
    expect(friend({ match: null, open: { pvp: false }, team: 0 }, 0)).toBe(true);
    expect(friend({ match: null, open: { pvp: true }, team: 0 }, 0)).toBe(false);
    expect(friend({ match: null, open: null, team: 0 }, 0)).toBe(false);
  });
});

describe('squads in a shared world', () => {
  it('one player’s squad is there for the other, and goes where it goes', () => {
    const { w, a, b } = pair();
    expect(b.one).toMatchObject({ owner: a.id, alive: FULL, at: At.Ground });
    expect(b.one.q!.remote).toBe(true);
    expect(a.one.q!.remote).toBe(false);
    a.squads.order(a.one.q!.id, 140, 90, false);
    w.run(100, () => a.one.q!.state === 'hold' && Math.hypot(a.one.q!.x - 140, a.one.q!.z - 90) < 2);
    w.run(5);
    expect(Math.hypot(b.one.q!.x - 140, b.one.q!.z - 90)).toBeLessThan(6);
  });

  it('it is in this game only near enough to matter', () => {
    const { w, b } = pair();
    b.put(SHARE.far + 200, 0);
    w.run(1);
    expect(b.squads.squads.length).toBe(0);
    expect(b.one.alive).toBe(FULL);
    b.put(200, 0);
    w.run(1);
    expect(b.squads.squads.length).toBe(1);
  });

  it('whoever picks it up looks after it from then on', () => {
    const { w, a, b } = pair();
    b.load();
    expect(b.T.aboard.length).toBe(1);
    w.run(1);
    expect(a.one).toMatchObject({ owner: b.id, at: At.Aboard });
    expect(a.squads.squads.length).toBe(0);
    b.put(300, 300);
    w.run(1);
    b.T.press();
    w.run(30, () => b.had('landed'));
    w.run(2);
    expect(a.one).toMatchObject({ owner: b.id, at: At.Ground, alive: FULL });
    expect(Math.hypot(a.one.q!.x - b.one.q!.x, a.one.q!.z - b.one.q!.z)).toBeLessThan(6);
    expect(a.squads.squads.length).toBe(1);
  });

  it('two going for it at the same moment: one gets it, the other hears so', () => {
    const { w, a, b } = pair();
    const q = a.one.q!;
    a.put(q.x + 14, q.z);
    b.put(q.x - 14, q.z);
    w.run(1);
    w.held = true;
    a.T.press();
    b.T.press();
    w.run(0.4);
    w.held = false;
    w.run(40);
    expect(a.T.aboard.length + b.T.aboard.length).toBe(1);
    expect(a.one.owner).toBe(b.one.owner);
    const lost = a.T.aboard.length ? b : a;
    expect(lost.events.some((e) => e.type === 'refused' && e.why === 'taken')).toBe(true);
    expect(lost.squads.squads.length).toBe(0);
  });

  it('shot by the other player, they are down for both, and a medic gets one up again', () => {
    const { w, a, b } = pair();
    b.fight.hits.set(b.one.q!.id, 0b11);
    w.run(1);
    expect(a.one.alive).toBe(FULL & ~0b11);
    expect(a.one.q!.alive).toBe(FULL & ~0b11);
    w.run(SHARE.trust + 1);
    expect(b.one.q!.alive).toBe(FULL & ~0b11);
    expect(b.S.raise(b.one.q!)).toBe(true);
    w.run(2);
    expect(a.one.q!.alive).toBe(FULL & ~0b10);
    expect(b.one.q!.alive).toBe(FULL & ~0b10);
  });

  it('wiped out, it is gone for everyone', () => {
    const { w, a, b } = pair();
    b.fight.hits.set(b.one.q!.id, FULL);
    w.run(1.5);
    expect(b.one.at).toBe(At.Gone);
    w.run(SHARE.gone + SHARE.lost + 3);
    expect(a.S.list.size + b.S.list.size).toBe(0);
  });

  it('when its player leaves, someone near takes it on; far off it is forgotten', () => {
    const { w, a, b } = pair(), c = w.join(9000, 0);
    w.run(2);
    expect(c.one.q).toBeNull();
    w.leave(a);
    w.run(SHARE.stale + 1.5);
    expect(b.one).toMatchObject({ owner: b.id, adopted: true });
    expect(b.one.q!.remote).toBe(false);
    w.run(SHARE.lost);
    expect(c.one.owner).toBe(b.id);
    w.leave(b);
    w.run(SHARE.lost + 1);
    expect(c.S.list.size).toBe(0);
  });

  it('back from a hidden tab, a player whose squad was taken on leaves it at that', () => {
    const { w, a, b } = pair();
    a.hidden = true;
    w.run(SHARE.stale + 2);
    expect(b.one.owner).toBe(b.id);
    a.hidden = false;
    w.run(2);
    expect(a.one.owner).toBe(b.id);
    expect(a.squads.squads.length).toBe(1);
    expect(b.squads.squads.length).toBe(1);
  });

  it('nonsense on the wire is dropped', () => {
    const { b } = pair(), was = JSON.stringify(b.one.ver);
    b.S.unpack([0.5, 1, 0, 1, 0, 0, 0, 63, 0, 0, 0, 1, 0, 0, 0, 0], 1);
    b.S.unpack([77, 1, 5, 1, 0, 0, 0, 63, 0, 0, 0, 1, 0, 0, 0, 0], 1);
    b.S.unpack([77, 1, 0, 9, 0, 0, 0, 63, 0, 0, 0, 1, 0, 0, 0, 0], 1);
    b.S.unpack([77, 1, 0], 1);
    expect(b.S.list.size).toBe(1);
    expect(JSON.stringify(b.one.ver)).toBe(was);
  });
});

describe('compounds in a shared world', () => {
  const compound = (destroyed: boolean) => ({ site: { id: '3:-2', name: 'Compound X', x: 500, z: 500, half: 40, yaw: 0, y: Y }, destroyed, held: false, taking: 0, parts: [], dist: 500 }) as unknown as CompoundState;

  it('its soldiers are put out by one game only', () => {
    const { a, b } = pair(), c = compound(false);
    b.combat.compounds.set(c.site.id, c);
    const G = new Garrisons(b.squads, b.combat);
    G.manned = () => true;
    const n = b.squads.squads.length;
    G.update(0.6, 500, 0);
    G.update(0.6, 500, 0);
    expect(b.squads.squads.length).toBe(n);
    // Someone else's enemy squad standing there says as much.
    expect(b.S.manned(c)).toBe(false);
    a.squads.add(1, 510, 500, 0);
    a.world.run(1.5);
    expect(b.S.manned(c)).toBe(true);
    expect(a.S.manned(c)).toBe(false);
  });

  it('what another player holds is held here, until they go', () => {
    const { b } = pair(), c = compound(true);
    b.combat.compounds.set(c.site.id, c);
    const H = new Holds(b.squads, b.combat);
    const run = (s: number, word?: number) => {
      for (let t = 0; t < s; t += 0.25) {
        if (word !== undefined) H.told(c.site.id, word);
        H.update(0.25);
      }
    };
    run(1, 0.4);
    expect(c).toMatchObject({ held: false, taking: 0.4 });
    run(1, 1);
    expect(c).toMatchObject({ held: true, taking: 1 });
    run(SHARE.stale + 30);
    expect(c.held).toBe(false);
  });

  it('what is held and what is parked survive the wire', () => {
    const held = [{ id: '3:-2', v: 0.4 }, { id: '-11:7', v: 1 }], parked = [{ code: 2, x: 10.5, y: 3, z: -8.25, q: [0, 0.5, 0, 0.8] as [number, number, number, number] }];
    const m = packPlaces(held, parked);
    expect(isEvent({ t: 'ev', e: { k: 'match', m } })).toBe(true);
    expect(unpackPlaces(m)).toEqual({ held, parked });
    expect(packPlaces(Array.from({ length: 40 }, (_, i) => ({ id: `${i}:0`, v: 1 })), new Array(9).fill(parked[0])).length).toBeLessThanOrEqual(64);
    expect(unpackPlaces([99])).toEqual({ held: [], parked: [] });
  });
});
