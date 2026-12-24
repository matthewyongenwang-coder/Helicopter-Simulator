import { MATCH_SQUADS as M, NAV, ROPE, SQUAD, TRANSPORT } from '../data/squads';
import { SQUAD_STRIDE, type GameEvent } from '../net/protocol';
import { along } from '../world/bases';
import { cabinOf, hangRopes, moveRopes, sideOf, type Footing, type Ride } from './cabin';
import type { Match, MatchPlayer, Team } from './match';
import { count, type SquadFight } from './squadFight';
import type { Rope, Squad, SquadSim } from './squads';
import type { Transport } from './transport';

/** Where a match squad is. The numbers go over the wire. */
export const enum At {
  /** Wiped out: it starts again from its base in a while. */
  Gone = 0,
  /** On the ground, standing at (x, z) or on the way there. */
  Ground = 1,
  /** Getting into its carrier's vehicle, and aboard it. */
  Boarding = 2,
  Aboard = 3,
}

/** A player as the squads need them: `null` in place of one means out of the match (in the hangar, or gone). */
export interface Carrier extends Ride {
  team: Team;
  speed: number;
  /** Height above the ground. */
  agl: number;
  onGround: boolean;
  heli: boolean;
  alive: boolean;
  /** Still here, but where they are now is not known (their tab is hidden). */
  stale: boolean;
}

export type Ask = Extract<GameEvent, { k: 'sqb' | 'sqh' }>;

export interface MatchSquad {
  readonly id: number;
  readonly team: Team;
  at: At;
  /** On the ground: where it stands or is going. */
  x: number;
  z: number;
  heading: number;
  alive: number;
  /** The player whose vehicle it is in, or 0; and who carried it last. */
  carrier: number;
  last: number;
  /** Gone: seconds until it is back. */
  back: number;
  /** The squad itself, as this game walks and draws it. */
  q: Squad | null;
  /** Where it starts, once that is known (the host only). */
  home: { x: number; z: number; heading: number } | null;
  /** What it last was in this player's own vehicle, and until when that is believed over what the host says. */
  mine: At.Gone | At.Boarding | At.Aboard;
  trust: number;
  /** Soldiers this player has just hit, and until when they stay down whatever the host says. */
  shot: number;
  shotUntil: number;
  /** Where this game last told it to go, and for how long it has stood. */
  went: { x: number; z: number } | null;
  stood: number;
  boarding: number;
  /** Someone else's ropes, while it comes down them. */
  ropes: Rope[];
  /** This player set it down, and hears where it goes next. */
  told: boolean;
  /** It is getting out of this player's vehicle now. */
  unloading: boolean;
}

const FULL = (1 << SQUAD.size) - 1;

/**
 * The squads of an online match, the same for everyone. The player who runs the match keeps
 * the list: where each squad is, who is alive, whose vehicle it is in. Every game walks and
 * draws its own copy of each squad to match that list, so a new host simply carries on.
 *
 * A pilot loads and unloads as in singleplayer, at once, and asks the host to go along with it;
 * the host's answer wins. Whoever shoots decides which soldiers they hit. Each game lets enemy
 * squads shoot at its own vehicle; how squads wear each other down is the host's to say.
 */
export class SquadMatch implements Footing {
  readonly list: MatchSquad[] = [];
  /** Something changed that everyone should hear about (the host only). */
  dirty = false;
  /** What this player's game has to tell the host. */
  readonly asks: Ask[] = [];
  private now = 0;
  private me = 0;
  private who: (id: number) => Carrier | null = () => null;
  private ended = false;

  constructor(private sim: SquadSim, private fight: SquadFight, private transport: Transport, readonly match: Match) {
    for (const team of [0, 1] as Team[]) {
      for (let k = 0; k < M.perTeam; k++) {
        this.list.push({
          id: this.list.length + 1, team, at: At.Gone, x: 0, z: 0, heading: 0, alive: 0, carrier: 0, last: 0, back: 0, q: null, home: null, mine: At.Gone, trust: 0,
          shot: 0, shotUntil: 0, went: null, stood: 0, boarding: 0, ropes: [], told: false, unloading: false,
        });
      }
    }
  }

  /** Squads are played in the modes about ground. */
  static in(match: { mode: string }): boolean {
    return match.mode === 'dom' || match.mode === 'koth';
  }

  /** Ropes other players' squads are coming down. */
  ropes(): Rope[][] {
    return this.list.map((s) => s.ropes);
  }

  /** The match squad this one on the ground is, or null. */
  of(q: Squad): MatchSquad | null {
    return this.list.find((s) => s.q === q) ?? null;
  }

  /** Squads strong enough to count as a player where they stand (for Match.hostUpdate). */
  holders(): MatchPlayer[] {
    return this.list.flatMap((s) => (s.at === At.Ground && s.q && !s.q.ride && count(s.q.alive) >= M.holds ? [{ id: 0, team: s.team, x: s.q.x, y: s.q.y, z: s.q.z, agl: 0, alive: true }] : []));
  }

  /** Every frame, in every game. `me`: this player's id; `who`: any player by id, this one included. */
  update(dt: number, now: number, me: number, team: Team, hosting: boolean, who: (id: number) => Carrier | null, missed = 0): void {
    this.now = now;
    this.me = me;
    this.who = who;
    this.fight.referee = hosting;
    this.transport.team = team;
    this.report(hosting);
    this.tellHits(hosting);
    if (hosting) {
      this.asks.length = 0;
      this.govern(dt, missed);
    }
    for (const s of this.list) this.mirror(s, dt);
  }

  // ---- This player's own vehicle ------------------------------------------------------------

  /** What this player's vehicle holds has changed: say so. */
  private report(hosting: boolean): void {
    const T = this.transport;
    for (const s of this.list) {
      const q = s.q;
      if (!q) {
        s.mine = At.Gone;
        continue;
      }
      const t = T.aboard.includes(q) ? At.Aboard : T.taking === q ? At.Boarding : At.Gone;
      // A soldier patched up aboard counts too.
      if (t === s.mine && !(t === At.Aboard && s.carrier === this.me && q.alive !== s.alive)) continue;
      const was = s.mine;
      s.mine = t;
      if (t) this.ask(s, t, q.alive, hosting);
      else if (was) this.putDown(s, q, hosting);
    }
  }

  /** It is out of this vehicle: on the ground, or lost with it. */
  private putDown(s: MatchSquad, q: Squad, hosting: boolean): void {
    if (s.carrier !== this.me) return;
    s.told = true;
    if (q.alive && this.sim.get(q.id) === q) this.ask(s, At.Gone, q.alive, hosting);
    else this.ask(s, 1, 0, hosting);
  }

  /** Tell the host (or decide it here, being the host). Until the answer comes this game goes on as if it were yes. */
  private ask(s: MatchSquad, a: number, m: number, hosting: boolean): void {
    const q = s.q!, r1 = (v: number) => Math.round(v * 10) / 10;
    const e: Ask = { k: 'sqb', s: s.id, a, m, x: r1(q.x), z: r1(q.z), h: Math.round(q.heading * 100) / 100 };
    s.trust = this.now + M.trust;
    if (hosting) {
      this.hear(e, this.me);
      return;
    }
    this.asks.push(e);
    this.become(s, e, this.me);
  }

  /** Soldiers this player shot, for the host; and those lost from this player's own drop. */
  private tellHits(hosting: boolean): void {
    for (const s of this.list) {
      const q = s.q, hit = q ? this.fight.hits.get(q.id) ?? 0 : 0;
      // Left in the cabin when the ropes were let go, or lost with the vehicle on their way out.
      const leaving = !!q && this.transport.leaving?.q === q;
      const off = q && s.unloading && !leaving && s.at === At.Ground ? s.alive & ~q.alive & ~hit : 0;
      s.unloading = leaving;
      const m = (hit | off) & s.alive;
      if (!m) continue;
      s.shot = (this.now < s.shotUntil ? s.shot : 0) | m;
      s.shotUntil = this.now + M.trust;
      s.alive &= ~m;
      if (hosting) this.dirty = true;
      else this.asks.push({ k: 'sqh', s: s.id, m });
    }
    this.fight.hits.clear();
  }

  // ---- The host ---------------------------------------------------------------------------------

  /** A player's request, on the host. What it does not allow it answers with the list as it is. */
  hear(e: Ask, from: number): void {
    const s = this.list[e.s - 1], c = this.who(from);
    this.dirty = true;
    if (!s || !c) return;
    if (e.k === 'sqh') {
      if (c.team !== s.team || s.last === from) this.lose(s, e.m, c.x, c.z);
      return;
    }
    if (c.team === s.team && this.allows(s, e, from, c)) this.become(s, e, from);
  }

  private allows(s: MatchSquad, e: Extract<Ask, { k: 'sqb' }>, from: number, c: Carrier): boolean {
    if (s.at === At.Gone) return false;
    const own = s.carrier === from;
    if (e.a === 1) return own;
    if (e.a === At.Gone) {
      if (!own) return false;
      const near = Math.hypot(e.x - c.x, e.z - c.z) < M.dropReach || c.stale;
      if (s.at === At.Boarding) return near;
      return near && !this.closed(s.team, e.x, e.z) && (c.stale || (c.speed < M.dropSpeed && (c.onGround || (c.heli && c.agl < ROPE.tooHigh + ROPE.low))));
    }
    if (!e.m) return false;
    if (own) return true;
    // The ropes were let go before anyone had left: they are still aboard.
    if (!s.carrier && s.last === from && e.a === At.Aboard && !c.onGround && Math.hypot(s.x - c.x, s.z - c.z) < M.dropReach) return true;
    // First come, first served.
    if (s.carrier || c.stale || !c.alive || !c.onGround || c.speed > M.slackSpeed) return false;
    const x = s.q?.x ?? s.x, z = s.q?.z ?? s.z;
    const seats = (c.spec.squads ?? 0) - this.list.filter((o) => o.carrier === from).length;
    return seats > 0 && Math.hypot(x - c.x, z - c.z) < TRANSPORT.reach + M.slackReach;
  }

  /** The request goes through. */
  private become(s: MatchSquad, e: Extract<Ask, { k: 'sqb' }>, from: number): void {
    s.last = from;
    if (e.a === 1) {
      this.gone(s, M.back);
      return;
    }
    if (e.a === At.Gone) {
      Object.assign(s, { at: At.Ground, carrier: 0, x: e.x, z: e.z, heading: e.h, stood: 0, went: { x: e.x, z: e.z } });
      return;
    }
    // Getting in, nobody comes back to life; aboard, a medic may see to that.
    const alive = s.at === At.Aboard ? e.m & FULL : e.m & s.alive || s.alive;
    Object.assign(s, { at: e.a, carrier: from, alive, boarding: 0 });
  }

  private gone(s: MatchSquad, back: number): void {
    Object.assign(s, { at: At.Gone, carrier: 0, alive: 0, back });
  }

  /** This game's copy goes, wherever it is. */
  private clear(s: MatchSquad): void {
    if (s.q) {
      this.transport.forget(s.q);
      if (this.sim.get(s.q.id) === s.q) this.sim.remove(s.q.id);
    }
    s.q = s.went = null;
    s.mine = At.Gone;
    for (const o of s.ropes) o.free = true;
  }

  /** Soldiers of a squad go down. Those inside a vehicle cannot be hit. */
  private lose(s: MatchSquad, mask: number, fromX: number, fromZ: number): void {
    if (s.at !== At.Ground && s.at !== At.Boarding) return;
    const q = s.q;
    for (let k = 0; q && k < SQUAD.size; k++) if (mask & (1 << k)) this.sim.kill(q, k, fromX, fromZ, 0.4);
    s.alive &= ~mask;
  }

  /** The other team's base is out of bounds. */
  closed(team: Team, x: number, z: number): boolean {
    return this.match.arena.inSpawnOf(team === 0 ? 1 : 0, x, z);
  }

  /** The host's part of each frame. `missed`: seconds this tab was hidden just before it. */
  private govern(dt: number, missed: number): void {
    const over = this.match.state.ended;
    if (this.ended && !over) {
      // A new round: everyone starts afresh.
      for (const s of this.list) this.gone(s, 0);
      this.dirty = true;
    }
    this.ended = over;
    for (const s of this.list) {
      if (s.at === At.Gone) {
        s.back = Math.max(0, s.back - dt - missed);
        if (s.back > 0) continue;
        const h = (s.home ??= this.findHome(s));
        if (!h) continue;
        this.clear(s);
        Object.assign(s, { at: At.Ground, x: h.x, z: h.z, heading: h.heading, alive: FULL, last: 0, stood: -1e9, went: null, told: false, shot: 0 });
        this.dirty = true;
      } else if (s.carrier) {
        const c = this.who(s.carrier);
        s.boarding += dt;
        // Shot at while they get in.
        if (s.at === At.Boarding && s.q && s.alive & ~s.q.alive) {
          s.alive &= s.q.alive;
          this.dirty = true;
          if (!s.alive) {
            this.gone(s, M.back);
            continue;
          }
        }
        if (!c) this.gone(s, 0);
        else if (!c.alive && !c.stale && s.at === At.Aboard) this.gone(s, M.back);
        else if (s.at === At.Boarding && ((!c.alive && !c.stale) || s.boarding > M.boarding)) this.stay(s);
        else continue;
        this.dirty = true;
      } else this.standing(s, dt);
    }
  }

  /** Nobody is fetching it any more: it stays where it is. */
  private stay(s: MatchSquad): void {
    if (s.q) Object.assign(s, { x: s.q.x, z: s.q.z });
    Object.assign(s, { at: At.Ground, carrier: 0, stood: 0, went: null });
  }

  /** A squad on the ground: who is left of it, and whether there is a zone to walk to. */
  private standing(s: MatchSquad, dt: number): void {
    const q = s.q;
    if (!q) return;
    if (s.alive & ~q.alive) {
      s.alive &= q.alive;
      this.dirty = true;
    }
    if (!s.alive) {
      this.gone(s, M.back);
      this.dirty = true;
      return;
    }
    if (q.ride || q.state !== 'hold') return;
    if (q.blocked && s.went && Math.hypot(q.x - s.x, q.z - s.z) > 4) {
      // No way through: this is as far as they go.
      Object.assign(s, { x: q.x, z: q.z, went: { x: q.x, z: q.z } });
      this.dirty = true;
      return;
    }
    // From its base it goes nowhere by itself.
    const before = s.stood;
    s.stood += dt;
    if (before >= M.settle || s.stood < M.settle) return;
    const z = this.match.zoneList().map((o) => ({ o, d: Math.hypot(o.x - q.x, o.z - q.z) })).sort((a, b) => a.d - b.d)[0];
    if (!z || z.d > z.o.r + M.march || z.d < z.o.r * 0.7) return;
    // Each to its own part of the zone.
    const a = s.id * 2.4;
    Object.assign(s, { x: Math.round(z.o.x + Math.sin(a) * z.o.r * 0.45), z: Math.round(z.o.z + Math.cos(a) * z.o.r * 0.45) });
    this.dirty = true;
  }

  /** Open ground near a pad or in front of the motor pool. Null while the ground there is not known yet. */
  private findHome(s: MatchSquad): MatchSquad['home'] {
    const b = this.match.arena.bases[s.team], k = (s.id - 1) % M.perTeam, nav = this.sim.nav;
    const pool = k >= M.atPads, g = b.garage, pad = b.pads[k === 0 ? 0 : b.pads.length - 1];
    const [x, z, face] = pool ? [g.x, g.z, g.heading] : [pad[0], pad[1], b.heading];
    const first = pool ? face + (k & 1 ? 1.15 : -1.15) : face + 0.7;
    for (let i = 0; i < 16; i++) {
      const turn = ((i + 1) >> 1) * (i & 1 ? 1 : -1) * 0.4;
      for (let r: number = pool ? M.poolOut : M.padOut; r < 80; r += 6) {
        const [px, pz] = along(x, z, first + turn, r, 0);
        const open = nav.open(Math.floor(px / NAV.cell), Math.floor(pz / NAV.cell));
        if (open < 0) return null;
        if (!open || this.list.some((o) => o !== s && o.home && Math.hypot(o.home.x - px, o.home.z - pz) < 16)) continue;
        return { x: Math.round(px), z: Math.round(pz), heading: face };
      }
    }
    return { x, z, heading: face };
  }

  // ---- The wire ---------------------------------------------------------------------------------

  pack(): number[] {
    const r1 = (v: number) => Math.round(v * 10) / 10;
    return this.list.flatMap((s) => [s.id, s.team, s.at, s.at === At.Gone ? Math.ceil(s.back) : r1(s.x), r1(s.z), Math.round(s.heading * 100) / 100, s.alive, s.carrier]);
  }

  /** The host's list. This player's own latest moves are left alone until the host has had time to hear of them. */
  unpack(m: number[]): void {
    for (let i = 0; i + SQUAD_STRIDE <= m.length; i += SQUAD_STRIDE) {
      const [id, , at, x, z, heading, alive, carrier] = m.slice(i, i + SQUAD_STRIDE);
      const s = this.list[id - 1];
      if (!s || !Number.isInteger(at) || at < 0 || at > 3) continue;
      const others = carrier > 0 && carrier !== this.me;
      if (this.now < s.trust && !others) {
        // Agreed: nothing more to wait for.
        if (at === s.at && carrier === s.carrier) s.trust = 0;
        else continue;
      }
      if (others && s.mine) this.transport.tell({ type: 'refused', why: 'taken', over: 0 });
      if (carrier) s.last = carrier;
      const shot = this.now < s.shotUntil ? s.shot : 0;
      Object.assign(s, { at, carrier: at >= At.Boarding ? carrier : 0, alive: alive & FULL & ~shot, heading });
      if (at === At.Gone) s.back = x;
      else Object.assign(s, { x, z });
    }
  }

  // ---- What this game shows ----------------------------------------------------------------------

  /** Make this game's copy of a squad match the list. */
  private mirror(s: MatchSquad, dt: number): void {
    const T = this.transport, c = s.carrier && s.carrier !== this.me ? this.who(s.carrier) : null;
    const out = s.last && s.last !== this.me ? this.who(s.last) : null;
    if (s.ropes.length) this.mindRopes(s, out, dt);
    let q = s.q;
    if (this.now < s.trust) return;
    const here = !!q && this.sim.get(q.id) === q;
    const own = s.at >= At.Boarding && s.carrier === this.me;
    if (q && s.mine && !own) {
      // It is in this vehicle, but not according to the host.
      T.forget(q);
      s.mine = At.Gone;
      if (q.ride) this.sim.breakOff(q);
    }
    if (own) {
      // The other way round: this vehicle no longer has it, and the host has not taken that in. Say it again.
      if (q && !s.mine) this.putDown(s, q, false);
      else if (q && here && s.at === At.Boarding) this.settleMen(s, q);
      return;
    }
    if (s.at === At.Gone || !s.alive) {
      if (q && here) for (let k = 0; k < SQUAD.size; k++) this.sim.kill(q, k, q.x + Math.sin(q.heading) * 9, q.z - Math.cos(q.heading) * 9);
      this.clear(s);
      s.last = 0;
      return;
    }
    if (s.at === At.Aboard) {
      if (q && here) this.sim.takeAway(q);
      s.went = null;
      return;
    }
    if (!q || !here || !q.alive) q = this.appear(s, q, out);
    this.settleMen(s, q);
    if (s.at === At.Boarding) {
      if (!q.ride && c) this.sim.board(q, cabinOf(() => this.who(s.carrier) ?? c, sideOf(c, q.x, q.z)));
      return;
    }
    if (q.ride?.way === 'in' && T.taking !== q) this.sim.breakOff(q);
    if (q.ride) return;
    const d = Math.hypot(q.x - s.x, q.z - s.z);
    if (s.went && s.went.x === s.x && s.went.z === s.z) return;
    if (s.went && s.told) this.announce(s);
    s.went = { x: s.x, z: s.z };
    if (d > 600) {
      this.sim.remove(q.id);
      this.appear(s, null, null);
    } else if (d > 1.5) this.sim.order(q.id, s.x, s.z, false, true);
  }

  /** The squad this player set down has somewhere to go. */
  private announce(s: MatchSquad): void {
    s.told = false;
    const z = this.match.zoneList().find((o) => Math.hypot(o.x - s.x, o.z - s.z) < o.r);
    if (z) this.transport.tell({ type: 'marching', name: z.name, squad: s.q?.id ?? 0 });
  }

  /** It comes into this game's world: out of the vehicle that carried it, if that is there to be seen. */
  private appear(s: MatchSquad, q: Squad | null, from: Carrier | null): Squad {
    s.went = { x: s.x, z: s.z };
    if (q && q.alive && from && s.at === At.Ground && Math.hypot(from.x - s.x, from.z - s.z) < M.dropReach) {
      q.alive = s.alive;
      const ride = () => this.who(s.last) ?? from;
      const cabin = cabinOf(ride, sideOf(from, s.x, s.z));
      const ropes = from.heli && !from.onGround ? hangRopes(from, this) : [];
      if (ropes.length) {
        s.ropes.push(...ropes);
        this.sim.ropeDown(q, s.x, s.z, s.heading, cabin, ropes);
      } else this.sim.putOut(q, s.x, s.z, s.heading, cabin);
      return q;
    }
    const fresh = this.sim.add(s.team, s.x, s.z, s.heading);
    fresh.alive = s.alive;
    return (s.q = fresh);
  }

  /** Who is alive, as the host has it. */
  private settleMen(s: MatchSquad, q: Squad): void {
    if (q.alive === s.alive || this.transport.leaving?.q === q) return;
    const lost = q.alive & ~s.alive;
    for (let k = 0; k < SQUAD.size; k++) {
      if (!(lost & (1 << k))) continue;
      const m = q.soldiers[k];
      if (!this.sim.kill(q, k, m.x + Math.sin(m.heading) * 9, m.z - Math.cos(m.heading) * 9)) {
        q.alive &= ~(1 << k);
        q.inside &= q.alive;
      }
    }
    if (this.now >= s.shotUntil && s.alive & ~q.alive) this.sim.restore(q, s.alive);
  }

  /** Another player's ropes: they hang while the squad is on them, and fall when it is down or the helicopter leaves. */
  private mindRopes(s: MatchSquad, r: Carrier | null, dt: number): void {
    const q = s.q, D = q?.ride?.down;
    const off = !r || !r.alive || r.speed > ROPE.loose * 1.5 || r.agl > ROPE.tooHigh * 1.2;
    if (!D || off) for (const o of s.ropes) o.free = true;
    if (q && D && off) this.sim.breakOff(q);
    moveRopes(s.ropes, r, this, dt);
  }

  stand(x: number, z: number): number {
    return this.sim.stand(x, z);
  }

  /** The pilot has already looked where the ropes come down; here the ground may still be on its way. */
  footing(x: number, z: number): boolean {
    return this.sim.nav.open(Math.floor(x / NAV.cell), Math.floor(z / NAV.cell)) !== 0;
  }
}
