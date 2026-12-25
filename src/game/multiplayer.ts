import { PoseBuffer } from '../net/interp';
import type { Incoming, NetClient } from '../net/netClient';
import { ChatAllowance, cleanName, DAMAGE_ID, encodePose, Flag, isEvent, isPose, MAX_SHOTS, MAX_TRACKS, MSL_STRIDE, packDamage, SEND_RATE, SHOT_STRIDE, VEHICLE_CODES, type GameEvent, type PeerInfo, type WeatherSnap } from '../net/protocol';
import { AIRCRAFT } from '../data/aircraft';
import { GARRISON, MATCH_SQUADS, ROPE, SHARE } from '../data/squads';
import { LOADOUTS, PVP } from '../data/weapons';
import { ON_FOOT } from '../data/arms';
import { isFoot, isGround, kindOf, specFor, VEHICLES, type VehicleKind, type VehicleSpec } from '../data/vehicles';
import { GroundVehicle } from '../sim/ground';
import { FOOT, Soldier } from '../sim/soldier';
import { SEATS, type Lift } from './onFoot';
import { Jet } from '../sim/jet';
import { TEAM_NAMES, type MatchPlayer, type Team } from './match';
import type { Carrier } from './squadMatch';
import type { TrailState } from '../render/effects';
import { Fleet, RemoteAircraft, type RemotePose } from '../render/remoteView';
import { BOMB_CODE, BOMB_KINDS, type PilotTarget } from './combat';
import { armourFace } from './armour';

/** Hits on a ground vehicle share a message only from within this bearing (radians). */
const BEARING_BIN = (2 * Math.PI) / 180;
/** How far out along that bearing the message's origin is put: far enough that where the
 * target sees itself (a few metres from where this game sees it) barely turns it. */
const ORIGIN_OUT = 2000;
import { sizeOf, type Game } from './game';
import { packPlaces, unpackPlaces, type ParkedAt } from './squadShare';
import type { Helper } from './aid';
import { TREE_ID } from './trees';
import { NUKE_ID } from './nuke';
import { NUKE } from '../data/nuke';
import { roleOf } from '../render/soldierModel';

/**
 * Multiplayer on top of one Game: sends this aircraft's pose and what it
 * wrecks, and draws everyone else. Each pilot flies their own aircraft and
 * runs their own compounds (which shoot only at them); what is shared is where
 * everyone is and what has been destroyed, so the wrecks are the same for all.
 *
 * Pilots can fight (in a match the other team, in a singleplayer world others have
 * joined everyone or nobody, as it was set up). The shooter's game decides hits against where it draws the
 * other aircraft and sends them; the target's game applies the damage and,
 * when it goes down, says who did it. Each game also checks its own aircraft
 * against the others for mid-air collisions.
 *
 * What everyone sees is shared too: every round fired (so tracers and impacts
 * show for all), each missile's track while it flies (so a missile locked on
 * you is marked like a SAM), blasts, and each aircraft's smoke, fire and
 * explosion. The pilot who has been in the room longest keeps the clock and
 * the weather, so the time of day and the sky are the same for everyone.
 */

export interface Peer {
  id: number;
  name: string;
  buf: PoseBuffer;
  view: RemoteAircraft | null;
  /** Latest drawn position and heading, for the minimap and name tags. */
  x: number;
  y: number;
  z: number;
  heading: number;
  /** Has a pose to draw. */
  shown: boolean;
  destroyed: boolean;
  onGround: boolean;
  rotorN: number;
  /** Rotor disc radius for collisions, m. */
  discR: number;
  /** Half the hull's width, height and length: the box others bump into, m. */
  hx: number;
  hy: number;
  hz: number;
  swapTimer: number;
  /** Was wrecked as of the last pose (null before the first), to blow it up as it happens. */
  wasDestroyed: boolean | null;
  vx: number;
  vy: number;
  vz: number;
  health: number;
  trail: TrailState;
  /** What combat aims at and hits. */
  target: PilotTarget;
  /** Their team in a match (from their pose), and what they are in. */
  team: Team;
  /** A pose has arrived, so `team` is theirs rather than the default. */
  known: boolean;
  /** When the pose they are drawn from arrived (seconds, performance clock). */
  poseAt: number;
  vehicle: string;
  /** What it is just now: the Osprey changes. */
  kind: VehicleKind;
  /** On foot: what they hold and how they stand, their stride, and how long they have been down (−1: up). */
  man: { arm: number; pitch: number; kneel: number; roped: boolean; phase: number; dead: number };
  /** Empty vehicles they left standing about (a shared singleplayer world). */
  parked: (ParkedAt & { spec: VehicleSpec; heading: number; view: RemoteAircraft })[];
}

/** A player's game is running: heard from in the last HOST_AWAY seconds (a hidden tab sends nothing). */
export function running(heardAt: number, now: number): boolean {
  return now - heardAt < HOST_AWAY;
}

/**
 * The message a hit goes out in. Hits share one only when the target would judge them alike:
 * the same target, penetration and missile, and (on a ground vehicle) the same armour face,
 * worked out as the target does, from where the shot came and the way the vehicle faces.
 */
export function hitGroup(hit: { id: number; missile: boolean; pen?: number; fx?: number; fz?: number }, target?: { x: number; z: number; heading: number; vehicle: string; kind?: VehicleKind }): { key: string; fx?: number; fz?: number } {
  const pen = Math.round(hit.pen ?? 12);
  const head = `${hit.id}|${hit.missile ? 1 : 0}|${pen}`;
  const ground = !!target && Object.hasOwn(VEHICLES, target.vehicle) && (target.kind ?? kindOf(VEHICLES[target.vehicle])) === 'ground';
  if (!ground || hit.fx === undefined) return { key: `${head}|-`, fx: hit.fx, fz: hit.fz };
  // The target judges each message by its own pose and the one origin the message carries.
  // Hits share a message only when they came from the same bearing (to BEARING_BIN), and the
  // message carries that bearing as its origin, far out along it: whatever pose the target
  // has, it judges them all by exactly the direction they came from.
  const q = Math.round(Math.atan2(hit.fx - target.x, -(hit.fz! - target.z)) / BEARING_BIN);
  const a = q * BEARING_BIN;
  return { key: `${head}|b${q}`, fx: target.x + Math.sin(a) * ORIGIN_OUT, fz: target.z - Math.cos(a) * ORIGIN_OUT };
}

/** The falling nuclear bomb's id among the targets. */
export const BOMB_TARGET = -53;
/** Pilots further than this are not drawn (they would be specks); they still show on the minimap. */
const DRAW_RANGE = 6000;
/** Someone on foot is not drawn beyond this, m. */
const MAN_RANGE = 1500;
/** Other players' hulls are solid within this distance, m. */
const SOLID_RANGE = 400;
/** Seconds without a pose before a player counts as away (a hidden tab), for who runs the match. */
const HOST_AWAY = 3;
/** Damage to buildings goes out this often, s. */
const DAMAGE_SEND = 0.1;
/** Seconds after a join before the collapses and damage are sent a second time. */
const REPLAY_AGAIN = 8;
/** Rounds and missile tracks go out this often, s. */
const SHOT_SEND = 0.1;
const TRACK_SEND = 0.1;
/** The room's clock and weather go out this often, s. */
const WEATHER_SEND = 2.5;

export class Multiplayer {
  readonly peers = new Map<number, Peer>();
  /** Short notices for the HUD (joins, leaves, connection). */
  onNotice: ((text: string, kind: 'ok' | 'info' | 'warn') => void) | null = null;
  /** Another player typed something in the chat. */
  onChat: ((from: Peer, text: string) => void) | null = null;
  /** Players whose chat is not to be shown, by name in small letters. */
  readonly muted = new Set<string>();
  private readonly chat = new ChatAllowance();
  private sendTimer = 0;
  private gunRecent = 0;
  /** Hits scored on each pilot, summed until the next send. */
  /**
   * Hits waiting to go out, grouped by target, penetration, missile and the armour face they
   * meet: the target judges armour once per message, so unlike hits never share one.
   */
  private hitAcc = new Map<string, { to: number; a: number; c: number; m: boolean; p: number; fx?: number; fz?: number }>();
  private hitTimer = 0;
  /** Missiles locked on this aircraft by other pilots, until they should have arrived. */
  private threats: { from: number; until: number }[] = [];
  private lastHit: { id: number; at: number } | null = null;
  private shotTimer = 0;
  private trackTimer = 0;
  private tracksSent = 0;
  private weatherTimer = 0;
  private weatherRev: number;
  /** Wall-clock time of the last update, to catch the weather up after a hidden tab. */
  private lastWall = performance.now();
  /** Seconds this tab drew no frames before this one, and when that gap began. */
  private matchGap = 0;
  private gapFrom = 0;
  /** When the last match snapshot from the host arrived (seconds, performance clock). */
  private snapshotAt = -Infinity;
  /** The last stretch this tab drew no frames (seconds, performance clock). */
  private awayFrom = 0;
  private awayTo = 0;
  private wasDown = false;
  private readonly tmp = new Array<number>(10).fill(0);
  private readonly pose: RemotePose = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, rotorN: 0, powered: false, destroyed: false, rotorOk: true, tailRotorOk: true, turretYaw: 0, gunPitch: 0, gearDown: false, afterburner: false, form: 'heli', onWheels: false, onGround: false, firing: false };
  /** Seconds since welcome, until a team is picked. */
  private teamClock = -1;
  /** A team has been picked for this player (automatically, or from the menu). */
  teamPicked = false;
  private matchTimer = 0;
  private placeTimer = 0;
  private placeMark = '';
  private squadTimer = 0;
  private squadSent = -Infinity;
  /** Players who have left, until their id joins again (the relay reuses ids). */
  private departed = new Set<number>();
  /** Buildings down in this match, by anyone: a player who joins later is told about them. */
  private collapsed = new Set<string>();
  /** Collapses waiting to go out, a few a frame. */
  private collapseOut: string[] = [];
  /** Of those, the ones sent only because someone joined. */
  private oldNews = new Set<string>();
  /** Earlier damage to buildings waiting to go out to someone who joined. */
  private damageOut: GameEvent[] = [];
  private damageTimer = 0;
  /** When the collapses and damage go out once more after a join (0: not due). */
  private replayAgainAt = 0;
  /** Auto-balance put this player on a team. */
  onTeam: (() => void) | null = null;

  /** Draws everyone else's vehicles. */
  private get fleet(): Fleet {
    return Fleet.of(this.game.engine);
  }

  constructor(private game: Game, readonly client: NetClient) {
    game.combat.recordShots = true;
    game.online = true;
    game.buildings.share = true;
    game.mates = () => this.mates();
    game.others = () => [...this.peers.values()].filter((p) => p.shown);
    this.weatherRev = game.weather.revision;
    const N = game.nukes;
    N.send = (id) => {
      if (this.peers.size) this.client.send({ t: 'ev', e: { k: 'bld', id } });
    };
    N.onBurst = (b) => {
      if (this.hosting) game.match?.nuke(this.teamOf(b.by), b.mine ? this.client.name : this.peers.get(b.by)?.name ?? 'A pilot');
    };
    // Killed by somebody's bomb is killed by them.
    game.onNukeHit = (b, harm) => {
      if (harm > 0 && !b.mine && this.peers.has(b.by)) this.lastHit = { id: b.by, at: performance.now() / 1000 };
    };
    if (game.share) {
      // Only a match has sides to pick.
      this.teamPicked = true;
      game.garrisons.manned = (c) => game.share!.manned(c) || this.seesTo(c.site.x, c.site.z);
    }
    const foot = game.foot;
    foot.lift = () => this.liftHere();
    foot.board = (l) => {
      const p = this.peers.get(l.id);
      if (!p) return;
      foot.ride(l.id);
      this.rideName = p.name;
      this.client.send({ t: 'ev', e: { k: 'rd', to: l.id, on: true } });
    };
    foot.leave = () => this.getOut();
  }

  /** Whose vehicle this player rides in, for when they are gone from the list. */
  private rideName = '';

  /** A team mate's vehicle close enough to climb into, standing still. */
  private liftHere(): Lift | null {
    const g = this.game, b = g.foot.body;
    if (!b || !g.friend(g.team)) return null;
    let best: Lift | null = null, d: number = SEATS.ride;
    for (const p of this.peers.values()) {
      if (!p.shown || p.destroyed || !g.friend(p.team) || p.kind === 'foot' || p.kind === 'jet') continue;
      if (Math.hypot(p.vx, p.vy, p.vz) > SEATS.slow || Math.abs(p.y - p.hy - b.feet) > 2.5) continue;
      const dx = b.pos.x - p.x, dz = b.pos.z - p.z, c = Math.cos(p.heading), s = Math.sin(p.heading);
      const gap = Math.hypot(Math.max(0, Math.abs(dx * c + dz * s) - p.hx), Math.max(0, Math.abs(-dx * s + dz * c) - p.hz));
      if (gap >= d) continue;
      d = gap;
      best = { id: p.id, name: p.name, vehicle: p.vehicle };
    }
    return best;
  }

  /** Out of a team mate's vehicle: beside it on the ground, or down a rope from a low hover. Returns why not, or null. */
  private getOut(): string | null {
    const g = this.game, p = this.peers.get(g.foot.riding);
    if (!p || !p.shown) {
      this.dropOff(null);
      return null;
    }
    const speed = Math.hypot(p.vx, p.vz), under = p.y - p.hy;
    if (p.kind === 'ground' || p.onGround) {
      if (speed > SEATS.slow) return 'Wait until it stops';
      const spec = specFor(p.vehicle, p.kind) ?? AIRCRAFT.medium;
      const at = g.foot.beside(p, p.heading, Math.max(g.env.ground(p.x, p.z), under), spec);
      if (!at) return 'No room to get out here';
      this.dropOff({ x: at.x, y: at.y!, z: at.z, roped: false });
      return null;
    }
    const agl = under - Math.max(0, g.env.ground(p.x, p.z));
    if (p.kind !== 'heli' || agl > ROPE.max || speed > ROPE.drift || Math.abs(p.vy) > ROPE.climb * 1.5) return `Land, or hover below ${ROPE.max} m for the rope`;
    const side = p.hx + 0.35;
    this.dropOff({ x: p.x + Math.cos(p.heading) * side, y: under - 1.2, z: p.z + Math.sin(p.heading) * side, roped: true });
    return null;
  }

  /** The ride is over. `at` null: where the vehicle was last, on the ground. */
  private dropOff(at: { x: number; y: number; z: number; roped: boolean } | null): void {
    const g = this.game, id = g.foot.riding, b = g.foot.body;
    if (this.peers.has(id)) this.client.send({ t: 'ev', e: { k: 'rd', to: id, on: false } });
    if (at) g.foot.alight(at, at.roped);
    else if (b) g.foot.alight({ x: b.pos.x, y: Math.max(0, g.env.ground(b.pos.x, b.pos.z)), z: b.pos.z }, false);
  }

  /** A rope for every player on their way down one, from the helicopter over them to the ground. */
  private hangRopes(): void {
    const g = this.game, out = g.playerRopes, me = g.foot.body, pilot = g.mode === 'fly' && g.kind === 'heli' ? g.sim.body : null;
    out.length = 0;
    const hang = (x: number, y: number, z: number) => {
      let top = pilot && Math.hypot(pilot.pos.x - x, pilot.pos.z - z) < 8 && pilot.pos.y > y ? pilot.pos.y : 0;
      for (const p of this.peers.values()) if (p.shown && !p.destroyed && p.kind === 'heli' && p.y > y && Math.hypot(p.x - x, p.z - z) < 8) top = Math.max(top, p.y);
      const floor = Math.max(0, g.env.ground(x, z));
      if (top) out.push({ x, y: top, z, fx: x, fy: floor, fz: z, out: 1, open: true, side: 1, face: 0, free: false, v: 0 });
    };
    if (me?.roped && !g.foot.riding) hang(g.renderPos.x, g.renderPos.y, g.renderPos.z);
    for (const p of this.peers.values()) if (p.shown && p.kind === 'foot' && p.man.roped) hang(p.x, p.y, p.z);
  }

  /** Riding along: where the vehicle goes this player goes, and what happens to it happens to them. */
  private rideAlong(): void {
    const g = this.game, f = g.foot;
    if (!f.riding) return;
    const p = this.peers.get(f.riding), b = f.body;
    if (!b || b.destroyed) f.stay();
    else if (!p || !p.shown || p.kind === 'foot') {
      // They left, or got out themselves.
      this.dropOff(null);
      this.onNotice?.(`${this.rideName} has left the vehicle`, 'info');
    } else if (p.destroyed) {
      f.stay();
      b.takeHit(2, `Went down with ${p.name}`);
    } else f.aboard(p, Math.max(p.hx, p.hz));
  }

  /** This game keeps the room's clock and weather: nobody here has been in the room longer. */
  get keepsWeather(): boolean {
    for (const id of this.peers.keys()) if (id < this.client.id) return false;
    return true;
  }

  /**
   * The player who runs the match: the one longest in the room whose game is running. A
   * tab that stops drawing (hidden) stops sending poses, and after HOST_AWAY seconds the
   * next player stands in for it until it is back, so captures and the clock go on.
   */
  private get hostId(): number {
    let id = this.client.id;
    const now = performance.now() / 1000;
    for (const p of this.peers.values()) if (p.id < id && this.active(p, now)) id = p.id;
    return id;
  }

  /**
   * Who stood in for this game at `at`, while its tab was away: the longest-present other
   * player running then, judged by what had arrived from each by that moment, in arrival
   * order (not by now: the stand-in may itself have gone quiet since; and not by what the
   * inbox has handed over yet, which can hold poses back). `sender` sent something at `at`.
   */
  private standInAt(at: number, sender: number): number | null {
    let id: number | null = null;
    for (const p of this.peers.values()) {
      const seen = p.id === sender ? at : this.client.heardBy(p.id, at);
      if ((id === null || p.id < id) && seen <= at && running(seen, at)) id = p.id;
    }
    return id;
  }



  /**
   * A message from the player running the match, or from the one who stood in for this game
   * while its tab was away (it takes up the match where they left it).
   */
  private fromHost(from: number, at: number): boolean {
    return (!this.hosting && from === this.hostId) || (at >= this.awayFrom && at <= this.awayTo && from === this.standInAt(at, from));
  }

  private active(p: Peer, now = performance.now() / 1000): boolean {
    return running(this.client.heardFrom(p.id), now);
  }

  /** This game runs the match. */
  get hosting(): boolean {
    return this.client.status === 'online' && this.hostId === this.client.id;
  }

  /** Players on each team, this one included. */
  teamCounts(): [number, number] {
    const n: [number, number] = [0, 0];
    n[this.game.team]++;
    for (const p of this.peers.values()) n[p.team]++;
    return n;
  }

  /** Change team (from the menu). The next spawn is at the new team's base. */
  setTeam(t: Team): void {
    this.game.team = t;
    this.teamPicked = true;
  }

  /** Pilots in the room, this one included. */
  get count(): number {
    return this.peers.size + 1;
  }

  update(dt: number): void {
    const now = performance.now() / 1000;
    // A hidden tab draws no frames: run the clock on through the gap like everyone else's.
    const wall = performance.now(), gap = (wall - this.lastWall) / 1000 - dt;
    this.lastWall = wall;
    if (gap > 1) this.game.weather.skip(gap);
    this.matchGap = gap > 1 ? gap : 0;
    this.gapFrom = now - dt - this.matchGap;
    if (this.matchGap > 0) {
      this.awayFrom = this.gapFrom;
      this.awayTo = now;
    }
    for (const m of this.client.take()) this.receive(m);
    this.forwardLocalEvents(dt);
    this.sendHits(dt);
    this.sendShots(dt);
    this.sendTracks(dt);
    this.syncWeather(dt);
    this.sendPose(dt);
    this.drawPeers(dt, now);
    this.rideAlong();
    this.hangRopes();
    this.solidPeers();
    this.collide(dt);
    this.watchOwnAircraft(now);
    this.pickTeam(dt);
    this.runMatch(dt);
    this.runShare(dt);
    this.sendCollapses();
    this.sendDamage(dt);
  }

  /** Shortly after joining, take the smaller team (the menu can change it). */
  private pickTeam(dt: number): void {
    if (this.teamPicked || this.client.status !== 'online') return;
    // Already out, now or before (a start straight into flight before the room answered, and
    // perhaps back in the menu since): the vehicle is at this team's base, so this team it is.
    if (this.game.mode === 'fly' || this.game.flownInMatch) {
      this.lockTeam();
      return;
    }
    if (this.teamClock < 0) this.teamClock = 0;
    this.teamClock += dt;
    // Wait to hear every player's team (a few seconds at most for one that stays silent).
    if (this.teamClock < 1.5 || (!this.teamsKnown && this.teamClock < 6)) return;
    // Someone still unheard after that: their side is unknown, so balancing would be a guess.
    // Keep the current team (the menu can change it).
    if (this.teamsKnown) this.chooseTeam();
    else this.lockTeam();
  }

  /** Every player here has sent a pose, so their teams are real. */
  private get teamsKnown(): boolean {
    for (const p of this.peers.values()) if (!p.known) return false;
    return true;
  }

  /**
   * Settle the team now, before a first spawn. With every player's team known, auto-balance
   * picks; otherwise (not online yet, or a pose still to come) the current team is kept, so
   * the vehicle never starts at one base while the player belongs to the other. The menu can
   * still change sides.
   */
  ensureTeam(): void {
    if (this.teamPicked) return;
    if (this.client.status === 'online' && this.teamsKnown) this.chooseTeam();
    else this.lockTeam();
  }

  /** Keep the current team, auto-balance or not. */
  private lockTeam(): void {
    this.teamPicked = true;
    this.onNotice?.(`You are on the ${TEAM_NAMES[this.game.team]} team`, 'info');
  }

  private chooseTeam(): void {
    const n: [number, number] = [0, 0];
    for (const p of this.peers.values()) n[p.team]++;
    this.game.team = n[0] < n[1] ? 0 : n[1] < n[0] ? 1 : ((this.client.id & 1) as Team);
    this.teamPicked = true;
    this.onNotice?.(`You are on the ${TEAM_NAMES[this.game.team]} team`, 'info');
    this.onTeam?.();
  }

  /** A player as the squads see them; null when they are not out in the match. */
  private carrier(id: number): Carrier | null {
    const g = this.game;
    if (id === this.client.id) {
      if (g.mode !== 'fly' || g.foot.riding) return null;
      const b = g.sim.body;
      return { x: b.pos.x, y: b.pos.y, z: b.pos.z, heading: b.att.heading, spec: g.aircraft, team: g.team, speed: b.vel.len(), agl: b.tel.radarAlt, onGround: b.tel.onGround, heli: b.kind === 'heli', alive: !b.destroyed, stale: false };
    }
    const p = this.peers.get(id);
    if (!p) return null;
    const fresh = running(p.poseAt, performance.now() / 1000);
    if (fresh && !p.shown) return null;
    const spec = specFor(p.vehicle, p.kind) ?? AIRCRAFT.medium;
    return { x: p.x, y: p.y, z: p.z, heading: p.heading, spec, team: p.team, speed: Math.hypot(p.vx, p.vy, p.vz), agl: p.y - Math.max(0, g.env.ground(p.x, p.z)) - 2, onGround: p.onGround, heli: p.kind === 'heli', alive: fresh ? !p.destroyed : true, stale: !fresh };
  }

  /** The squads: this game's own part in them, and the list from whoever runs the match. */
  private runSquads(dt: number): void {
    const S = this.game.squadMatch;
    if (!S || this.client.status !== 'online') return;
    const now = performance.now() / 1000, hosting = this.hosting;
    // This player's fire spares their own side's squads.
    this.game.combat.side = this.game.team;
    S.update(dt, now, this.client.id, this.game.team, hosting, (id) => this.carrier(id), this.matchGap);
    if (!hosting) {
      for (const e of S.asks.splice(0)) this.client.send({ t: 'ev', e });
      return;
    }
    this.squadTimer -= dt;
    if ((!S.dirty && this.squadTimer > 0) || now - this.squadSent < MATCH_SQUADS.burst) return;
    S.dirty = false;
    this.squadSent = now;
    this.squadTimer = MATCH_SQUADS.every;
    if (this.peers.size) this.client.send({ t: 'ev', e: { k: 'sq', s: S.pack() } });
  }

  /** Someone here longer than this player is out near a compound: its soldiers are for their game to put out. */
  private seesTo(x: number, z: number): boolean {
    for (const p of this.peers.values()) if (p.id < this.client.id && p.shown && this.active(p) && Math.hypot(p.x - x, p.z - z) < GARRISON.near - 100) return true;
    return false;
  }

  /** A singleplayer world others may join: this player's squads to them and theirs to this game, and the compounds and empty vehicles likewise. */
  private runShare(dt: number): void {
    const g = this.game, S = g.share;
    if (!S) return;
    const online = this.client.status === 'online', c = g.combat;
    c.shared = this.peers.size > 0;
    c.company = this.peers.size ? (x, z, r) => {
      for (const p of this.peers.values()) if (p.shown && Math.hypot(p.x - x, p.z - z) < r) return true;
      return false;
    } : null;
    S.update(dt, performance.now() / 1000, this.client.id, online, g.renderPos.x, g.renderPos.z, (id) => this.carrier(id));
    const asks = S.asks.splice(0);
    this.placeTimer -= dt;
    if (!online || !this.peers.size) return;
    for (const e of asks) this.client.send({ t: 'ev', e });
    for (const s of S.pack()) this.client.send({ t: 'ev', e: { k: 'sq', s } });
    const parked = g.foot.parked, mark = `${parked.length} ${g.holds.mine.size}`;
    if (this.placeTimer > 0 && mark === this.placeMark) return;
    this.placeTimer = SHARE.every;
    this.placeMark = mark;
    const left = parked.filter((p) => !p.sim.body.destroyed).map((p): ParkedAt => {
      const b = p.sim.body;
      return { code: (VEHICLE_CODES as readonly string[]).indexOf(p.data.id), x: b.pos.x, y: b.pos.y, z: b.pos.z, q: [b.q.x, b.q.y, b.q.z, b.q.w] };
    });
    this.client.send({ t: 'ev', e: { k: 'match', m: packPlaces([...g.holds.mine].map((o) => ({ id: o.site.id, v: o.held ? 1 : o.taking })), left) } });
  }

  /** What another player holds, and the vehicles they have left standing. */
  private takePlaces(p: Peer, m: number[]): void {
    const { held, parked } = unpackPlaces(m);
    for (const h of held) this.game.holds.told(h.id, h.v);
    const old = p.parked;
    p.parked = parked.flatMap((v, k) => {
      const id = VEHICLE_CODES[v.code], spec = id && Object.hasOwn(VEHICLES, id) ? VEHICLES[id] : null;
      if (!spec || isFoot(spec)) return [];
      const [x, y, z, w] = v.q, view = old[k]?.view ?? new RemoteAircraft(this.fleet, this.game.effects, this.game.env, id);
      if (view.aircraftId !== id) view.setAircraft(id);
      return [{ ...v, spec, heading: Math.atan2(-2 * (x * z + w * y), 1 - 2 * (x * x + y * y)), view }];
    });
    for (const o of old) if (!p.parked.some((n) => n.view === o.view)) o.view.dispose();
  }

  /** Other players' empty vehicles, standing as they were left. */
  private drawParked(): void {
    const me = this.game.renderPos, pose = this.pose;
    for (const p of this.peers.values()) {
      for (const v of p.parked) {
        v.view.visible = Math.hypot(v.x - me.x, v.y - me.y, v.z - me.z) < DRAW_RANGE;
        const kind = kindOf(v.spec);
        Object.assign(pose, {
          x: v.x, y: v.y, z: v.z, vx: 0, vy: 0, vz: 0, qx: v.q[0], qy: v.q[1], qz: v.q[2], qw: v.q[3], rotorN: 0, powered: false, destroyed: false, rotorOk: true, tailRotorOk: true,
          turretYaw: 0, gunPitch: 0, gearDown: true, afterburner: false, form: kind === 'foot' ? 'heli' : kind, onWheels: false, onGround: true, firing: false,
        });
        v.view.update(pose);
      }
    }
  }

  /** The host runs the match and sends it out; everyone else follows. */
  private runMatch(dt: number): void {
    const m = this.game.match;
    if (!m) return;
    this.runSquads(dt);
    if (!this.hosting) {
      m.clientUpdate(dt);
      return;
    }
    const g = this.game, b = g.sim.body;
    const players: MatchPlayer[] = [];
    if (g.mode === 'fly' && !g.foot.riding) players.push({ id: this.client.id, team: g.team, x: b.pos.x, y: b.pos.y, z: b.pos.z, agl: b.tel.radarAlt, alive: !b.destroyed });
    const now = performance.now() / 1000;
    for (const p of this.peers.values()) {
      // A game that has stopped (a hidden tab) is out of the match for now. One still running
      // whose latest position has not come through is in it, but marked stale: it keeps a
      // carried flag and takes nothing new.
      if (!this.active(p, now)) continue;
      const fresh = running(p.poseAt, now);
      // A fresh pose in the hangar is out of the match; a stale one says nothing about where
      // they are, in the hangar or wrecked, so they are held as they were (alive, stale).
      if (fresh && !p.shown) continue;
      players.push({ id: p.id, team: p.team, x: p.x, y: p.y, z: p.z, agl: p.y - Math.max(0, g.env.ground(p.x, p.z)) - 2, alive: fresh ? !p.destroyed : true, stale: !fresh });
    }
    // A hidden tab draws no frames: the clock and any restart run on through the gap, before
    // this frame's objectives (a round that ran out meanwhile takes no points now). Time a
    // snapshot from the previous host already covered (authority moved here meanwhile) is not counted twice.
    if (this.matchGap > 0) {
      const from = Math.max(this.gapFrom, this.snapshotAt);
      m.catchUp(Math.min(1800, Math.max(0, this.gapFrom + this.matchGap - from)));
    }
    m.hostUpdate(dt, g.squadMatch ? players.concat(g.squadMatch.holders()) : players);
    this.matchTimer -= dt;
    if ((m.dirty || this.matchTimer <= 0) && this.client.status === 'online') {
      m.dirty = false;
      this.matchTimer = 1;
      if (this.peers.size) this.client.send({ t: 'ev', e: { k: 'match', m: m.pack() } });
    }
  }

  /** Buildings this game brought down: everyone else's comes down too. */
  private sendCollapses(): void {
    const g = this.game;
    for (const id of g.collapsedHere.splice(0)) {
      this.collapsed.add(id);
      if (this.peers.size) this.collapseOut.push(id);
    }
    if (!this.peers.size || this.client.status !== 'online') return;
    // The relay gives no receipt, and a stalled link can still deliver a burst it drops part
    // of: a few seconds after a join the whole set goes out once more (a collapse that already
    // happened changes nothing).
    if (this.replayAgainAt && performance.now() / 1000 >= this.replayAgainAt) {
      this.replayAgainAt = 0;
      if (this.hosting) this.replayBuildings(false);
    }
    // Paced to what the relay allows each second, after the game's own events; the rest wait.
    for (const id of this.collapseOut.splice(0, this.client.spareEvents)) this.client.send({ t: 'ev', e: { k: 'bld', id, ...(this.oldNews.delete(id) ? { q: true } : {}) } });
  }

  /** Holes this player made and how far each building has gone: everyone else's go the same way. */
  private sendDamage(dt: number): void {
    const B = this.game.buildings;
    this.damageTimer -= dt;
    // With nobody to tell, or no link, it is let go: whoever joins is sent the lot.
    if (!this.peers.size || this.client.status !== 'online') {
      B.takeShared();
      this.damageOut.length = 0;
      return;
    }
    if (this.damageTimer <= 0 && this.client.spareEvents > 0) {
      this.damageTimer = DAMAGE_SEND;
      for (const e of packDamage(B.takeShared())) this.client.send({ t: 'ev', e });
    }
    for (const e of this.damageOut.splice(0, this.client.spareEvents)) this.client.send({ t: 'ev', e });
  }

  /** Queue every collapse of the match, and the damage to what still stands, to go out. */
  private replayBuildings(again: boolean): void {
    // Some that others brought down may be known only from the damage adding up.
    for (const b of this.game.buildings.fallen()) this.collapsed.add(b.id);
    const waiting = new Set(this.collapseOut);
    for (const id of this.collapsed) {
      if (waiting.has(id)) continue;
      this.collapseOut.push(id);
      this.oldNews.add(id);
    }
    this.damageOut = packDamage(this.game.buildings.allShared(), true);
    for (const id of this.game.nukes.news()) this.client.send({ t: 'ev', e: { k: 'bld', id, q: true } });
    if (again) this.replayAgainAt = performance.now() / 1000 + REPLAY_AGAIN;
  }

  /** The falling bomb as something to lock on to and hit. Its id is nobody's. */
  private readonly bombTarget: PilotTarget = { id: BOMB_TARGET, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, radius: NUKE.target.radius, alive: true, air: true };

  /** Pilots shown, for combat to aim at and hit: none on this player's own side. */
  private refreshTargets(): void {
    const list: PilotTarget[] = [];
    for (const p of this.peers.values()) if (p.shown && !this.game.friend(p.team)) list.push(p.target);
    // A nuclear bomb on its way down can be shot to pieces, by anyone it is not for.
    const b = this.game.nukes.bomb, T = this.bombTarget;
    if (b && !b.mine && !this.game.friend(this.teamOf(b.by) ?? (this.game.team === 0 ? 1 : 0))) {
      const f = b.fall;
      Object.assign(T, { x: f.x, y: f.y, z: f.z, vx: f.vx, vy: f.vy, vz: f.vz });
      list.push(T);
    }
    this.game.combat.pilots = list;
  }

  /** Leave the room and remove everyone else's aircraft. */
  dispose(): void {
    this.client.close();
    this.clearPeers();
    this.fleet.hide();
    this.game.others = this.game.mates = null;
    this.game.nukes.send = this.game.nukes.onBurst = this.game.onNukeHit = null;
    const foot = this.game.foot;
    foot.stay();
    this.game.playerRopes.length = 0;
    this.game.footfall.length = 0;
    foot.lift = foot.board = foot.leave = null;
    this.game.env.colliders.clearMoving();
    this.game.garrisons.manned = null;
    const c = this.game.combat;
    c.shared = false;
    c.company = null;
    c.recordShots = false;
    c.firedRounds.length = 0;
    this.game.weather.follower = false;
  }

  // ---- Incoming -----------------------------------------------------------------------

  private receive({ at, msg }: Incoming): void {
    switch (msg.t) {
      case 'welcome': {
        this.clearPeers();
        this.game.nukes.me = this.client.id;
        this.departed.clear();
        for (const p of msg.peers) this.addPeer(p);
        const c = this.game.combat;
        for (const key of msg.parts) {
          const k = key.lastIndexOf(':');
          const i = Number(key.slice(k + 1));
          if (k > 0 && Number.isInteger(i)) c.applyRemotePart(key.slice(0, k), i);
        }
        msg.cmps.forEach((id, k) => c.applyRemoteCompound(id, Number(msg.ages?.[k]) || 0));
        // Back after a lost link: what this player did meanwhile, nobody here has heard.
        if (msg.peers.length) this.damageOut.push(...packDamage(this.game.buildings.allShared(true), true));
        const others = msg.peers.length;
        this.onNotice?.(others ? `Online · ${others} other player${others === 1 ? '' : 's'} here` : 'Online · waiting for other players', 'ok');
        break;
      }
      case 'join':
        // The relay may give a newcomer the id of someone who left: nothing of theirs carries over.
        this.departed.delete(msg.id);
        {
          // Added whether or not anyone is listening for the notice.
          const peer = this.addPeer(msg);
          this.onNotice?.(`${peer.name} joined`, 'info');
        }
        // The newcomer takes on this room's time and sky, and the match, straight away.
        if (this.keepsWeather) {
          this.weatherTimer = 0;
          this.matchTimer = 0;
          this.squadTimer = 0;
        }
        // And every game here tells them of its own squads, and what it holds.
        this.game.share?.greet();
        this.placeTimer = 0;
        break;
      case 'leave': {
        this.departed.add(msg.id);
        const p = this.peers.get(msg.id);
        if (p) {
          this.removePeer(p);
          this.onNotice?.(`${p.name} left`, 'info');
        }
        break;
      }
      case 'lost':
        this.clearPeers();
        this.onNotice?.('Connection lost · reconnecting', 'warn');
        break;
      case 'full':
        this.onNotice?.('That room is full', 'warn');
        break;
      case 'p':
        // A pose that trails its player's leaving would bring them back: ignore it.
        if (isPose(msg) && !this.departed.has(msg.from)) {
          const peer = this.peers.get(msg.from) ?? this.addPeer({ id: msg.from, name: 'Pilot' });
          peer.buf.push(at, msg);
          peer.team = msg.f & Flag.TeamEast ? 1 : 0;
          peer.known = true;
          peer.poseAt = Math.max(peer.poseAt, at);
        }
        break;
      case 'ev':
        if (isEvent(msg)) this.applyEvent(msg.e, msg.from, at);
        break;
      default:
        break;
    }
  }

  /** Say something to everyone in the room. What stopped it, or null once it is on its way. */
  say(text: string): 'offline' | 'fast' | null {
    if (this.client.status !== 'online') return 'offline';
    if (!this.chat.take(performance.now() / 1000)) return 'fast';
    this.client.send({ t: 'ev', e: { k: 'say', s: text } });
    return null;
  }

  private applyEvent(e: GameEvent, from: number, at: number): void {
    const g = this.game;
    switch (e.k) {
      case 'part': g.combat.applyRemotePart(e.id, e.i); break;
      case 'cmp': g.combat.applyRemoteCompound(e.id); break;
      case 'boom':
        g.injected.push({ type: 'explosion', x: e.x, y: e.y, z: e.z, size: Math.min(7, Math.max(0.1, e.s)), remote: true });
        g.combat.remoteBlast(from, e.x, e.y, e.z);
        if (!g.friend(this.teamOf(from)!)) g.combat.blastDrone(e.x, e.y, e.z, e.s);
        break;
      case 'wx':
        // From whoever keeps the room's weather (anyone here longer than this game), or a change made by hand.
        if (e.set || from < this.client.id) {
          g.weather.apply({ hour: e.h, mode: e.m, target: e.tg, previous: e.pv, blend: e.b, hold: e.hd, t: e.t, windDir: e.wd, windSpeed: e.ws, from: e.fr, to: e.to });
          this.weatherRev = g.weather.revision;
        }
        break;
      case 'shot': this.takeShots(e.b, from, at); break;
      case 'msl': this.takeTracks(e.m, from); break;
      case 'launch': {
        g.injected.push({ type: 'missileLaunch', enemy: false, x: e.x, y: e.y, z: e.z, remote: true });
        if (e.at === this.client.id && !g.sim.body.destroyed) {
          // Their game flies the missile; warn for about as long as it could take to get here.
          const h = g.sim.body.pos;
          const d = Math.hypot(e.x - h.x, e.y - h.y, e.z - h.z);
          this.threats.push({ from, until: performance.now() / 1000 + Math.min(14, 1.5 + d / 260) });
        }
        break;
      }
      case 'flare': g.combat.remoteFlare(from, e.x, e.y, e.z); break;
      case 'gr': g.combat.addRemoteGrenade(e.x, e.y, e.z, e.vx, e.vy, e.vz, e.t, e.s === 1); break;
      case 'hit': if (e.to === this.client.id) this.takeHit(e, from); break;
      case 'say': {
        const p = this.peers.get(from);
        if (p && !this.muted.has(p.name.toLowerCase())) this.onChat?.(p, e.s);
        break;
      }
      case 'rd':
        if (e.to === this.client.id) this.onNotice?.(`${this.peers.get(from)?.name ?? 'A team mate'} ${e.on ? 'is riding with you' : 'got out'}`, 'info');
        break;
      case 'kill': {
        const fallen = this.peers.get(from), victim = fallen?.name ?? 'Pilot';
        const mine = e.by === this.client.id;
        const killer = mine ? 'You' : this.peers.get(e.by)?.name ?? 'Pilot';
        this.onNotice?.(`${killer} ${fallen?.kind === 'foot' ? 'killed' : 'destroyed'} ${victim}`, mine ? 'ok' : 'info');
        if (this.hosting) this.game.match?.kill(this.teamOf(e.by), this.teamOf(from), killer, victim);
        break;
      }
      case 'sq':
        if (this.game.share) this.game.share.unpack(e.s, from);
        else if (this.game.squadMatch && this.fromHost(from, at)) this.game.squadMatch.unpack(e.s);
        break;
      case 'sqb':
      case 'sqh':
        if (this.game.share) {
          if (e.k === 'sqh') this.game.share.hear(e, from);
        } else if (this.hosting) this.game.squadMatch?.hear(e, from);
        break;
      case 'match': {
        const p = this.peers.get(from);
        if (this.game.share && p) this.takePlaces(p, e.m);
        else if (this.game.match && this.fromHost(from, at)) {
          this.game.match.unpack(e.m);
          this.snapshotAt = at;
        }
        break;
      }
      case 'bld':
        if (e.id.startsWith(NUKE_ID)) {
          g.nukes.hear(e.id, from);
          break;
        }
        if (e.d) for (const r of e.d) g.buildings.takeRecord(r, e.q === true);
        if (e.id === DAMAGE_ID) break;
        this.collapsed.add(e.id);
        // Felled trees ride on collapse events (see trees.ts packIds).
        if (e.id.startsWith(TREE_ID)) g.trees.fellRemote(e.id);
        else g.buildings.collapse(e.id, e.q === true);
        break;
    }
  }

  /**
   * Another pilot's rounds. Their aircraft is drawn a moment behind (PoseBuffer.delay),
   * so each round waits until it is seen leaving the gun. `at`: when they reached the relay.
   */
  private takeShots(b: number[], from: number, at: number): void {
    const p = this.peers.get(from);
    if (!p || !p.shown) return;
    const me = this.game.renderPos;
    if (Math.hypot(p.x - me.x, p.y - me.y, p.z - me.z) > DRAW_RANGE) return;
    const c = this.game.combat, delay = p.buf.delay;
    const since = Math.max(0, Math.min(0.3, performance.now() / 1000 - at));
    for (let i = 0; i + SHOT_STRIDE <= b.length; i += SHOT_STRIDE) {
      const age = Math.max(0, b[i + 6]) + since;
      const code = b[i + 7];
      const kind = code >= BOMB_CODE ? BOMB_KINDS[code - BOMB_CODE] : undefined;
      if (kind) c.addRemoteBomb(from, b[i], b[i + 1], b[i + 2], b[i + 3], b[i + 4], b[i + 5], kind, delay - age, age - delay);
      else if (code < BOMB_CODE) c.addRemoteRound(from, b[i], b[i + 1], b[i + 2], b[i + 3], b[i + 4], b[i + 5], code > 0, delay - age, age - delay, code === 2, p.kind === 'foot');
    }
  }

  /** Where another pilot's missiles are now. A first report of one locked on this aircraft replaces the launch warning. */
  private takeTracks(m: number[], from: number): void {
    if (!this.peers.has(from)) return;
    const c = this.game.combat, me = this.client.id, alive = !this.game.sim.body.destroyed;
    const peer = this.peers.get(from)!, uav = LOADOUTS[peer.vehicle]?.missile?.guidance === 'drone' ? { foe: !this.game.friend(peer.team) } : undefined;
    const live = new Set<number>();
    for (let i = 0; i + MSL_STRIDE <= m.length; i += MSL_STRIDE) {
      const id = m[i], atMe = alive && m[i + 9] === me;
      live.add(id);
      const fresh = c.trackRemoteMissile(from, id, m[i + 1], m[i + 2], m[i + 3], m[i + 4], m[i + 5], m[i + 6], m[i + 7], m[i + 8], atMe, uav);
      if (fresh && atMe) {
        const k = this.threats.findIndex((t) => t.from === from);
        if (k >= 0) this.threats.splice(k, 1);
      }
    }
    c.endRemoteMissiles(from, live);
  }

  private teamOf(id: number): Team | null {
    if (id === this.client.id) return this.game.team;
    return this.peers.get(id)?.team ?? null;
  }

  /** Another pilot's shots hit this aircraft. */
  private takeHit(e: Extract<GameEvent, { k: 'hit' }>, from: number): void {
    const g = this.game, h = g.sim.body;
    if (h.destroyed) return;
    const peer = this.peers.get(from);
    // Those on the same side cannot hurt each other.
    if (peer ? g.friend(peer.team) : !!g.open && !g.open.pvp) return;
    let amount = Math.min(PVP.maxHit, e.a) * (isFoot(g.aircraft) ? ON_FOOT.frail : g.aircraft.damage.fragility);
    if (g.foot.riding) return; // the vehicle takes it
    const spec = g.aircraft;
    if (isGround(spec)) {
      // Armour: which face the shot met, from where it came. Too little penetration does nothing.
      const fx = e.fx ?? peer?.x ?? h.pos.x, fz = e.fz ?? peer?.z ?? h.pos.z;
      const dx = fx - h.pos.x, dz = fz - h.pos.z;
      const armor = spec.armor[armourFace(fx, fz, h.pos.x, h.pos.z, h.att.heading)];
      const pen = e.p ?? 12;
      if (pen < armor) {
        // Sparks on the face it glanced off, a couple of metres out toward the shot.
        const dl = Math.hypot(dx, dz) || 1;
        g.injected.push({ type: 'impact', x: h.pos.x + (dx / dl) * 2, y: h.pos.y + 1, z: h.pos.z + (dz / dl) * 2, water: false, hit: true, player: false });
        return;
      }
      if (e.m && pen >= 500) amount *= PVP.heavyMissile;
    }
    // Perks: a hardened hull takes less from a warhead, redundant systems survive more crits.
    const perk = g.combat.perk;
    if (e.m) amount *= perk.blastTaken;
    h.takeHit(amount, `${isFoot(spec) ? 'Killed' : isGround(spec) ? 'Knocked out' : 'Shot down'} by ${peer?.name ?? 'another player'}`, e.c * perk.critTaken);
    g.injected.push({ type: 'playerHit', amount, fromX: peer?.x ?? h.pos.x, fromZ: peer?.z ?? h.pos.z, missile: e.m });
    this.lastHit = { id: from, at: performance.now() / 1000 };
    if (e.m) {
      const k = this.threats.findIndex((t) => t.from === from);
      if (k >= 0) this.threats.splice(k, 1);
    }
  }

  /** Missile warnings, and telling everyone who shot this aircraft down. */
  private watchOwnAircraft(now: number): void {
    const g = this.game, down = g.sim.body.destroyed;
    this.threats = down ? [] : this.threats.filter((t) => t.until > now);
    g.combat.extraIncoming = this.threats.length;
    if (down && !this.wasDown) {
      const hit = this.lastHit;
      if (hit && now - hit.at < PVP.killCredit && this.peers.has(hit.id)) {
        this.client.send({ t: 'ev', e: { k: 'kill', by: hit.id } });
        // The relay does not echo the event back, so the player running the match scores its own loss here.
        if (this.hosting) this.game.match?.kill(this.teamOf(hit.id), this.game.team, this.peers.get(hit.id)?.name ?? 'Pilot', this.client.name);
      }
    }
    if (!down && this.wasDown) this.lastHit = null;
    this.wasDown = down;
  }

  /** Hits on other pilots go out in small batches rather than one message per round. */
  private sendHits(dt: number): void {
    const c = this.game.combat;
    let urgent = false;
    for (const hit of c.pvpHits) {
      if (hit.id === BOMB_TARGET) {
        // Hits are shares of a vehicle: a missile is most of one, a cannon round a sliver.
        this.game.nukes.hurt(hit.amount * NUKE.target.hp);
        continue;
      }
      const pen = Math.round(hit.pen ?? 12);
      const g = hitGroup(hit, this.peers.get(hit.id));
      const key = g.key;
      const acc = this.hitAcc.get(key) ?? { to: hit.id, a: 0, c: 0, m: hit.missile, p: pen };
      acc.a += hit.amount;
      acc.c = Math.max(acc.c, hit.crit);
      if (g.fx !== undefined) {
        acc.fx = g.fx;
        acc.fz = g.fz;
      }
      urgent ||= hit.missile;
      this.hitAcc.set(key, acc);
    }
    c.pvpHits.length = 0;
    this.hitTimer -= dt;
    if (this.hitAcc.size === 0 || (this.hitTimer > 0 && !urgent)) return;
    this.hitTimer = PVP.hitBatch;
    for (const acc of this.hitAcc.values()) {
      const to = acc.to;
      if (!this.peers.has(to)) continue;
      // Split anything bigger than one message may carry.
      let left = acc.a;
      while (left > 1e-4) {
        const a = Math.min(PVP.maxHit, left);
        left -= a;
        this.client.send({ t: 'ev', e: { k: 'hit', to, a: Math.round(a * 1e4) / 1e4 || 1e-4, c: Math.round(acc.c * 100) / 100, m: acc.m, p: Math.round(acc.p), ...(acc.fx !== undefined ? { fx: r1(acc.fx), fz: r1(acc.fz!) } : {}) } });
      }
    }
    this.hitAcc.clear();
  }

  /**
   * Touching another aircraft: rotor discs meeting, or a hard knock, wrecks
   * this one (their game does the same for theirs). Two aircraft both resting
   * on the ground only nudge apart, so a shared helipad is safe.
   */
  private collide(dt: number): void {
    const g = this.game, h = g.sim.body;
    if (h.destroyed || g.mode !== 'fly' || g.paused || !g.ready || g.flightTime < PVP.spawnGrace) return;
    if (g.foot.body) {
      this.runOver();
      return;
    }
    const myR = sizeOf(g.aircraft) * 0.84;
    const ground = h.tel.onGround;
    for (const p of this.peers.values()) {
      const peerGround = p.kind === 'ground';
      // Ground vehicles meet as hulls (solidPeers): only a rotor or a fast knock wrecks here.
      if (!p.shown || p.kind === 'foot' || (ground && p.onGround) || (h.kind === 'ground' && peerGround)) continue;
      const dx = h.pos.x - p.x, dy = h.pos.y - p.y, dz = h.pos.z - p.z;
      const d = Math.hypot(dx, dy, dz), r = myR + p.discR;
      if (d >= r || d < 1e-3) continue;
      const nx = dx / d, ny = dy / d, nz = dz / d;
      const t = p.target;
      const closing = -((h.vel.x - t.vx) * nx + (h.vel.y - t.vy) * ny + (h.vel.z - t.vz) * nz);
      // Where players cannot hurt each other, that goes for flying into someone too: they are pushed apart.
      const safe = !!g.open && !g.open.pvp;
      // A ground vehicle's rotorN is its engine speed, not blades.
      const mySpin = h.kind !== 'ground' && h.rotorN > 0.4, theirSpin = !peerGround && p.rotorN > 0.4;
      if (!safe && (closing > PVP.crashSpeed || mySpin || theirSpin)) {
        h.takeHit(2, `Mid-air collision with ${p.name}`, 1);
        return;
      }
      // Rotors stopped and barely moving: push apart.
      const push = Math.min(4, (r - d) * 3) * dt * 10;
      h.vel.x += nx * push;
      h.vel.z += nz * push;
    }
  }

  /** On foot, a hull that comes on fast kills; a slow one only pushes (solidPeers). Rotors turn overhead. */
  private runOver(): void {
    const g = this.game, b = g.foot.body!;
    if (g.foot.riding || (g.open && !g.open.pvp)) return;
    for (const p of this.peers.values()) {
      if (!p.shown || p.kind === 'foot') continue;
      const dx = b.pos.x - p.x, dy = b.pos.y - p.y, dz = b.pos.z - p.z;
      if (Math.abs(dy) > p.hy + 0.9 || dx * dx + dz * dz > (p.hz + 2) * (p.hz + 2) + p.hx * p.hx) continue;
      const c = Math.cos(p.heading), s = Math.sin(p.heading), lx = dx * c + dz * s, lz = -dx * s + dz * c;
      if (Math.abs(lx) > p.hx + 0.4 || Math.abs(lz) > p.hz + 0.4) continue;
      // How fast the hull comes at them, along the line between.
      const d = Math.hypot(dx, dz) || 1, closing = ((p.vx - b.vel.x) * dx + (p.vz - b.vel.z) * dz) / d;
      if (closing < PVP.crashSpeed) continue;
      this.lastHit = g.friend(p.team) ? this.lastHit : { id: p.id, at: performance.now() / 1000 };
      b.takeHit(2, `Run over by ${p.name}`);
      return;
    }
  }

  /**
   * Everyone else's hull, as a box the flight model bumps into (sphere contacts only, so
   * rounds and floors are untouched): tanks and parked aircraft stop against each other
   * instead of passing through. A hull this one's centre is already inside (a spawn on
   * top of someone, or a lag jump) is left out until they are apart, rather than flung.
   */
  private solidPeers(): void {
    const g = this.game, c = g.env.colliders, h = g.sim.body;
    c.clearMoving();
    if (g.mode !== 'fly' || !g.ready) return;
    const safe = !!g.open && !g.open.pvp;
    for (const p of this.peers.values()) {
      for (const v of p.parked) {
        const h = kindOf(v.spec) === 'heli' ? v.spec.body.height * 0.72 : v.spec.body.height;
        if (Math.hypot(v.x - g.sim.body.pos.x, v.z - g.sim.body.pos.z) < SOLID_RANGE) c.addMoving(v.x, v.y, v.z, v.spec.body.width / 2, h / 2, v.spec.body.length / 2, v.heading);
      }
      // People get out of the way.
      if (!p.shown || p.kind === 'foot' || p.id === g.foot.riding) continue;
      // Where players cannot hurt each other, only one standing still is solid.
      if (safe && (!p.onGround || Math.hypot(p.vx, p.vz) > SEATS.slow)) continue;
      const dx = h.pos.x - p.x, dy = h.pos.y - p.y, dz = h.pos.z - p.z;
      if (dx * dx + dz * dz > SOLID_RANGE * SOLID_RANGE) continue;
      const cos = Math.cos(p.heading), sin = Math.sin(p.heading);
      const lx = dx * cos + dz * sin, lz = -dx * sin + dz * cos;
      if (Math.abs(lx) < p.hx && Math.abs(lz) < p.hz && Math.abs(dy) < p.hy) continue;
      c.addMoving(p.x, p.y, p.z, p.hx, p.hy, p.hz, p.heading);
    }
  }

  private addPeer(p: PeerInfo): Peer {
    // The relay cleans names too; this keeps the game safe from any server it is pointed at.
    const name = cleanName(p.name);
    const old = this.peers.get(p.id);
    if (old) {
      old.name = name;
      return old;
    }
    const peer: Peer = {
      id: p.id, name, buf: new PoseBuffer(), view: null, x: 0, y: 0, z: 0, heading: 0, shown: false, destroyed: false,
      onGround: false, rotorN: 0, discR: 5, hx: 1, hy: 1, hz: 2, swapTimer: 0, wasDestroyed: null, vx: 0, vy: 0, vz: 0, health: 1, trail: { smoke: 0, fire: 0 },
      target: { id: p.id, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, radius: 3, alive: false },
      team: 0, known: false, poseAt: -Infinity, vehicle: 'medium', kind: 'heli',
      man: { arm: 0, pitch: 0, kneel: 0, roped: false, phase: 0, dead: -1 },
      parked: [],
    };
    this.peers.set(p.id, peer);
    // Someone new: the player running the match tells them what has become of the buildings.
    if (this.hosting) this.replayBuildings(true);
    return peer;
  }

  private removePeer(p: Peer): void {
    p.view?.dispose();
    for (const v of p.parked) v.view.dispose();
    this.peers.delete(p.id);
    this.game.combat.dropRemote(p.id);
    this.threats = this.threats.filter((t) => t.from !== p.id);
    for (const [k, acc] of this.hitAcc) if (acc.to === p.id) this.hitAcc.delete(k);
    this.refreshTargets();
  }

  private clearPeers(): void {
    for (const p of [...this.peers.values()]) this.removePeer(p);
  }

  // ---- Outgoing -----------------------------------------------------------------------

  /** What this aircraft wrecked or set off last frame goes to everyone else. */
  private forwardLocalEvents(dt: number): void {
    this.gunRecent = Math.max(0, this.gunRecent - dt);
    for (const e of this.game.combatEvents) {
      let out: GameEvent | null = null;
      switch (e.type) {
        case 'gunFire': case 'handFire': this.gunRecent = 0.15; break;
        case 'partDestroyed': if (!e.remote) out = { k: 'part', id: e.compound.site.id, i: e.part.index }; break;
        case 'compoundDestroyed': if (!e.remote) out = { k: 'cmp', id: e.compound.site.id }; break;
        case 'explosion': if (!e.remote) out = { k: 'boom', x: r1(e.x), y: r1(e.y), z: r1(e.z), s: e.size }; break;
        case 'missileLaunch': if (!e.remote && !e.enemy) out = { k: 'launch', x: r1(e.x), y: r1(e.y), z: r1(e.z), ...(e.at && e.at > 0 ? { at: e.at } : {}) }; break;
        case 'toss': out = { k: 'gr', x: r2(e.x), y: r2(e.y), z: r2(e.z), vx: r2(e.vx), vy: r2(e.vy), vz: r2(e.vz), t: r2(e.fuse), s: e.smoke ? 1 : 0 }; break;
        case 'flare': if (!e.remote) out = { k: 'flare', x: r1(e.x), y: r1(e.y), z: r1(e.z) }; break;
        default: break;
      }
      if (out) this.client.send({ t: 'ev', e: out });
    }
  }

  /** Every round this aircraft fired, in small batches, so the others draw the same tracers. */
  private sendShots(dt: number): void {
    const c = this.game.combat, f = c.firedRounds;
    this.shotTimer -= dt;
    if (!f.length || this.shotTimer > 0) return;
    this.shotTimer = SHOT_SEND;
    if (this.peers.size && this.client.status === 'online') {
      const per = 8; // fields recorded per round in Combat.firedRounds
      for (let i = 0; i < f.length; i += per * MAX_SHOTS) {
        const b: number[] = [];
        for (let k = i; k < Math.min(f.length, i + per * MAX_SHOTS); k += per) {
          b.push(r2(f[k]), r2(f[k + 1]), r2(f[k + 2]), r1(f[k + 3]), r1(f[k + 4]), r1(f[k + 5]), Math.round(Math.max(0, c.time - f[k + 6]) * 1000) / 1000, f[k + 7]);
        }
        this.client.send({ t: 'ev', e: { k: 'shot', b } });
      }
    }
    f.length = 0;
  }

  /** Where this aircraft's missiles are, several times a second while any fly, then once more with none. */
  private sendTracks(dt: number): void {
    this.trackTimer -= dt;
    if (this.trackTimer > 0) return;
    this.trackTimer = TRACK_SEND;
    const mine = this.game.combat.missiles.filter((q) => q.alive && !q.enemy && !q.remote && q.id !== undefined).slice(0, MAX_TRACKS);
    if (!mine.length && !this.tracksSent) return;
    this.tracksSent = mine.length;
    if (!this.peers.size || this.client.status !== 'online') return;
    const m: number[] = [];
    for (const q of mine) {
      // Before the motor lights it is falling off the rail: send the fall as its heading and speed.
      const dropping = q.age < q.delay;
      const vx = dropping ? q.vx : q.dx * q.speed, vy = dropping ? q.vy : q.dy * q.speed, vz = dropping ? q.vz : q.dz * q.speed;
      const sp = Math.hypot(vx, vy, vz);
      const dx = sp > 1e-3 ? vx / sp : q.dx, dy = sp > 1e-3 ? vy / sp : q.dy, dz = sp > 1e-3 ? vz / sp : q.dz;
      m.push(q.id!, r2(q.x), r2(q.y), r2(q.z), r4(dx), r4(dy), r4(dz), r1(sp), r2(q.age), q.target.kind === 'pilot' ? Math.max(0, q.target.id) : 0);
    }
    this.client.send({ t: 'ev', e: { k: 'msl', m } });
  }

  /**
   * The room's clock and weather. The pilot here longest sends it every few
   * seconds (and at once to a newcomer); everyone else follows it. A change
   * made from the menu by anyone goes to everyone.
   */
  private syncWeather(dt: number): void {
    const W = this.game.weather;
    const online = this.client.status === 'online' && this.client.id > 0;
    const keeper = !online || this.keepsWeather;
    W.follower = !keeper;
    if (!online) return;
    const byHand = W.revision !== this.weatherRev;
    this.weatherRev = W.revision;
    this.weatherTimer -= dt;
    if (!byHand && (!keeper || this.weatherTimer > 0 || !this.peers.size)) return;
    this.weatherTimer = WEATHER_SEND;
    const s = W.snapshot();
    const e: WeatherSnap = {
      k: 'wx', h: r4(s.hour), m: s.mode, tg: s.target, pv: s.previous, b: r4(s.blend), hd: r2(s.hold), t: r2(s.t),
      wd: r4(s.windDir), ws: r2(s.windSpeed), fr: s.from.map(r4), to: s.to.map(r4),
    };
    if (byHand) e.set = true;
    this.client.send({ t: 'ev', e });
  }

  private sendPose(dt: number): void {
    const g = this.game;
    this.sendTimer -= dt;
    if (this.sendTimer > 0 || !g.ready) return;
    this.sendTimer += 1 / SEND_RATE;
    if (this.sendTimer < 0) this.sendTimer = 0;
    const h = g.sim.body, p = g.renderPos, q = g.renderQ;
    let f = 0;
    if (this.gunRecent > 0) f |= Flag.Gun;
    if (g.landingLightOn) f |= Flag.Light;
    if (h.destroyed) f |= Flag.Destroyed;
    if (h.engine !== 'off' || h.rotorN > 0.05) f |= Flag.Powered;
    if (h.rotorOk) f |= Flag.RotorOk;
    if (h.tailRotorOk) f |= Flag.TailOk;
    if (h.tel.onGround) f |= Flag.OnGround;
    if (h.health < 0.6) f |= Flag.Smoking;
    if (h.health < 0.3) f |= Flag.Burning;
    // In the menu the aircraft sits on a spawn pad: others leave it out, so no one spawning there flies into it.
    // Riding with someone, there is only their vehicle to see.
    if (g.mode !== 'fly' || g.foot.riding) f |= Flag.InMenu;
    if (g.team === 1) f |= Flag.TeamEast;
    // Rotor speed for helicopters; for jets the spool; for ground vehicles the turret and gun, packed.
    let r = h.rotorN;
    if (h instanceof Jet) {
      if (h.gearPos > 0.5) f |= Flag.GearDown;
      if (h.afterburner) f |= Flag.Afterburner;
    } else if (h instanceof GroundVehicle) r = packTurret(h.turretYaw, h.gunPitch);
    else if (h instanceof Soldier) r = packMan(g.combat.hands?.i ?? 0, h.lookPitch, h.kneeling, h.roped);
    const shape = g.sim.shape;
    if (shape) {
      if (shape.form === 'jet') f |= Flag.ToJet;
      else if (shape.form === 'ground') f |= Flag.ToGround;
      if (shape.bodyForm === 'ground') f |= Flag.OnWheels;
    }
    // Parked in the menu or paused: no velocity, so others do not see it drift.
    const still = g.mode !== 'fly' || g.paused;
    this.client.send(encodePose(g.aircraft.id, p.x, p.y, p.z, q.x, q.y, q.z, q.w, still ? 0 : h.vel.x, still ? 0 : h.vel.y, still ? 0 : h.vel.z, r, f));
  }

  // ---- Drawing ------------------------------------------------------------------------

  private drawPeers(dt: number, t: number): void {
    this.drawPeersInner(dt, t);
    this.refreshTargets();
  }

  /** Another player on foot: a soldier like any other, drawn with the squads. */
  private person(p: Peer, r: number, dt: number, dist: number, spec: VehicleSpec): void {
    const m = p.man, now = unpackMan(r), tg = p.target;
    if (p.view) p.view.visible = false;
    p.wasDestroyed = p.destroyed;
    m.arm = now.arm;
    m.pitch = now.pitch;
    m.roped = now.roped;
    m.kneel += Math.max(-dt / 0.3, Math.min(dt / 0.3, (now.kneel ? 1 : 0) - m.kneel));
    m.dead = p.destroyed ? (m.dead < 0 ? 0 : m.dead + dt) : -1;
    tg.tall = isFoot(spec) ? spec.move.height + (spec.move.kneelHeight - spec.move.height) * m.kneel : 1.8;
    const speed = p.onGround ? Math.hypot(p.vx, p.vz) : 0;
    m.phase += (speed * dt * Math.PI) / (speed > 5 ? FOOT.sprintStride : FOOT.stride);
    if (dist > MAN_RANGE) return;
    if (!m.roped) this.game.footfall.push(p);
    const arms = LOADOUTS[p.vehicle]?.arms;
    this.game.squadView.people.push({
      x: p.x, y: p.y - 0.9, z: p.z, heading: p.heading, pitch: m.pitch, phase: m.phase, speed, kneel: m.kneel, aim: speed > 5 ? 0 : 1, roped: m.roped, dead: m.dead,
      team: p.team, look: (p.id * 0.37) % 1, arm: arms?.[m.arm]?.look ?? 'rifle', role: roleOf(p.vehicle),
    });
  }

  /** Everyone who can be seen, for medics, engineers and repair trucks. */
  private *mates(): Generator<Helper> {
    for (const p of this.peers.values()) {
      if (p.shown && p.known) yield p;
      // A repair truck goes on working while its driver is off on foot, or in something else.
      if (p.known) for (const k of p.parked) if (isGround(k.spec) && k.spec.workshop) yield { name: p.name, vehicle: k.spec.id, team: p.team, destroyed: false, x: k.x, y: k.y, z: k.z };
    }
  }

  private drawPeersInner(dt: number, t: number): void {
    this.game.footfall.length = 0;
    const g = this.game, s = this.tmp, pose = this.pose;
    const me = g.renderPos;
    for (const peer of this.peers.values()) {
      peer.buf.settle(dt);
      const sample = peer.buf.sample(t - peer.buf.delay, s);
      // Team first: a player still in the hangar counts for their side.
      if (sample) peer.team = sample.f & Flag.TeamEast ? 1 : 0;
      if (!sample || sample.f & Flag.InMenu) {
        // Still in the menu: not in the world yet, so nothing to draw, aim at or collide with.
        if (sample) peer.wasDestroyed = null;
        peer.shown = false;
        if (peer.view) peer.view.visible = false;
        continue;
      }
      peer.shown = true;
      peer.x = s[0]; peer.y = s[1]; peer.z = s[2];
      // Nose direction: the body's −z axis turned into the world.
      const qx = s[3], qy = s[4], qz = s[5], qw = s[6];
      const fx = -2 * (qx * qz + qw * qy), fz = -(1 - 2 * (qx * qx + qy * qy));
      peer.heading = Math.atan2(fx, -fz);
      peer.destroyed = (sample.f & Flag.Destroyed) !== 0;
      peer.health = peer.destroyed ? 0 : sample.f & Flag.Burning ? 0.2 : sample.f & Flag.Smoking ? 0.45 : 1;
      peer.vx = s[7]; peer.vy = s[8]; peer.vz = s[9];
      peer.onGround = (sample.f & Flag.OnGround) !== 0;
      const onWheels = (sample.f & Flag.OnWheels) !== 0;
      const form: VehicleKind = sample.f & Flag.ToGround ? 'ground' : sample.f & Flag.ToJet ? 'jet' : 'heli';
      // On its wheels it is a ground vehicle whatever it is about to become; not yet on them, it still flies.
      const spec = specFor(sample.a, onWheels ? 'ground' : form === 'jet' ? 'jet' : 'heli') ?? AIRCRAFT.medium;
      const kind = kindOf(spec);
      peer.rotorN = kind === 'ground' ? 0.5 : Math.max(0, Math.min(1.2, sample.r));
      peer.discR = sizeOf(spec) * 0.84;
      peer.hx = spec.body.width / 2; peer.hy = spec.body.height / 2; peer.hz = spec.body.length / 2;
      peer.team = sample.f & Flag.TeamEast ? 1 : 0;
      peer.vehicle = spec.id;
      peer.kind = kind;
      const tg = peer.target;
      tg.x = s[0]; tg.y = s[1]; tg.z = s[2]; tg.vx = s[7]; tg.vy = s[8]; tg.vz = s[9];
      tg.tall = 0;
      tg.radius = kind === 'foot' ? 0.6 : kind === 'ground' ? Math.max(2, spec.body.length * 0.42) : Math.max(2.4, spec.body.length * 0.28);
      tg.alive = !peer.destroyed;
      tg.air = kind !== 'ground' && kind !== 'foot' && !peer.onGround;
      tg.vehicle = spec.id;
      const dist = Math.hypot(s[0] - me.x, s[1] - me.y, s[2] - me.z);
      // Going down: the same fireball and blast everyone sees for their own aircraft.
      if (kind === 'foot') {
        this.person(peer, sample.r, dt, dist, spec);
        continue;
      }
      const blewUp = peer.wasDestroyed === false && peer.destroyed;
      peer.wasDestroyed = peer.destroyed;
      if (dist > DRAW_RANGE) {
        if (peer.view) peer.view.visible = false;
        continue;
      }
      if (blewUp) {
        g.effects.blowUp(s[0], s[1] + 0.5, s[2], s[7], s[9]);
        g.injected.push({ type: 'explosion', x: s[0], y: s[1] + 0.5, z: s[2], size: 1.3, remote: true, show: true });
      }
      g.effects.trail(peer.trail, s[0], s[1] + 0.6, s[2], s[7], s[8], s[9], peer.health, peer.destroyed, dt);
      const car = isGround(spec) && !peer.destroyed && s[1] < 1.2 && dist < 900 && g.env.ground(s[0], s[2]) < -0.4 ? spec.body : null;
      if (car) g.effects.wake(peer.trail, s[0], s[2], Math.sin(peer.heading), -Math.cos(peer.heading), s[7], s[9], [car.length / 2, car.width / 2], dt);
      peer.swapTimer -= dt;
      if (!peer.view) peer.view = new RemoteAircraft(this.fleet, g.effects, g.env, sample.a);
      else if (sample.a !== peer.view.aircraftId && peer.swapTimer <= 0) {
        // At most one swap a second per pilot.
        peer.swapTimer = 1;
        peer.view.setAircraft(sample.a);
      }
      peer.view.visible = true;
      pose.x = s[0]; pose.y = s[1]; pose.z = s[2];
      pose.vx = s[7]; pose.vy = s[8]; pose.vz = s[9];
      pose.qx = qx; pose.qy = qy; pose.qz = qz; pose.qw = qw;
      pose.rotorN = peer.rotorN;
      if (kind === 'ground') [pose.turretYaw, pose.gunPitch] = unpackTurret(sample.r);
      pose.form = form;
      pose.onWheels = onWheels;
      pose.onGround = peer.onGround;
      pose.firing = (sample.f & Flag.Gun) !== 0;
      pose.gearDown = (sample.f & Flag.GearDown) !== 0;
      pose.afterburner = (sample.f & Flag.Afterburner) !== 0;
      pose.powered = (sample.f & Flag.Powered) !== 0;
      pose.destroyed = peer.destroyed;
      pose.rotorOk = (sample.f & Flag.RotorOk) !== 0;
      pose.tailRotorOk = (sample.f & Flag.TailOk) !== 0;
      peer.view.update(pose);
    }
    this.drawParked();
    this.fleet.update(dt, g.sky.daylight, g.engine.timeUniform.value, g.mode !== 'fly' || !g.ready);
  }
}

/** Someone on foot, in the pose's one spare number: the weapon in hand, where they look up or down, kneeling, on a rope. */
export function packMan(arm: number, pitch: number, kneel: boolean, roped: boolean): number {
  const p = Math.round(Math.max(0, Math.min(255, ((pitch + 1.5) / 3) * 255)));
  return p + 256 * (arm & 7) + (kneel ? 2048 : 0) + (roped ? 4096 : 0);
}

export function unpackMan(r: number): { arm: number; pitch: number; kneel: boolean; roped: boolean } {
  const n = Math.max(0, Math.round(r)) & 8191;
  return { arm: (n >> 8) & 7, pitch: ((n & 255) / 255) * 3 - 1.5, kneel: (n & 2048) !== 0, roped: (n & 4096) !== 0 };
}

/** A turret angle and gun elevation in the pose's one spare number: yaw to 0.36°, pitch to 1°. */
export function packTurret(yaw: number, pitch: number): number {
  const y = Math.round((((yaw + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) / (2 * Math.PI) * 999);
  const p = Math.round(Math.max(0, Math.min(99, ((pitch + 0.35) / 1.9) * 99)));
  return y * 100 + p;
}

export function unpackTurret(r: number): [number, number] {
  const y = Math.floor(r / 100), p = r - y * 100;
  return [(y / 999) * 2 * Math.PI - Math.PI, (p / 99) * 1.9 - 0.35];
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
