import { describe, expect, it } from 'vitest';
import { MATCH_SQUADS, NAV, SQUAD } from '../../src/data/squads';
import { VEHICLES } from '../../src/data/vehicles';
import type { Combat } from '../../src/game/combat';
import { Match, type Team } from '../../src/game/match';
import { count, SquadFight } from '../../src/game/squadFight';
import { At, SquadMatch, type Carrier } from '../../src/game/squadMatch';
import { SquadNav } from '../../src/game/squadNav';
import { SquadSim } from '../../src/game/squads';
import { Transport, type TransportEvent } from '../../src/game/transport';
import { isEvent } from '../../src/net/protocol';
import { FlatEnvironment } from '../../src/sim/environment';
import { Simulation } from '../../src/sim/simulation';
import { Arena } from '../../src/world/arena';
import type { NavTile } from '../../src/world/navTile';

const N = NAV.tileCells, Y = 10, DT = 1 / 30, FULL = (1 << SQUAD.size) - 1;
const arena = new Arena(0x1234567);

/**
 * Several players' games on flat ground, joined by a line that takes a moment. Every message
 * goes through JSON and the check the relay makes, as it would for real.
 */
class Room {
  now = 100;
  readonly games: Game[] = [];
  private post: { at: number; from: number; to: Game; e: object }[] = [];
  bytes = 0;

  constructor(readonly lag = 0.08, readonly mode: 'dom' | 'koth' = 'dom') {}

  join(team: Team, vehicle = 'medium'): Game {
    const g = new Game(this, this.games.reduce((a, o) => Math.max(a, o.id), 0) + 1, team, vehicle);
    this.games.push(g);
    return g;
  }

  leave(g: Game): void {
    this.games.splice(this.games.indexOf(g), 1);
  }

  /** The one longest here whose tab is showing. */
  get host(): Game {
    return this.games.filter((g) => !g.hidden).sort((a, b) => a.id - b.id)[0];
  }

  send(from: Game, e: object): void {
    const text = JSON.stringify({ t: 'ev', e });
    expect(text.length).toBeLessThan(2048);
    this.bytes += text.length;
    const m = JSON.parse(text);
    expect(isEvent(m), text).toBe(true);
    for (const to of this.games) if (to !== from) this.post.push({ at: this.now + this.lag, from: from.id, to, e: m.e });
  }

  run(seconds: number, until?: () => boolean): number {
    let t = 0;
    for (; t < seconds && !until?.(); t += DT) {
      this.now += DT;
      const due = this.post.filter((p) => p.at <= this.now);
      this.post = this.post.filter((p) => p.at > this.now);
      for (const p of due) if (this.games.includes(p.to)) p.to.receive(p.e as never, p.from);
      for (const g of [...this.games]) if (!g.hidden) g.frame(DT);
    }
    return t;
  }

  /** Every game has the same list, and its own copy of each squad in about the right place. */
  agree(): void {
    // (How long until one is back only the host counts down.)
    const list = (g: Game) => g.S.pack().map((v, i, all) => (i % 8 === 3 && all[i - 1] === At.Gone ? 0 : v)).join();
    const want = list(this.host);
    for (const g of this.games.filter((o) => !o.hidden)) {
      expect(list(g), `game ${g.id}`).toBe(want);
      for (const s of g.S.list) {
        if (s.at !== At.Ground) continue;
        expect(s.q, `game ${g.id} squad ${s.id}`).not.toBeNull();
        expect(s.q!.alive).toBe(s.alive);
        const o = this.host.S.list[s.id - 1].q!;
        expect(Math.hypot(s.q!.x - o.x, s.q!.z - o.z)).toBeLessThan(6);
      }
    }
  }
}

class Game {
  readonly sim: Simulation;
  readonly squads: SquadSim;
  readonly T: Transport;
  readonly S: SquadMatch;
  readonly match: Match;
  readonly fight: SquadFight;
  readonly events: TransportEvent[] = [];
  hidden = false;
  flying = true;
  private sendAt = 0;
  private wake = 0;

  constructor(readonly room: Room, public id: number, readonly team: Team, vehicle: string) {
    const env = new FlatEnvironment();
    env.groundHeight = Y;
    const spec = VEHICLES[vehicle];
    this.sim = new Simulation(spec, env, { x: 0, y: Y, z: 0, heading: 0.4, payload: 0 });
    const nav = new SquadNav((tx, tz, done) => done({ tx, tz, y: new Float32Array(N * N).fill(Y), open: new Uint8Array(N * N).fill(1), boxes: new Float32Array(0) } satisfies NavTile));
    this.squads = new SquadSim(nav, () => Y);
    const combat = { sight: () => true, blocked: () => false, side: team, perk: { spotRange: 1 }, active: [], threats: [], bullets: [], events: [], player: null } as unknown as Combat;
    this.fight = new SquadFight(this.squads, combat, () => 0.5);
    this.T = new Transport(this.squads, team);
    this.T.whole = true;
    this.T.serve(spec);
    this.match = new Match(room.mode, arena);
    this.S = new SquadMatch(this.squads, this.fight, this.T, this.match);
    this.T.closed = (x, z) => this.S.closed(team, x, z);
  }

  get host(): boolean {
    return this.room.host === this;
  }

  /** Stand the vehicle here (`up` metres in the air: hovering). */
  put(x: number, z: number, up = 0): void {
    const b = this.sim.body;
    b.pos.set(x, Y + b.restHeight + up, z);
    b.vel.set(0, 0, 0);
    b.tel.radarAlt = up;
    b.tel.onGround = up === 0;
  }

  as(): Carrier {
    const b = this.sim.body;
    return { x: b.pos.x, y: b.pos.y, z: b.pos.z, heading: b.att.heading, spec: b.kind === 'heli' ? VEHICLES.medium : VEHICLES.ifv, team: this.team, speed: 0, agl: b.tel.radarAlt, onGround: b.tel.onGround, heli: true, alive: !b.destroyed, stale: this.hidden };
  }

  receive(e: { k: string; s: number[] }, from: number): void {
    if (e.k === 'sq') {
      if (from === this.room.host.id) this.S.unpack(e.s);
    } else if (this.host) this.S.hear(e as never, from);
  }

  frame(dt: number): void {
    const R = this.room;
    this.S.update(dt, R.now, this.id, this.team, this.host, (id) => {
      const g = R.games.find((o) => o.id === id);
      return g?.flying ? g.as() : null;
    });
    for (const e of this.S.asks.splice(0)) R.send(this, e);
    if (this.host) {
      this.match.hostUpdate(dt, this.S.holders());
      if (this.S.dirty || R.now >= this.sendAt) {
        this.S.dirty = false;
        this.sendAt = R.now + MATCH_SQUADS.every;
        R.send(this, { k: 'sq', s: this.S.pack() });
      }
    }
    if (this.flying) this.T.update(dt, this.sim.body, false);
    this.fight.update(dt, { x: 0, y: 0, z: 0, alive: false } as never);
    this.squads.update(dt);
    this.events.push(...this.T.takeEvents());
  }

  /** Go to a squad, take it aboard and come back up. */
  load(id: number): void {
    const s = this.S.list[id - 1];
    this.put(s.q!.x + 14, s.q!.z);
    this.room.run(1);
    this.T.press();
    this.room.run(20, () => this.T.aboard.length > 0);
    expect(this.T.aboard.length, 'aboard').toBeGreaterThan(0);
    this.room.run(0.5);
  }

  drop(x: number, z: number, up = 0): void {
    this.put(x, z, up);
    this.room.run(1);
    this.T.press();
    this.room.run(25, () => !!this.T.leaving);
    this.room.run(25, () => !this.T.leaving);
    this.room.run(0.5);
  }

  had(type: TransportEvent['type']): boolean {
    return this.events.some((e) => e.type === type);
  }
}

/** Open field, far from any zone or base. */
const FIELD = { x: -1200, z: -600 };
const up = (n = 2, mode: 'dom' | 'koth' = 'dom') => {
  const r = new Room(0.08, mode), games = Array.from({ length: n }, (_, k) => r.join((k & 1) as Team));
  r.run(2);
  return { r, games };
};

describe('squads in a match', () => {
  it('each side starts with four at its base, the same for everyone', () => {
    const { r, games } = up(3);
    r.agree();
    for (const g of games) {
      expect(g.S.list.map((s) => s.at)).toEqual(new Array(8).fill(At.Ground));
      for (const s of g.S.list) {
        expect(s.alive).toBe(FULL);
        const b = arena.bases[s.team], from = s.id % 4 === 1 || s.id % 4 === 2 ? b.pads.map((p) => Math.hypot(p[0] - s.x, p[1] - s.z)).sort((x, y) => x - y)[0] : Math.hypot(b.garage.x - s.x, b.garage.z - s.z);
        expect(from).toBeLessThan(60);
      }
    }
    r.run(20);
    r.agree();
  });

  it.each([0, 1])('player %i picks one up and puts it down, and everyone sees it', (k) => {
    const { r, games } = up(2), g = games[k], o = games[1 - k], id = k * 4 + 1;
    g.load(id);
    for (const e of games) {
      expect(e.S.list[id - 1]).toMatchObject({ at: At.Aboard, carrier: g.id });
      expect(e.squads.squads.length).toBe(7);
    }
    g.drop(FIELD.x, FIELD.z);
    r.run(1);
    r.agree();
    expect(o.S.list[id - 1]).toMatchObject({ at: At.Ground, carrier: 0, alive: FULL });
    expect(Math.hypot(o.S.list[id - 1].q!.x - FIELD.x, o.S.list[id - 1].q!.z - FIELD.z)).toBeLessThan(30);
  });

  it('others see it come down the ropes', () => {
    const { r, games: [, b] } = up(2);
    b.load(5);
    b.put(FIELD.x, FIELD.z, 18);
    r.run(1);
    b.T.press();
    const a = r.games[0];
    r.run(3, () => !!a.S.list[4].q?.ride?.down);
    expect(a.S.list[4].q!.ride!.down!.ropes.length).toBe(2);
    expect(a.S.ropes().flat().length).toBe(2);
    r.run(20, () => !b.T.leaving && !a.S.list[4].q!.ride);
    // The ropes take a moment to fall.
    r.run(3);
    r.agree();
    expect(a.S.ropes().flat().length).toBe(0);
    expect(a.S.list[4].alive).toBe(FULL);
  });

  it('ropes let go half way: those still inside are out of it, for everyone', () => {
    const { r, games: [, b] } = up(2);
    b.load(5);
    b.put(FIELD.x, FIELD.z, 18);
    r.run(1);
    b.T.press();
    r.run(6, () => count(b.S.list[4].q!.inside) <= 3);
    b.sim.body.vel.set(20, 0, 0);
    r.run(12);
    b.put(FIELD.x + 500, FIELD.z, 60);
    r.run(3);
    expect(b.had('cut')).toBe(true);
    expect(b.T.aboard.length).toBe(0);
    const left = b.S.list[4].alive;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(FULL);
    r.agree();
  });

  it('two pilots want the same squad: the first to ask has it, the other is told', () => {
    const r = new Room(0.1), a = r.join(0), b = r.join(1), c = r.join(1);
    r.run(2);
    const s = a.S.list[4];
    b.put(s.q!.x + 15, s.q!.z);
    c.put(s.q!.x - 15, s.q!.z);
    r.run(1);
    b.T.press();
    c.T.press();
    r.run(25);
    expect(a.S.list[4]).toMatchObject({ at: At.Aboard, carrier: b.id });
    expect(b.T.aboard.length).toBe(1);
    expect(c.T.aboard.length).toBe(0);
    expect(c.events.some((e) => e.type === 'refused' && e.why === 'taken')).toBe(true);
    r.agree();
  });

  it('put down near a zone they walk into it, and hold it like a player', () => {
    const { r, games: [a, b] } = up(2), z = arena.points[0];
    b.load(5);
    b.drop(z.x + z.r + 60, z.z);
    r.run(1.6 + (z.r + 60) / 2);
    r.agree();
    expect(b.events).toContainEqual({ type: 'marching', name: z.name, squad: b.S.list[4].q!.id });
    const q = a.S.list[4].q!;
    expect(Math.hypot(q.x - z.x, q.z - z.z)).toBeLessThan(z.r);
    r.run(12);
    expect(a.match.state.owners[0]).toBe(1);
    // Two soldiers are not enough to go on holding anything.
    a.S.list[4].q!.alive = 0b11;
    r.run(1);
    expect(a.S.holders().filter((h) => h.team === 1 && Math.hypot(h.x - z.x, h.z - z.z) < z.r)).toEqual([]);
    r.agree();
  });

  it('soldiers the shooter hits go down for everyone; a squad wiped out is back at base after a while', () => {
    const { r, games: [a, b] } = up(2);
    const shoot = (g: Game, id: number, mask: number) => {
      for (let k = 0; k < SQUAD.size; k++) if (mask & (1 << k)) g.fight.hit({ t: 0, squad: g.S.list[id - 1].q!.id, k, zone: 'body' }, 0, 0, 1);
    };
    // The guest hits the host's squad, and the host the guest's.
    shoot(b, 1, 0b000111);
    shoot(a, 6, 0b100000);
    r.run(0.5);
    r.agree();
    expect(a.S.list[0].alive).toBe(0b111000);
    expect(b.S.list[5].alive).toBe(0b011111);
    shoot(b, 1, 0b111000);
    r.run(0.5);
    expect(a.S.list[0].at).toBe(At.Gone);
    r.run(3);
    r.agree();
    expect(b.squads.squads.length).toBe(7);
    r.run(MATCH_SQUADS.back);
    r.agree();
    expect(b.S.list[0]).toMatchObject({ at: At.Ground, alive: FULL });
  });

  it('nobody can report hits on their own side, or move a squad that is not theirs', () => {
    const { r, games: [a, b] } = up(2);
    a.S.hear({ k: 'sqh', s: 5, m: FULL }, b.id);
    a.S.hear({ k: 'sqb', s: 1, a: 3, m: FULL, x: 0, z: 0, h: 0 }, b.id);
    a.S.hear({ k: 'sqb', s: 5, a: 0, m: FULL, x: 0, z: 0, h: 0 }, b.id);
    // Not from across the map, either, nor for someone who is not there.
    a.S.hear({ k: 'sqb', s: 5, a: 3, m: FULL, x: 0, z: 0, h: 0 }, b.id);
    a.S.hear({ k: 'sqb', s: 5, a: 3, m: FULL, x: 0, z: 0, h: 0 }, 99);
    r.run(1);
    expect(a.S.list.map((s) => [s.at, s.alive])).toEqual(new Array(8).fill([At.Ground, FULL]));
    r.agree();
  });

  it('not in the enemy base', () => {
    const { r, games: [, b] } = up(2), e = arena.bases[0];
    b.load(5);
    b.drop(e.x, e.z);
    expect(b.T.aboard.length).toBe(1);
    expect(b.events.some((x) => x.type === 'refused' && x.why === 'enemy')).toBe(true);
    r.run(3);
    r.agree();
  });

  it('shot down with a squad aboard, it is lost; the pilot leaving, it goes back to base', () => {
    const { r, games: [a, b] } = up(2);
    b.load(5);
    b.sim.body.takeHit(5, 'test', 0);
    r.run(1);
    expect(a.S.list[4].at).toBe(At.Gone);
    expect(a.S.list[4].back).toBeGreaterThan(MATCH_SQUADS.back - 3);
    const c = r.join(1);
    r.run(2);
    c.load(6);
    r.leave(c);
    r.run(1);
    r.agree();
    expect(a.S.list[5]).toMatchObject({ at: At.Ground, carrier: 0, alive: FULL, x: a.S.list[5].home!.x });
  });

  it('the host closes its tab: the next player carries on, squads and all', () => {
    const { r, games: [a, b, c] } = up(3);
    b.load(5);
    c.load(1);
    c.drop(FIELD.x, FIELD.z);
    for (let k = 0; k < 2; k++) b.fight.hit({ t: 0, squad: b.S.list[0].q!.id, k, zone: 'body' }, 0, 0, 1);
    r.run(1);
    const was = c.S.pack().join();
    r.leave(a);
    r.run(2);
    expect(r.host).toBe(b);
    r.agree();
    expect(b.S.pack().join()).toBe(was);
    b.drop(FIELD.x + 200, FIELD.z);
    r.run(1);
    r.agree();
    expect(c.S.list[4].at).toBe(At.Ground);
  });

  it('a hidden tab keeps the squad it carries', () => {
    const { r, games: [a, b] } = up(2);
    b.load(5);
    b.hidden = true;
    r.run(20);
    expect(a.S.list[4]).toMatchObject({ at: At.Aboard, carrier: b.id });
    b.hidden = false;
    r.run(2);
    r.agree();
    expect(b.T.aboard.length).toBe(1);
  });

  it('a new round puts every squad back at its base', () => {
    const { r, games: [a, b] } = up(2);
    b.load(5);
    a.load(1);
    a.drop(FIELD.x, FIELD.z);
    a.match.state.timeLeft = 0.01;
    r.run(18);
    r.agree();
    for (const s of b.S.list) expect(s).toMatchObject({ at: At.Ground, alive: FULL, carrier: 0 });
    expect(b.T.aboard.length).toBe(0);
    expect(b.squads.squads.length).toBe(8);
  });

  it('squads wear each other down the same for everyone, and it costs the host little to send', () => {
    const { r, games: [a, b] } = up(2, 'koth');
    a.load(1);
    a.drop(FIELD.x, FIELD.z);
    b.load(5);
    b.drop(FIELD.x + 110, FIELD.z);
    r.bytes = 0;
    r.run(60);
    r.agree();
    const lost = [a.S.list[0], a.S.list[4]].filter((s) => s.alive !== FULL);
    expect(lost.length).toBeGreaterThan(0);
    expect(r.bytes / 60).toBeLessThan(2048);
  });
});
