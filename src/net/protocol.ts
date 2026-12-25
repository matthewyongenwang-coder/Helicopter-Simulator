/**
 * The multiplayer wire format, shared by the game and the relay.
 *
 * Poses are binary: 34 bytes up, 36 bytes for each other player down. Everything
 * else is plain JSON with short keys. The relay gathers what each player is due
 * and sends it a set number of times a second, so a player gets a steady few
 * messages however many others there are. Players far away are sent less often.
 *
 * The relay runs no game rules: it stamps each message with the sender's id and
 * passes it on. It reads poses only for where players are (to decide who needs
 * what), and `ev` messages to remember which compound parts have been destroyed,
 * so that a pilot who joins later sees the same wrecks.
 *
 * Version 1 had JSON poses and one message for each thing. The relay still speaks
 * it to a game that does not say `v` in its hello, and the game speaks it to a
 * relay that does not say `v` in its welcome, so either can be updated first.
 */
export const PROTOCOL = 2;

/** Pose updates per second. */
export const SEND_RATE = 12;
/** Other aircraft are drawn this far in the past, so there are always two updates to blend between. */
export const INTERP_DELAY = 0.18;
/** Most pilots in one room. */
export const ROOM_LIMIT = 32;
/** The relay sends each player what has come in for them this many times a second. */
export const TICK_RATE = 20;
/** Players within this distance are sent at the full rate (nobody can be hit from further away without being led on for seconds), m. */
export const NEAR_RANGE = 3000;
/** Beyond this nothing of a player is drawn: they are only a mark on the map, m. */
export const FAR_RANGE = 6000;
/** Seconds between poses of a player past NEAR_RANGE, and of one past FAR_RANGE or in the menu. */
export const MID_GAP = 0.25;
export const FAR_GAP = 0.5;
/** A burst of gunfire is passed on to players its rounds come within this distance of, m. */
export const SHOT_RANGE = 3000;
/** Longest message the relay accepts, in characters. */
export const MAX_MESSAGE = 2048;
/** Longest callsign. */
export const NAME_MAX = 16;
/** Longest chat message. */
export const CHAT_MAX = 120;
/** Chat messages a player may send at once, and the seconds it takes to earn each one back. */
export const CHAT_BURST = 5;
export const CHAT_REFILL = 1.5;
/**
 * Seconds a fallen compound stays down before it is rebuilt. Must match
 * COMPOUNDS.respawnTime (a test checks); the relay forgets a compound's wreck after this.
 */
export const WRECK_MEMORY = 120;

/** Bits in a pose update's `f` field. */
export const Flag = {
  Gun: 1,
  Light: 2,
  Destroyed: 4,
  Powered: 8,
  RotorOk: 16,
  TailOk: 32,
  /** Resting on its gear. */
  OnGround: 64,
  /** Damaged: the engine trails smoke. */
  Smoking: 128,
  /** Badly damaged: on fire. */
  Burning: 256,
  /** In the menu, parked on a pad: not in the shared world, so it is not drawn, hit or flown into. */
  InMenu: 512,
  /** On the east team (otherwise west), in a match. */
  TeamEast: 1024,
  /** Jets: gear down, afterburner lit. */
  GearDown: 2048,
  Afterburner: 4096,
  /** The Osprey: the shape it is heading for (neither: helicopter), and whether it is on its road wheels now. */
  ToJet: 8192,
  ToGround: 16384,
  OnWheels: 32768,
} as const;

/** Numbers in a weather blend (`fr`, `to` in a `wx` event), in WeatherSystem's order. */
export const WX_MIX = 11;
/** Numbers per round in a `shot` event: x, y, z, vx, vy, vz, age (s), tracer (0 none, 1 tracer, 2 tank shell). */
export const SHOT_STRIDE = 8;
/** Numbers per missile in a `msl` event: id, x, y, z, dx, dy, dz, speed, age (s), target pilot (0 none). */
export const MSL_STRIDE = 10;
/** Numbers per hole in a DamageRecord. */
export const STRIKE_STRIDE = 6;
/** The id of a `bld` event that carries damage: no building has it. */
export const DAMAGE_ID = 'D:';
/** Most records in one such event, and most holes in one record. */
export const MAX_RECORDS = 24;
export const MAX_STRIKES = 32;
/** Longest a damage event is made, in characters, well inside MAX_MESSAGE. */
const DAMAGE_CHARS = 1700;
/** Numbers per squad in a `sq` event: id, team, state, x, z, heading, who is alive (one bit each), carrier (0 none); and most squads in one. */
export const SQUAD_STRIDE = 8;
export const MAX_SQUADS = 16;
/** Most rounds in one `shot` event, and most missiles in one `msl` event. */
export const MAX_SHOTS = 16;
export const MAX_TRACKS = 16;

/**
 * The room's clock and weather, sent by the pilot who has been in the room
 * longest (lowest id) every few seconds and whenever someone joins, so
 * everyone has the same time of day and sky. `set` marks a pilot changing it
 * from the menu, which everyone adopts.
 */
export interface WeatherSnap {
  k: 'wx';
  /** Hour 0–24, weather mode ('auto' or a preset), target and previous presets. */
  h: number;
  m: string;
  tg: string;
  pv: string;
  /** Blend progress 0–1, seconds left in the current preset, swell clock, wind direction and speed. */
  b: number;
  hd: number;
  t: number;
  wd: number;
  ws: number;
  fr: number[];
  to: number[];
  set?: boolean;
}

/** A pilot's pose: position, rotation, velocity, rotor speed and state flags. */
export interface PoseMsg {
  t: 'p';
  /** Aircraft id. */
  a: string;
  /** x, y, z, qx, qy, qz, qw, vx, vy, vz. */
  s: number[];
  /** Rotor speed, 0–1.1. */
  r: number;
  f: number;
}

/** Something that happened in one pilot's world that the others should see. */
export type GameEvent =
  | { k: 'part'; id: string; i: number }
  | { k: 'cmp'; id: string }
  | { k: 'boom'; x: number; y: number; z: number; s: number }
  /** A missile launch; `at` is the pilot it is locked on to, so they get a warning. */
  | { k: 'launch'; x: number; y: number; z: number; at?: number }
  /**
   * The sender's shots hit pilot `to` for `a` of an airframe (`c` tail-rotor chance, `m` a missile).
   * `p` is the penetration in mm and (`fx`, `fz`) where it came from, for the target's armour.
   */
  | { k: 'hit'; to: number; a: number; c: number; m: boolean; p?: number; fx?: number; fz?: number }
  /** The sender was shot down by pilot `by`. */
  /** Climbed into player `to`'s vehicle, or out of it. */
  | { k: 'rd'; to: number; on: boolean }
  | { k: 'kill'; by: number }
  /** A grenade left the sender's hand, `t` seconds from going off: a frag (0) or smoke (1). */
  | { k: 'gr'; x: number; y: number; z: number; vx: number; vy: number; vz: number; t: number; s: 0 | 1 }
  | { k: 'flare'; x: number; y: number; z: number }
  | WeatherSnap
  /** Rounds the sender's gun fired since the last one, SHOT_STRIDE numbers each. */
  | { k: 'shot'; b: number[] }
  /** Where the sender's missiles in flight are, MSL_STRIDE numbers each; an empty list once none are left. */
  | { k: 'msl'; m: number[] }
  /** The match as the host runs it (see Match.pack); in a shared singleplayer world, what the sender holds and has parked (see packPlaces). */
  | { k: 'match'; m: number[] }
  /** The squads as the host runs them, SQUAD_STRIDE numbers each (see SquadMatch.pack); in a shared singleplayer world, the sender's own (see SquadShare.pack). */
  | { k: 'sq'; s: number[] }
  /**
   * What has become of a squad in the sender's vehicle, for the host to allow or not. `a`: 0 on
   * the ground at (x, z) facing h, 1 lost with the vehicle, 2 getting in, 3 aboard; `m`: who is alive.
   */
  | { k: 'sqb'; s: number; a: number; m: number; x: number; z: number; h: number }
  /**
   * Soldiers of squad `s` the sender hit, one bit each. In a shared singleplayer world the squad
   * is `g` instead (see SquadShare), and with `up` they are back on their feet, not down.
   */
  | { k: 'sqh'; s: number; m: number; g?: number; up?: boolean }
  /**
   * A building the sender's shots brought down. With `d` (and DAMAGE_ID for an id) it is damage
   * to buildings instead: a relay from before that passes it on all the same. `q`: news of
   * something earlier, for a player who has just joined, so it is shown without the dust.
   */
  | { k: 'bld'; id: string; d?: DamageRecord[]; q?: boolean }
  /** Typed in the chat, for everyone in the room (already through cleanChat). */
  | { k: 'say'; s: string };

/** What one player has done to one building. */
export interface DamageRecord {
  /** The building, and the player (a name their game made up for itself). */
  i: string;
  s: string;
  /** All the damage they have done to it so far, in tenths. */
  t: number;
  /** Holes, STRIKE_STRIDE whole numbers each: number, face, x, y, z (cm, on the building), damage. */
  h: number[];
}

export interface EventMsg {
  t: 'ev';
  e: GameEvent;
}

export interface HelloMsg {
  t: 'hi';
  name: string;
  /** The protocol the game speaks (missing: 1). */
  v?: number;
}

export type ClientMsg = PoseMsg | EventMsg | HelloMsg;

export interface PeerInfo {
  id: number;
  name: string;
}

/** Sent to a pilot when they connect: their id, who else is here, and what is already wrecked. */
export interface WelcomeMsg {
  t: 'welcome';
  id: number;
  peers: PeerInfo[];
  /** Destroyed parts as "compoundId:partIndex". */
  parts: string[];
  /** Destroyed compound ids, and how many seconds ago each fell. */
  cmps: string[];
  ages: number[];
  /** The protocol the relay speaks (missing: 1). */
  v?: number;
}

export interface JoinMsg {
  t: 'join';
  id: number;
  name: string;
}

export interface LeaveMsg {
  t: 'leave';
  id: number;
}

export interface FullMsg {
  t: 'full';
}

/** A client message passed on by the relay, stamped with the sender. */
export type RelayedMsg = (PoseMsg | EventMsg) & { from: number };

/** Several events at once, oldest first, and how long the relay held each one, ms. */
export interface BatchMsg {
  t: 'b';
  m: (EventMsg & { from: number })[];
  d: number[];
}

/** What the game acts on. A batch is taken apart as it arrives (see NetClient). */
export type ServerMsg = WelcomeMsg | JoinMsg | LeaveMsg | FullMsg | RelayedMsg;

/** One open room in the lobby list (`GET /lobbies` on the relay). */
export interface LobbyInfo {
  /** Room code, which is the world seed ("K7M2-QX9"). */
  room: string;
  pilots: number;
  /** Callsigns of the pilots in it. */
  names: string[];
}

/** A room drops off the lobby list if it has not reported for this long, s (it reports every minute while occupied). */
export const LOBBY_STALE = 150;

/** True when a decoded lobby list entry is well formed. */
export function isLobbyInfo(v: unknown): v is LobbyInfo {
  const l = v as LobbyInfo;
  return !!l && typeof l.room === 'string' && l.room.length <= 24 && Number.isInteger(l.pilots) && l.pilots > 0 && Array.isArray(l.names) && l.names.every((n) => typeof n === 'string');
}

/** Trim a callsign to printable characters and a sane length. */
export function cleanName(name: unknown): string {
  const s = typeof name === 'string' ? name.replace(/[^\p{L}\p{N} _.\-]/gu, '').trim().slice(0, NAME_MAX) : '';
  return s || 'Pilot';
}

/** One line of plain text: no control characters, none that are invisible or turn the text round, and no pile of accents. */
export function cleanChat(text: unknown): string {
  if (typeof text !== 'string') return '';
  const s = text.slice(0, CHAT_MAX * 4).replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cs}\p{Co}\p{Cn}\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu, '').replace(/(\p{M}{3})\p{M}+/gu, '$1');
  // Cut between whole characters, and tidy again what the cut leaves behind.
  let out = '';
  for (const c of s.replace(/ +/g, ' ').trim()) if (out.length + c.length <= CHAT_MAX) out += c; else break;
  return out.trim();
}

/** How many chat messages someone may still send: `left` of them at time `at`, s. */
export class ChatAllowance {
  private left = CHAT_BURST;
  private at = 0;
  take(now: number): boolean {
    this.left = Math.min(CHAT_BURST, this.left + Math.max(0, now - this.at) / CHAT_REFILL);
    this.at = now;
    if (this.left < 1) return false;
    this.left--;
    return true;
  }
}

/** Room codes are the world seed as shown in the menu ("K7M2-QX9"). */
export function cleanRoom(room: string): string {
  return room.toUpperCase().replace(/[^0-9A-Z-]/g, '').slice(0, 24);
}

const round = (v: number, k: number) => Math.round(v * k) / k;

/** Pack a pose for the wire: centimetres, and rotations to 4 decimals. */
export function encodePose(a: string, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number, vx: number, vy: number, vz: number, rotor: number, flags: number): PoseMsg {
  return {
    t: 'p',
    a,
    s: [round(x, 100), round(y, 100), round(z, 100), round(qx, 1e4), round(qy, 1e4), round(qz, 1e4), round(qw, 1e4), round(vx, 100), round(vy, 100), round(vz, 100)],
    r: round(rotor, 1000),
    f: flags,
  };
}

/** True when a decoded message looks like a valid pose (guards against junk from the network). */
export function isPose(m: unknown): m is PoseMsg {
  const p = m as PoseMsg;
  return !!p && p.t === 'p' && typeof p.a === 'string' && p.a.length < 24 && Array.isArray(p.s) && p.s.length === 10 && p.s.every(Number.isFinite) && Number.isFinite(p.r) && Number.isFinite(p.f);
}

// ---- Binary poses ---------------------------------------------------------------------

/**
 * Vehicle ids as sent in a pose: a vehicle's place in this list. Only ever add to the end,
 * or players on different versions would see each other in the wrong vehicle.
 */
export const VEHICLE_CODES = [
  'scout', 'utility', 'medium', 'heavy', 'attack', 'rescue', 'gunship', 'f16', 'f22', 'f35', 'b52', 'ac130', 'mbt', 'ifv', 'spaa', 'samtruck', 'rocket', 'humvee', 'osprey', 'rifleman', 'medic', 'engineer', 'marksman', 'gunner',
  'a10', 'lav', 'repair', 'drone',
] as const;

/**
 * One pose: vehicle (u8), flags (u16), rotor (f32), position (3 × f32), rotation (4 × i16)
 * and velocity (3 × i16), little-endian.
 */
export const POSE_BYTES = 33;
/** First byte of a binary message: a pose from a player, and a list of poses from the relay. */
export const BIN_POSE = 1;
export const BIN_POSES = 2;
/** Each pose in the relay's list is preceded by the player's id (u16) and how long it was held (u8, HELD_STEP ms). */
export const POSE_ENTRY = POSE_BYTES + 3;
export const HELD_STEP = 2;
const Q_SCALE = 32767, V_SCALE = 40;

const i16 = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v)));

/** Write a pose at `o`. An unknown vehicle goes as 255. */
export function writePose(d: DataView, o: number, m: PoseMsg): void {
  const s = m.s;
  const code = (VEHICLE_CODES as readonly string[]).indexOf(m.a);
  d.setUint8(o, code < 0 ? 255 : code);
  d.setUint16(o + 1, m.f, true);
  d.setFloat32(o + 3, m.r, true);
  for (let k = 0; k < 3; k++) d.setFloat32(o + 7 + 4 * k, s[k], true);
  for (let k = 0; k < 4; k++) d.setInt16(o + 19 + 2 * k, i16(s[3 + k] * Q_SCALE), true);
  for (let k = 0; k < 3; k++) d.setInt16(o + 27 + 2 * k, i16(s[7 + k] * V_SCALE), true);
}

/** Read the pose at `o`, or null when it holds nonsense. */
export function readPose(d: DataView, o: number): PoseMsg | null {
  const s = new Array<number>(10);
  for (let k = 0; k < 3; k++) s[k] = d.getFloat32(o + 7 + 4 * k, true);
  for (let k = 0; k < 4; k++) s[3 + k] = d.getInt16(o + 19 + 2 * k, true) / Q_SCALE;
  for (let k = 0; k < 3; k++) s[7 + k] = d.getInt16(o + 27 + 2 * k, true) / V_SCALE;
  const r = d.getFloat32(o + 3, true);
  if (!Number.isFinite(r) || !Number.isFinite(s[0]) || !Number.isFinite(s[1]) || !Number.isFinite(s[2])) return null;
  return { t: 'p', a: VEHICLE_CODES[d.getUint8(o)] ?? '?', s, r, f: d.getUint16(o + 1, true) };
}

/** A pose as a player sends it. */
export function encodePoseBytes(m: PoseMsg): ArrayBuffer {
  const b = new ArrayBuffer(1 + POSE_BYTES), d = new DataView(b);
  d.setUint8(0, BIN_POSE);
  writePose(d, 1, m);
  return b;
}

/** The poses in one of the relay's lists: whose, how long each was held (s), and the pose. */
export function decodePoses(b: ArrayBuffer): { from: number; held: number; msg: PoseMsg }[] {
  const out: { from: number; held: number; msg: PoseMsg }[] = [];
  const d = new DataView(b);
  if (b.byteLength < 1 || d.getUint8(0) !== BIN_POSES) return out;
  for (let o = 1; o + POSE_ENTRY <= b.byteLength; o += POSE_ENTRY) {
    const msg = readPose(d, o + 3);
    if (msg) out.push({ from: d.getUint16(o, true), held: (d.getUint8(o + 2) * HELD_STEP) / 1000, msg });
  }
  return out;
}

/**
 * How near a burst of rounds comes to a point: the closest any of them passes in its first
 * few seconds (straight lines: near enough to decide who should see it).
 */
export function burstDistance(b: number[], x: number, y: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i + SHOT_STRIDE <= b.length; i += SHOT_STRIDE) {
    const vx = b[i + 3], vy = b[i + 4], vz = b[i + 5], dx = x - b[i], dy = y - b[i + 1], dz = z - b[i + 2];
    const vv = vx * vx + vy * vy + vz * vz;
    const t = vv > 1 ? Math.max(0, Math.min(6, (dx * vx + dy * vy + dz * vz) / vv)) : 0;
    best = Math.min(best, Math.hypot(dx - vx * t, dy - vy * t, dz - vz * t));
  }
  return best;
}

const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) < 1e6;
const isNums = (v: unknown, stride: number, most: number): v is number[] =>
  Array.isArray(v) && v.length % stride === 0 && v.length <= stride * most && v.every(Number.isFinite);
const isRecord = (v: unknown): v is DamageRecord => {
  const r = v as DamageRecord;
  return !!r && typeof r.i === 'string' && r.i.length > 0 && r.i.length < 48 && typeof r.s === 'string' && r.s.length > 0 && r.s.length < 12
    && Number.isInteger(r.t) && r.t >= 0 && r.t < 1e7 && isNums(r.h, STRIKE_STRIDE, MAX_STRIKES) && r.h.every((n) => Number.isInteger(n) && Math.abs(n) < 1e7);
};
const isSquad = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= MAX_SQUADS;
const isMask = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 256;
const isKey = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 16;

/** True when a decoded message is a well-formed game event. */
export function isEvent(m: unknown): m is EventMsg {
  const e = (m as EventMsg)?.e as GameEvent | undefined;
  if (!e || (m as EventMsg).t !== 'ev') return false;
  switch (e.k) {
    case 'part': return typeof e.id === 'string' && e.id.length < 64 && Number.isInteger(e.i) && e.i >= 0 && e.i < 256;
    case 'cmp': return typeof e.id === 'string' && e.id.length < 64;
    case 'boom': return [e.x, e.y, e.z, e.s].every(Number.isFinite);
    case 'launch': return [e.x, e.y, e.z].every(Number.isFinite) && (e.at === undefined || isId(e.at));
    case 'flare': return [e.x, e.y, e.z].every(Number.isFinite);
    case 'hit': return isId(e.to) && Number.isFinite(e.a) && e.a > 0 && e.a <= 1.5 && Number.isFinite(e.c) && e.c >= 0 && e.c <= 1 && typeof e.m === 'boolean'
      && (e.p === undefined || (Number.isFinite(e.p) && e.p >= 0 && e.p < 5000))
      && (e.fx === undefined || Number.isFinite(e.fx)) && (e.fz === undefined || Number.isFinite(e.fz));
    case 'match': return isNums(e.m, 1, 64);
    case 'sq': return isNums(e.s, SQUAD_STRIDE, MAX_SQUADS) && e.s.length > 0;
    case 'sqb': return isSquad(e.s) && Number.isInteger(e.a) && e.a >= 0 && e.a <= 3 && isMask(e.m) && [e.x, e.z, e.h].every(Number.isFinite);
    case 'sqh': return isSquad(e.s) && isMask(e.m) && e.m > 0 && (e.g === undefined || Number.isSafeInteger(e.g)) && (e.up === undefined || typeof e.up === 'boolean');
    case 'bld': return typeof e.id === 'string' && e.id.length < 48 && (e.q === undefined || typeof e.q === 'boolean')
      && (e.d === undefined || (Array.isArray(e.d) && e.d.length <= MAX_RECORDS && e.d.every(isRecord)));
    case 'kill': return isId(e.by);
    case 'wx':
      return Number.isFinite(e.h) && e.h >= 0 && e.h <= 24 && isKey(e.m) && isKey(e.tg) && isKey(e.pv)
        && [e.b, e.hd, e.t, e.wd, e.ws].every(Number.isFinite) && e.b >= 0 && e.b <= 1 && e.ws >= 0 && e.ws < 80
        && isNums(e.fr, WX_MIX, 1) && e.fr.length === WX_MIX && isNums(e.to, WX_MIX, 1) && e.to.length === WX_MIX
        && (e.set === undefined || typeof e.set === 'boolean');
    case 'gr': return [e.x, e.y, e.z, e.vx, e.vy, e.vz].every(Number.isFinite) && Number.isFinite(e.t) && e.t >= 0 && e.t < 20 && (e.s === 0 || e.s === 1);
    case 'say': return typeof e.s === 'string' && e.s.length > 0 && e.s.length <= CHAT_MAX && cleanChat(e.s) === e.s;
    case 'rd': return isId(e.to) && typeof e.on === 'boolean';
    case 'shot': return isNums(e.b, SHOT_STRIDE, MAX_SHOTS) && e.b.length > 0;
    case 'msl': return isNums(e.m, MSL_STRIDE, MAX_TRACKS);
    default: return false;
  }
}

/** Put damage records into as few events as they fit in. A record with many holes is split: each part stands on its own. */
export function packDamage(records: DamageRecord[], quiet = false): Extract<GameEvent, { k: 'bld' }>[] {
  const out: Extract<GameEvent, { k: 'bld' }>[] = [];
  let d: DamageRecord[] = [], size = 0;
  const flush = () => {
    if (d.length) out.push({ k: 'bld', id: DAMAGE_ID, d, ...(quiet ? { q: true } : {}) });
    d = [];
    size = 0;
  };
  for (const r of records) {
    const most = MAX_STRIKES * STRIKE_STRIDE;
    for (let k = 0; k === 0 || k < r.h.length; k += most) {
      const part = { ...r, h: r.h.slice(k, k + most) }, n = JSON.stringify(part).length + 1;
      if (d.length >= MAX_RECORDS || size + n > DAMAGE_CHARS) flush();
      d.push(part);
      size += n;
    }
  }
  flush();
  return out;
}
