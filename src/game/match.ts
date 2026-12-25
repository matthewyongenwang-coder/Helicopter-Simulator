import { NUKE } from '../data/nuke';
import { GAME_MODES, type GameModeId } from '../data/modes';
import { kindOf, type VehicleKind, type VehicleSpec } from '../data/vehicles';
import { FIGHTER_START_X, HEAVY_START_X, type Arena, type Zone } from '../world/arena';
import { along } from '../world/bases';
import type { SpawnPoint } from './game';

export type Team = 0 | 1;
export const TEAM_NAMES = ['West', 'East'] as const;
export const TEAM_COLORS = ['#4ba3ff', '#ff5a4e'] as const;

/** A player as the match sees them. */
export interface MatchPlayer {
  id: number;
  team: Team;
  x: number;
  y: number;
  z: number;
  /** Height above the ground (aircraft high overhead do not hold a zone). */
  agl: number;
  alive: boolean;
  /**
   * Still playing, but where they are now is not known (their latest position has not come
   * through). They hold what they held, a carried flag stays with them, and nothing else
   * changes on their account: no zone, pickup or capture.
   */
  stale?: boolean;
}

export const enum FlagState {
  Home = 0,
  Carried = 1,
  Dropped = 2,
}

export interface FlagInfo {
  state: FlagState;
  carrier: number;
  x: number;
  z: number;
}

export interface MatchState {
  scores: [number, number];
  timeLeft: number;
  ended: boolean;
  winner: -1 | Team;
  /** Capture zones: −1 held by West … +1 held by East; the owner, or −1 neutral. */
  zones: number[];
  owners: number[];
  flags: [FlagInfo, FlagInfo];
  /** Seconds until the next round once one has ended. */
  restartIn: number;
}

export type MatchEvent =
  | { type: 'score'; team: Team; text: string }
  | { type: 'captured'; zone: Zone; team: Team }
  | { type: 'flag'; team: Team; text: string }
  | { type: 'ended'; winner: -1 | Team };

/** How long a finished round's result stays up before the next begins, s. */
const RESTART = 15;
/** Zone capture: progress per second for one player, extra for each more (Domination and the hill). */
const CAPTURE_RATE = 0.12;
const CAPTURE_EXTRA = 0.05;
/** Highest above the ground a player can be and still count in a zone, m. */
const ZONE_AGL = 35;
/** Reach to pick up, return or capture a flag, m. */
const FLAG_REACH = 12;

/**
 * One match on the battlefield: two teams, a game mode, scores and the clock.
 * The player who has been in the room longest runs it (the same one who keeps the
 * weather): their game counts kills, holds zones and moves flags, and sends the
 * state to everyone else every second and on every change. Everyone else shows
 * what they are sent and only runs the clock between updates.
 */
export class Match {
  readonly def;
  state: MatchState;
  events: MatchEvent[] = [];
  /** The state changed in a way the others should hear about at once. */
  dirty = false;

  constructor(readonly mode: GameModeId, readonly arena: Arena) {
    this.def = GAME_MODES[mode];
    this.state = this.fresh();
  }

  private fresh(): MatchState {
    const n = this.zoneList().length;
    return {
      scores: [0, 0],
      timeLeft: this.def.timeLimit,
      ended: false,
      winner: -1,
      zones: new Array(n).fill(0),
      owners: new Array(n).fill(-1),
      flags: [this.homeFlag(0), this.homeFlag(1)],
      restartIn: 0,
    };
  }

  private homeFlag(team: Team): FlagInfo {
    const f = this.arena.bases[team].flag;
    return { state: FlagState.Home, carrier: 0, x: f.x, z: f.z };
  }

  /** The zones this mode is played over. */
  zoneList(): Zone[] {
    if (this.mode === 'dom') return this.arena.points;
    if (this.mode === 'koth') {
      const b = this.arena.points[1];
      return [{ ...b, name: 'The Hill', r: 120 }];
    }
    return [];
  }

  // ---- Spawning -------------------------------------------------------------------

  /**
   * Where a vehicle of this kind starts for a team: tanks and trucks in front of the base's
   * motor pool (spread out by slot), helicopters on its pads, jets on the arming pad at the
   * end of its runway. Each is also that kind's resupply point at the base.
   * Nobody can start at the other team's base.
   */
  spawnFor(team: Team, v: VehicleSpec, slot: number): SpawnPoint {
    return this.spawnForKind(team, kindOf(v), slot);
  }

  spawnForKind(team: Team, kind: VehicleKind, slot: number): SpawnPoint {
    const b = this.arena.bases[team];
    if (kind === 'jet') {
      // Three abreast, four deep, all on the arming pad at the runway's first threshold.
      const r = b.runway, col = (slot % 3) - 1, row = Math.floor(slot / 3) % 4;
      return { x: r.x + col * 14, z: r.z - 70 - row * 22, heading: r.heading, name: `${b.name} runway`, kind: 'runway' };
    }
    if (kind === 'ground') {
      // Five bays in front of the motor pool's doors, three deep.
      const g = b.garage, bay = slot % 5, row = Math.floor(slot / 5) % 3;
      const [x, z] = along(g.x, g.z, g.heading, -10 + row * 12, (bay - 2) * 11);
      return { x, z, heading: g.heading, name: `${b.name} motor pool`, kind: 'garage' };
    }
    const p = b.pads[slot % b.pads.length];
    return { x: p[0], z: p[1], heading: p[2], name: `${b.name} pad ${(slot % b.pads.length) + 1}`, kind: 'pad' };
  }

  /**
   * Where a heavy aircraft (bomber, gunship) starts for a team: already flying, 8 km out from
   * the middle on the team's own side, heading for the enemy. It is a long way in, so it takes
   * a while to reach the fight, and it has room to line up before anyone can get to it.
   * Spread north to south by slot so a few of them never start in one another.
   */
  heavyStart(team: Team, slot: number): SpawnPoint {
    return this.airStart(team, HEAVY_START_X, (slot % 5) - 2, 250);
  }

  /**
   * Where a fighter jet starts for a team: already flying, 6 km out from the middle on the
   * team's own side (1.4 km behind its runway), heading for the enemy, so it has a run in
   * before the fight. Twelve slots in a line north to south, 160 m apart.
   */
  fighterStart(team: Team, slot: number): SpawnPoint {
    return this.airStart(team, FIGHTER_START_X, (slot % 12) - 5.5, 160);
  }

  /** A start in the air `distance` m out on the team's side, `row` steps of `spacing` m north or south of its runway. */
  private airStart(team: Team, distance: number, row: number, spacing: number): SpawnPoint {
    const b = this.arena.bases[team];
    const sx = team === 0 ? -1 : 1;
    return { x: sx * distance, z: b.runway.z + row * spacing, heading: b.heading, name: `${b.name} approach`, kind: 'runway' };
  }

  /**
   * A start with nobody on it. Tries every slot in a random order, then the same slots a step
   * higher (for those that start in the air), and takes the first that is `gap` m clear of
   * everyone else; with none, the one with the most room.
   */
  static clearStart(slots: number, layers: number, step: number, gap: number, at: (slot: number) => SpawnPoint, height: (p: SpawnPoint) => number, others: { x: number; y: number; z: number }[], rnd = Math.random): { spot: SpawnPoint; up: number } {
    const from = Math.floor(rnd() * slots);
    let best: { spot: SpawnPoint; up: number } | null = null, room = -1;
    for (let layer = 0; layer < layers; layer++) {
      for (let k = 0; k < slots; k++) {
        const spot = at((from + k) % slots), up = layer * step, y = height(spot) + up;
        let near = Infinity;
        for (const o of others) near = Math.min(near, Math.hypot(o.x - spot.x, o.y - y, o.z - spot.z));
        if (near >= gap) return { spot, up };
        if (near > room) [best, room] = [{ spot, up }, near];
      }
    }
    return best!;
  }

  // ---- Running the match (the host only) ------------------------------------------

  /** A kill reported by its victim. */
  kill(killerTeam: Team | null, victimTeam: Team | null, killer: string, victim: string): void {
    const s = this.state;
    if (s.ended || killerTeam === null || victimTeam === null || killerTeam === victimTeam) return;
    if (this.mode === 'tdm') {
      s.scores[killerTeam]++;
      this.events.push({ type: 'score', team: killerTeam, text: `${killer} destroyed ${victim}` });
      this.dirty = true;
      this.checkEnd();
    }
  }

  /**
   * A nuclear bomb has burst: nobody holds anything any more. Every zone is neutral, both flags are
   * back home, and the side that dropped it takes what the mode gives for one (NUKE.bonus).
   */
  nuke(team: Team | null, name: string): void {
    const s = this.state;
    if (s.ended) return;
    s.zones.fill(0);
    s.owners.fill(-1);
    s.flags = [this.homeFlag(0), this.homeFlag(1)];
    this.dirty = true;
    if (team === null) return;
    const n = NUKE.bonus[this.mode] ?? 0;
    s.scores[team] += n;
    this.events.push({ type: 'score', team, text: `${name} dropped the B53 · +${n}` });
    this.checkEnd();
  }

  /** Advance the host's match by `dt`: zones, flags, the clock. */
  hostUpdate(dt: number, players: MatchPlayer[]): void {
    const s = this.state;
    if (s.ended) {
      s.restartIn -= dt;
      if (s.restartIn <= 0) {
        this.state = this.fresh();
        this.dirty = true;
      }
      return;
    }
    s.timeLeft = Math.max(0, s.timeLeft - dt);
    if (this.mode === 'koth' || this.mode === 'dom') this.zones(dt, players);
    if (this.mode === 'ctf') this.flags(players);
    this.checkEnd();
  }

  /**
   * Time the host's tab missed (hidden, no frames): the clock and any restart run on, but
   * nobody's position is known for that time, so objectives do not score.
   */
  catchUp(sec: number): void {
    if (sec <= 0) return;
    this.dirty = true;
    // Through as many ends and restarts as the time covers, none of it lost at a boundary.
    for (let guard = 0; sec > 1e-6 && guard < 1000; guard++) {
      const s = this.state;
      if (s.ended) {
        const d = Math.min(sec, s.restartIn);
        s.restartIn -= d;
        sec -= d;
        if (s.restartIn <= 1e-6) this.state = this.fresh();
      } else {
        const d = Math.min(sec, s.timeLeft);
        s.timeLeft -= d;
        sec -= d;
        this.checkEnd();
        if (!this.state.ended && sec > 1e-6) break; // cannot happen: the clock ran out
      }
    }
  }

  /** Others' games: only the clock runs between the host's updates. */
  clientUpdate(dt: number): void {
    const s = this.state;
    if (s.ended) s.restartIn = Math.max(0, s.restartIn - dt);
    else s.timeLeft = Math.max(0, s.timeLeft - dt);
  }

  private zones(dt: number, players: MatchPlayer[]): void {
    const s = this.state;
    this.zoneList().forEach((z, i) => {
      let w = 0, e = 0;
      for (const p of players) {
        if (p.stale || !p.alive || p.agl > ZONE_AGL || Math.hypot(p.x - z.x, p.z - z.z) > z.r) continue;
        if (p.team === 0) w++;
        else e++;
      }
      // Contested or empty: nothing moves. Otherwise the side present pulls it their way.
      if ((w > 0) !== (e > 0)) {
        const n = Math.max(w, e), dir = w > 0 ? -1 : 1;
        const before = s.zones[i];
        s.zones[i] = Math.max(-1, Math.min(1, before + dir * dt * (CAPTURE_RATE + CAPTURE_EXTRA * (n - 1))));
        const team: Team = dir < 0 ? 0 : 1;
        if (Math.abs(s.zones[i]) >= 1 && s.owners[i] !== team) {
          s.owners[i] = team;
          this.events.push({ type: 'captured', zone: z, team });
          this.dirty = true;
        } else if (s.owners[i] >= 0 && Math.sign(s.zones[i]) !== (s.owners[i] === 0 ? -1 : 1)) {
          // Pulled back past neutral: no longer anyone's.
          s.owners[i] = -1;
          this.dirty = true;
        }
      }
      // Points: Domination scores for every point held; the hill only while one side is alone on it.
      if (this.mode === 'dom' && s.owners[i] >= 0) s.scores[s.owners[i]] += dt;
      if (this.mode === 'koth' && (w > 0) !== (e > 0)) s.scores[w > 0 ? 0 : 1] += dt;
    });
  }

  private flags(players: MatchPlayer[]): void {
    const s = this.state, A = this.arena;
    for (const team of [0, 1] as Team[]) {
      const f = s.flags[team];
      const home = A.bases[team].flag;
      if (f.state === FlagState.Carried) {
        const c = players.find((p) => p.id === f.carrier);
        if (!c || !c.alive) {
          // The carrier is down or gone: the flag falls where they were.
          f.state = FlagState.Dropped;
          f.carrier = 0;
          this.events.push({ type: 'flag', team, text: `${TEAM_NAMES[team]} flag dropped` });
          this.dirty = true;
          continue;
        }
        // Where the carrier is now is not known: the flag stays with them, nothing more.
        if (c.stale) continue;
        f.x = c.x;
        f.z = c.z;
        // Home with it, while their own flag is safe: a capture.
        const own = s.flags[c.team], ownHome = A.bases[c.team].flag;
        if (own.state === FlagState.Home && Math.hypot(c.x - ownHome.x, c.z - ownHome.z) < FLAG_REACH * 1.5) {
          s.scores[c.team]++;
          s.flags[team] = this.homeFlag(team);
          this.events.push({ type: 'score', team: c.team, text: `${TEAM_NAMES[c.team]} captured the flag` });
          this.dirty = true;
          this.checkEnd();
        }
        continue;
      }
      for (const p of players) {
        if (p.stale || !p.alive || p.agl > 25 || Math.hypot(p.x - f.x, p.z - f.z) > FLAG_REACH) continue;
        if (p.team !== team) {
          f.state = FlagState.Carried;
          f.carrier = p.id;
          this.events.push({ type: 'flag', team, text: `${TEAM_NAMES[team]} flag taken` });
          this.dirty = true;
          break;
        }
        if (f.state === FlagState.Dropped) {
          s.flags[team] = this.homeFlag(team);
          this.events.push({ type: 'flag', team, text: `${TEAM_NAMES[team]} flag returned` });
          this.dirty = true;
          break;
        }
      }
      void home;
    }
  }

  private checkEnd(): void {
    const s = this.state, lim = this.def.scoreLimit;
    if (s.ended) return;
    const [w, e] = s.scores;
    if (w >= lim || e >= lim || s.timeLeft <= 0) {
      s.ended = true;
      s.winner = w === e ? -1 : w > e ? 0 : 1;
      s.restartIn = RESTART;
      this.events.push({ type: 'ended', winner: s.winner });
      this.dirty = true;
    }
  }

  // ---- The wire ---------------------------------------------------------------------

  /** Pack the state for the `match` event. */
  pack(): number[] {
    const s = this.state;
    const out = [r1(s.scores[0]), r1(s.scores[1]), Math.round(s.timeLeft), s.ended ? 1 : 0, s.winner, Math.round(s.restartIn)];
    for (let i = 0; i < s.zones.length; i++) out.push(Math.round(s.zones[i] * 100) / 100, s.owners[i]);
    for (const f of s.flags) out.push(f.state, f.carrier, Math.round(f.x), Math.round(f.z));
    return out;
  }

  /** Take the host's state. */
  unpack(m: number[]): void {
    const n = this.state.zones.length;
    if (m.length !== 6 + n * 2 + 8 || !m.every(Number.isFinite)) return;
    const s = this.state, wasEnded = s.ended;
    s.scores = [m[0], m[1]];
    s.timeLeft = m[2];
    s.ended = m[3] === 1;
    s.winner = m[4] === 0 || m[4] === 1 ? m[4] : -1;
    s.restartIn = m[5];
    for (let i = 0; i < n; i++) {
      s.zones[i] = Math.max(-1, Math.min(1, m[6 + i * 2]));
      s.owners[i] = m[7 + i * 2] === 0 || m[7 + i * 2] === 1 ? m[7 + i * 2] : -1;
    }
    for (let t = 0; t < 2; t++) {
      const o = 6 + n * 2 + t * 4;
      s.flags[t] = { state: m[o] as FlagState, carrier: m[o + 1], x: m[o + 2], z: m[o + 3] };
    }
    if (s.ended && !wasEnded) this.events.push({ type: 'ended', winner: s.winner });
  }

  takeEvents(): MatchEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }
}

const r1 = (v: number) => Math.round(v * 10) / 10;
