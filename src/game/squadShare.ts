import { GARRISON, NAV, SHARE, SQUAD } from '../data/squads';
import { SQUAD_STRIDE, type GameEvent } from '../net/protocol';
import { cabinOf, sideOf, type Footing } from './cabin';
import type { CompoundState } from './combat';
import { count, type SquadFight } from './squadFight';
import { At, type Carrier } from './squadMatch';
import { letOut, loseMen, mindRopes } from './squadMirror';
import { present, type Rope, type Squad, type SquadSim } from './squads';
import type { Transport } from './transport';

/** One squad takes up this many numbers on the wire: two of the relay's records. */
const STRIDE = SQUAD_STRIDE * 2;
/** Squads in one message, well inside what the relay takes. */
const PER = 8;
/** Squads kept count of at most, whatever anyone sends. */
const MOST = 300;
const FULL = (1 << SQUAD.size) - 1;
/** Nobody's any more: anyone's word on it counts. */
const NOBODY = 1e9;
const Bit = { Going: 1, Jog: 2, Run: 4, Stranded: 8, Eager: 16 } as const;

export type Hit = Extract<GameEvent, { k: 'sqh' }>;

/** A squad as everyone here knows it. */
export interface Shared {
  /** Its name for as long as it lives, whoever looks after it. */
  readonly gid: number;
  readonly team: 0 | 1;
  /** Whose game decides about it, and how often that has changed: the latest change counts. */
  owner: number;
  ver: number;
  at: At;
  x: number;
  z: number;
  heading: number;
  /** Where it is on its way to; standing, where it is. */
  gx: number;
  gz: number;
  alive: number;
  bits: number;
  skill: number;
  /** The squad in this game; null when it is too far off, or aboard someone's vehicle. */
  q: Squad | null;
  /** Another player's: last heard of, and where this game last told its copy to go. */
  heard: number;
  went: { x: number; z: number } | null;
  /** This player's: wiped out, and listed until then. */
  until: number;
  /** Taken on from a player who left it. */
  adopted: boolean;
  /** Soldiers this player has just hit, and until when they stay down whatever is said. */
  shot: number;
  shotUntil: number;
  /** Someone else's ropes, while it comes down them. */
  ropes: Rope[];
}

/**
 * The squads of a singleplayer world that others have joined. The world has no edge and players
 * may be an hour's flight apart, so no one game can run it all: each squad is looked after by one
 * player's game, the one that put it there. That game does for it what singleplayer does (the
 * garrisons, the attack on a compound, the walk round the pad) and tells the others how it is
 * doing; they walk and draw a copy.
 *
 * Whoever picks a squad up looks after it from then on, and says so at once: every change of
 * hands is counted, the higher count wins, and between two at the same moment the player who has
 * been here longer. When a player leaves (or their tab is hidden), someone near takes theirs on.
 */
export class SquadShare implements Footing {
  readonly list = new Map<number, Shared>();
  /** What this player hit of other players' squads, and whom they got back up: to be sent. */
  readonly asks: Hit[] = [];
  private of = new Map<Squad, Shared>();
  private dirty = false;
  private wait = 0;
  private sent = -Infinity;
  private now = 0;
  private me = 0;
  private born = -1;
  private since = -1;
  private who: (id: number) => Carrier | null = () => null;

  constructor(private sim: SquadSim, private fight: SquadFight, private transport: Transport, private rand: () => number = Math.random) {}

  /** It is known by now what other players have here (or that there is nobody to ask). */
  get settled(): boolean {
    return this.since >= 0 ? this.now - this.since > SHARE.hear : this.born >= 0 && this.now - this.born > 8;
  }

  /** Another player's game sees to the soldiers of this compound. */
  manned(c: CompoundState): boolean {
    for (const s of this.list.values()) {
      if (s.team === 1 && s.at !== At.Gone && (s.owner !== this.me || s.adopted) && Math.hypot(s.x - c.site.x, s.z - c.site.z) < c.site.half * 1.5 + 80) return true;
    }
    return false;
  }

  /** Ropes other players' squads are coming down. */
  ropes(): Rope[][] {
    return [...this.list.values()].filter((s) => s.ropes.length).map((s) => s.ropes);
  }

  /** A medic here has got one of this squad's soldiers back up. */
  raise(q: Squad): boolean {
    const s = this.of.get(q);
    if (!s || !q.remote) return this.sim.revive(q);
    const k = q.soldiers.findIndex((_, i) => !(q.alive & (1 << i)));
    if (k >= 0) this.asks.push({ k: 'sqh', s: 1, m: 1 << k, g: s.gid, up: true });
    return k >= 0;
  }

  /**
   * Every frame. `me`: this player's id, `x`, `z`: where they are; `who`: any player by id.
   */
  update(dt: number, now: number, me: number, online: boolean, x: number, z: number, who: (id: number) => Carrier | null): void {
    // Nobody could be heard while the tab was hidden.
    if (now - this.now > 1) for (const s of this.list.values()) s.heard = now;
    this.now = now;
    this.who = who;
    if (this.born < 0) this.born = now;
    if (!online) this.since = -1;
    else if (this.since < 0) {
      // A new link can mean a new number for this player: what is theirs goes by it.
      this.since = now;
      this.dirty = true;
    }
    if (me !== this.me) {
      // The relay gives numbers out again: a squad going by this one was someone else's.
      for (const s of this.list.values()) {
        if (!this.theirs(s)) Object.assign(s, { owner: me, ver: s.ver + 1 });
        else if (s.owner === me) s.owner = NOBODY;
      }
      this.me = me;
    }
    this.tellHits();
    this.enrol();
    for (const s of [...this.list.values()]) {
      if (this.theirs(s)) this.follow(s, dt, Math.hypot(s.x - x, s.z - z));
      else this.report(s, Math.hypot(s.x - x, s.z - z));
    }
    this.wait -= dt;
  }

  private theirs(s: Shared): boolean {
    return s.owner !== this.me;
  }

  // ---- This player's squads ---------------------------------------------------------------------

  /** Squads this game has put into the world get a name. */
  private enrol(): void {
    for (const q of [...this.sim.squads, ...this.transport.aboard]) {
      if (this.of.has(q) || !q.alive) continue;
      let gid = 0;
      while (!gid || this.list.has(gid)) gid = 1 + Math.floor(this.rand() * 0x7ffffffe);
      const s: Shared = {
        gid, team: q.team, owner: this.me, ver: 0, at: At.Ground, x: q.x, z: q.z, heading: q.heading, gx: q.x, gz: q.z, alive: q.alive, bits: 0, skill: q.skill,
        q, heard: this.now, went: null, until: 0, adopted: false, shot: 0, shotUntil: 0, ropes: [],
      };
      this.list.set(gid, s);
      this.of.set(q, s);
      this.dirty = true;
    }
  }

  /** How one of this player's is doing. */
  private report(s: Shared, dist: number): void {
    const q = s.q, T = this.transport;
    if (!q) {
      if (this.now > s.until) this.forget(s);
      return;
    }
    const at = T.aboard.includes(q) ? At.Aboard : T.taking === q ? At.Boarding : this.sim.get(q.id) === q ? At.Ground : At.Gone;
    if (!q.alive) {
      // Wiped out: said for a while, so that everyone hears.
      Object.assign(s, { at: At.Gone, alive: 0, until: this.now + SHARE.gone });
      this.drop(s);
      this.dirty = true;
      return;
    }
    if (at === At.Gone) {
      // Put away, or lost with the vehicle. Someone nearer may take it on.
      this.forget(s);
      return;
    }
    if (s.adopted && s.team === 1 && dist > GARRISON.far) {
      this.sim.remove(q.id);
      this.forget(s);
      return;
    }
    if (at !== s.at) {
      // Picked up: whatever anyone else meant to do with it, it is in this vehicle now.
      if (at === At.Boarding) s.ver++;
      s.at = at;
      this.dirty = true;
    }
    const c = at === At.Aboard ? this.who(this.me) : null, to = this.sim.going(q);
    Object.assign(s, { x: c?.x ?? q.x, z: c?.z ?? q.z, heading: q.heading, skill: q.skill });
    const gx = to?.x ?? s.x, gz = to?.z ?? s.z;
    const bits = (to ? Bit.Going : 0) | (q.jog ? Bit.Jog : 0) | (q.run ? Bit.Run : 0) | (q.stranded ? Bit.Stranded : 0) | (q.eager ? Bit.Eager : 0);
    if (q.alive !== s.alive || bits !== s.bits || (to && Math.hypot(gx - s.gx, gz - s.gz) > 1)) this.dirty = true;
    Object.assign(s, { gx, gz, bits, alive: q.alive });
  }

  /** What this player's fire did to other players' squads. */
  private tellHits(): void {
    for (const s of this.list.values()) {
      const m = s.q && this.theirs(s) ? (this.fight.hits.get(s.q.id) ?? 0) & s.alive : 0;
      if (!m) continue;
      s.shot = (this.now < s.shotUntil ? s.shot : 0) | m;
      s.shotUntil = this.now + SHARE.trust;
      s.alive &= ~m;
      this.asks.push({ k: 'sqh', s: 1, m, g: s.gid });
    }
    this.fight.hits.clear();
  }

  /** Another player hit someone, or got them back up. */
  hear(e: Hit, from: number): void {
    const s = this.list.get(e.g ?? 0), q = s?.q;
    if (!s || !q || this.theirs(s)) return;
    if (e.up) {
      if (q.ride || this.sim.get(q.id) !== q) return;
      this.sim.restore(q, e.m & FULL);
      return;
    }
    const c = this.who(from), x = c?.x ?? q.x + 1, z = c?.z ?? q.z;
    for (let k = 0; k < SQUAD.size; k++) if (e.m & (1 << k)) this.sim.kill(q, k, x, z, 0.4);
  }

  /** This squad is looked after here from now on. */
  private take(s: Shared, adopted: boolean): void {
    s.owner = this.me;
    s.ver++;
    s.adopted = adopted;
    s.went = null;
    if (s.q) s.q.remote = false;
    this.dirty = true;
  }

  // ---- Everyone else's --------------------------------------------------------------------------

  /** Another player's list. */
  unpack(m: number[], from: number): void {
    for (let i = 0; i + STRIDE <= m.length; i += STRIDE) {
      const [gid, ver, team, at, x, z, heading, alive, gx, gz, bits, skill] = m.slice(i, i + STRIDE);
      if (!Number.isSafeInteger(gid) || gid <= 0 || !Number.isInteger(ver) || !Number.isInteger(at) || at < At.Gone || at > At.Aboard || (team !== 0 && team !== 1)) continue;
      let s = this.list.get(gid);
      if (s && (ver < s.ver || (ver === s.ver && from > s.owner))) continue;
      if (!s) {
        if (at === At.Gone || this.list.size >= MOST) continue;
        s = { gid, team, owner: from, ver, at, x, z, heading, gx, gz, alive: 0, bits, skill, q: null, heard: this.now, went: null, until: 0, adopted: false, shot: 0, shotUntil: 0, ropes: [] };
        this.list.set(gid, s);
      } else if (!this.theirs(s)) this.yield(s);
      const shot = this.now < s.shotUntil ? s.shot : 0;
      Object.assign(s, { owner: from, ver, at, x, z, heading, gx, gz, alive: at === At.Gone ? 0 : alive & FULL & ~shot, bits, skill: Math.max(0, Math.min(2, skill)), heard: this.now });
    }
  }

  /** Someone else has it now, wherever it was in getting into or out of this vehicle. */
  private yield(s: Shared): void {
    const q = s.q, T = this.transport;
    s.adopted = false;
    s.went = null;
    if (!q) return;
    const held = T.aboard.includes(q) || T.taking === q;
    T.forget(q);
    if (held) T.tell({ type: 'refused', why: 'taken', over: 0 });
    if (q.ride) this.sim.breakOff(q);
    q.remote = true;
    if (this.sim.get(q.id) !== q) this.drop(s);
  }

  /** This game's copy of another player's squad keeps up with it. */
  private follow(s: Shared, dt: number, dist: number): void {
    const q = s.q, T = this.transport, here = !!q && this.sim.get(q.id) === q;
    if (s.ropes.length) mindRopes(this.sim, this, s.ropes, q, this.who(s.owner), dt);
    // Getting into this player's vehicle: it is theirs from here on.
    if (q && (T.taking === q || T.aboard.includes(q))) {
      this.take(s, false);
      return;
    }
    const quiet = this.now - s.heard;
    if (s.at === At.Gone || !s.alive) {
      if (q && here) loseMen(this.sim, q, 0);
      this.drop(s);
      if (quiet > SHARE.lost) this.forget(s);
      return;
    }
    if (quiet > SHARE.stale) {
      // Their game no longer sees to it. One nobody is near is forgotten.
      const left = here && s.at !== At.Aboard && !(s.bits & Bit.Stranded);
      if (left) {
        if (q!.ride) this.sim.breakOff(q!);
        this.take(s, true);
      } else if (quiet > SHARE.lost || s.bits & Bit.Stranded) {
        if (here) this.sim.remove(q!.id);
        this.forget(s);
      }
      return;
    }
    if (s.at === At.Aboard) {
      if (q && here) this.sim.takeAway(q);
      s.went = null;
      return;
    }
    if (dist > (here ? SHARE.far : SHARE.near)) {
      if (here) this.sim.remove(q!.id);
      this.drop(s);
      return;
    }
    this.show(s, here ? q : null);
  }

  /** On the ground near this player: where it should be, doing what it should be doing. */
  private show(s: Shared, here: Squad | null): void {
    const c = this.who(s.owner);
    let q = here;
    if (!q) {
      const q0 = s.q;
      if (q0 && q0.alive && c && s.at === At.Ground && Math.hypot(c.x - s.x, c.z - s.z) < 90) {
        // Out of the vehicle that brought it, if that is there to be seen.
        q0.alive = s.alive;
        s.ropes.push(...letOut(this.sim, this, q0, s, c, () => this.who(s.owner) ?? c));
        q = q0;
      } else {
        this.drop(s);
        q = this.sim.add(s.team, s.x, s.z, s.heading);
        q.alive = s.alive;
        s.q = q;
        this.of.set(q, s);
      }
      q.remote = true;
      s.went = { x: s.x, z: s.z };
    }
    Object.assign(q, { skill: s.skill, stranded: !!(s.bits & Bit.Stranded), eager: !!(s.bits & Bit.Eager) });
    if (q.alive & ~s.alive) loseMen(this.sim, q, s.alive);
    if (!q.ride && this.now >= s.shotUntil && s.alive & ~q.alive) this.sim.restore(q, s.alive);
    if (s.at === At.Boarding) {
      if (!q.ride && c) this.sim.board(q, cabinOf(() => this.who(s.owner) ?? c, sideOf(c, q.x, q.z)));
      return;
    }
    if (q.ride?.way === 'in') this.sim.breakOff(q);
    if (q.ride || !present(q)) return;
    const to = s.bits & Bit.Going ? { x: s.gx, z: s.gz } : { x: s.x, z: s.z };
    if (Math.hypot(q.x - s.x, q.z - s.z) > SHARE.drift) {
      // Lost touch with it (a way round something that is not there in their game, say).
      this.sim.remove(q.id);
      this.drop(s);
      return;
    }
    if (s.went && Math.hypot(s.went.x - to.x, s.went.z - to.z) < 1.5) return;
    s.went = to;
    if (Math.hypot(q.x - to.x, q.z - to.z) > 1.5) this.sim.order(q.id, to.x, to.z, !!(s.bits & Bit.Run), !!(s.bits & Bit.Jog));
  }

  /** This game's copy is gone; what is known of the squad stays. */
  private drop(s: Shared): void {
    if (s.q) this.of.delete(s.q);
    s.q = s.went = null;
    for (const o of s.ropes) o.free = true;
  }

  private forget(s: Shared): void {
    this.drop(s);
    this.list.delete(s.gid);
  }

  // ---- The wire ---------------------------------------------------------------------------------

  /** A newcomer should hear everything now. */
  greet(): void {
    this.dirty = true;
  }

  /** This player's squads for the others, when it is time to send them. */
  pack(): number[][] {
    if (!(this.dirty || this.wait <= 0) || this.now - this.sent < SHARE.burst) return [];
    this.dirty = false;
    this.sent = this.now;
    this.wait = SHARE.every;
    const r1 = (v: number) => Math.round(v * 10) / 10, out: number[][] = [];
    let k = 0;
    for (const s of this.list.values()) {
      if (this.theirs(s)) continue;
      if (k++ % PER === 0) out.push([]);
      out[out.length - 1].push(s.gid, s.ver, s.team, s.at, r1(s.x), r1(s.z), Math.round(s.heading * 100) / 100, s.alive, r1(s.gx), r1(s.gz), s.bits, s.skill, 0, 0, 0, 0);
    }
    return out;
  }

  /** Squads of this side known to be standing within `r` of a point. */
  standing(team: 0 | 1, x: number, z: number, r: number): number {
    let n = 0;
    for (const s of this.list.values()) if (s.team === team && s.at === At.Ground && count(s.alive) && Math.hypot(s.x - x, s.z - z) < r) n++;
    return n;
  }

  stand(x: number, z: number): number {
    return this.sim.stand(x, z);
  }

  footing(x: number, z: number): boolean {
    return this.sim.nav.open(Math.floor(x / NAV.cell), Math.floor(z / NAV.cell)) !== 0;
  }
}

// ---- What else a player has standing about ---------------------------------------------------------

/** An empty vehicle someone left standing. */
export interface ParkedAt {
  /** Its place in VEHICLE_CODES. */
  code: number;
  x: number;
  y: number;
  z: number;
  q: [number, number, number, number];
}

const PARKED = 8;
const MOST_HELD = 12;
const MOST_PARKED = 3;

/** The compounds a player is taking or holding (how far they have got, 1: held) and the vehicles they left standing, as at most 64 numbers. */
export function packPlaces(held: { id: string; v: number }[], parked: ParkedAt[]): number[] {
  const h = held.flatMap(({ id, v }) => {
    const at = id.split(':').map(Number);
    return at.length === 2 && at.every(Number.isSafeInteger) ? [[at[0], at[1], Math.round(v * 100) / 100]] : [];
  }).slice(0, MOST_HELD);
  const r2 = (v: number) => Math.round(v * 100) / 100, r4 = (v: number) => Math.round(v * 1e4) / 1e4;
  return [h.length, ...h.flat(), ...parked.slice(0, MOST_PARKED).flatMap((p) => [p.code, r2(p.x), r2(p.y), r2(p.z), ...p.q.map(r4)])];
}

export function unpackPlaces(m: number[]): { held: { id: string; v: number }[]; parked: ParkedAt[] } {
  const held: { id: string; v: number }[] = [], parked: ParkedAt[] = [];
  const n = Number.isInteger(m[0]) ? Math.max(0, Math.min(MOST_HELD, m[0])) : 0;
  let i = 1;
  for (let k = 0; k < n && i + 3 <= m.length; k++, i += 3) if (Number.isSafeInteger(m[i]) && Number.isSafeInteger(m[i + 1])) held.push({ id: `${m[i]}:${m[i + 1]}`, v: Math.max(0, Math.min(1, m[i + 2])) });
  for (; i + PARKED <= m.length && parked.length < MOST_PARKED; i += PARKED) {
    const [code, x, y, z, a, b, c, d] = m.slice(i, i + PARKED);
    parked.push({ code, x, y, z, q: [a, b, c, d] });
  }
  return { held, parked };
}
