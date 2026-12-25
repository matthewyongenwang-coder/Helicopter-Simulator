import { ColliderKind } from '../world/structures';
import { BATTERY_ARC, CHAFF, COMPOUNDS, ENEMY, FLARES, LOADOUTS, matchLoadout, nukeLoadout, PVP, SEEKER, SUPPLY, type ArtilleryRound, type BombKind, type BombSpec, type EnemyGun, type Loadout, type MissileSpec } from '../data/weapons';
import { nukeImpact } from '../data/nuke';
import { compoundsNear, PART_TYPES, type CompoundPart, type CompoundSite, type PartType } from '../world/compounds';
import { newSample } from '../world/terrain';
import type { World } from '../world/world';
import type { CraterField } from '../world/craters';
import { newSolidHit, type SolidHit } from './colliders';
import { dropAt, fade, GRENADES, ON_FOOT, type HandArm } from '../data/arms';
import { FIRE, GUNS } from '../data/squads';
import { isGround, VEHICLES, type FormKind } from '../data/vehicles';
import { Grenades } from './grenades';
import { Hands } from './hands';
import { DRONE_BUMP, DRONE_PLUNGE, DRONE_SEEN, droneRisk, flyDrone, newDrone, type DroneFlight, type DroneLoss, type DroneStick, type DroneWorld } from './drone';
import { NO_PERKS, perkEffects, perkLoadout, type PerkEffects } from '../data/perks';

/**
 * The shooting war: the player's guns, missiles and flares, the compounds'
 * machine guns, flak and surface-to-air missiles, and everything in flight
 * between them. Pure logic with no rendering: the renderer, HUD and audio read
 * its state and drain its event queue each frame.
 */

const G = 9.81;
/** A bomb leaves the rack this much faster downward than the aircraft (m/s). */
const BOMB_EJECT = 2;
/** Share of the blast radius that does real damage: inside it the sight calls the target. */
const BOMB_LETHAL = 0.6;
/** The barrier round a compound: height above its footing, and half its thickness (m). */
const WALL = { height: 2.4, half: 0.75 };
/** A target this close to where the bombs would fall (m) makes it a bomb run. */
const BOMB_RUN = 1500;
/** Bomb models as other pilots' games are told them: a fired round's tracer field is BOMB_CODE + its index. */
export const BOMB_KINDS: readonly BombKind[] = ['mk82', 'mk84', 'cbu', 'jdam', 'mop', 'bomblet', 'nuke'];
export const BOMB_CODE = 10;

/** The aircraft as combat sees it, at this frame's render pose. */
export interface PlayerState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Body → world rotation. */
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  /** Radius of the sphere enemy fire must hit. */
  radius: number;
  /** Height above the ground. */
  agl: number;
  alive: boolean;
  /** The aircraft's damage multiplier. */
  fragility: number;
  /** Armour (ground vehicles), mm: rounds that cannot get through do nothing. */
  armor?: number;
  /** The armour a shot from (x, z) meets, where the face it strikes matters. */
  armorFrom?: (x: number, z: number) => number;
  /** A ground vehicle. */
  ground?: boolean;
  /** Someone on foot: the height of their eyes (world), and how far down on one knee they are (0 to 1). */
  foot?: boolean;
  eyeY?: number;
  kneel?: number;
}

/** A soldier a round has met: how far along its step, whose squad, and which of them. */
export interface Struck {
  t: number;
  squad: number;
  k: number;
  /** Where it takes them. */
  zone: Zone;
}

/** Soldiers, as combat needs them (SquadFight). */
export interface Troops {
  /** Let them shoot. */
  update(dt: number, p: PlayerState): void;
  struck(ax: number, ay: number, az: number, bx: number, by: number, bz: number, side: 0 | 1): Struck | null;
  /** `harm`: share of a player's health the round takes. */
  hit(s: Struck, fromX: number, fromZ: number, harm: number): void;
  blast(x: number, y: number, z: number, damage: number, radius: number): void;
  /** Distance to the nearest hostile soldier within `reach`, or Infinity. */
  nearest(x: number, y: number, z: number, reach: number): number;
  /** The nearest squad of the player's side that this gun of a compound can see within `reach`: its id and how far, or null. */
  prey(gun: PartState, reach: number): { id: number; d: number } | null;
  /** Where that squad is now (chest height), or null once it is gone. */
  at(id: number): { x: number; y: number; z: number } | null;
  /** A gun's round at a squad does this much harm: 1 is one soldier, on average. */
  rake(id: number, harm: number, fromX: number, fromZ: number): void;
}

export interface CombatInput {
  /** Gun trigger held. */
  gun: boolean;
  /** Missile and flare buttons pressed this frame. */
  missile: boolean;
  flares: boolean;
  /** Missile button held down: ripple fire as fast as the rails reload. */
  missileHeld?: boolean;
  /** The sight line: from the camera through the reticle (unit direction). */
  ray: { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number } | null;
  /** Main gun trigger (tanks), a bomb release, a change of shell. */
  cannon?: boolean;
  bomb?: boolean;
  switchAmmo?: boolean;
  /** A ground vehicle's gun: the muzzle and the way the barrel points (world). */
  barrel?: { x: number; y: number; z: number; dx: number; dy: number; dz: number } | null;
  /** Artillery: the launcher is laid on the target's bearing and raised, so a round may leave. */
  artyLaid?: boolean;
  /** On foot: sights up, a fresh pull of the trigger, reload, and a weapon picked by number (−1: the next one). */
  aimed?: boolean;
  /** On foot: a grenade thrown. */
  frag?: boolean;
  smoke?: boolean;
  pull?: boolean;
  reload?: boolean;
  arm?: number;
  /** A radar-laid gun's computed lead on a tracked aircraft (unit direction, raised for drop), or null. */
  lead?: { dx: number; dy: number; dz: number } | null;
}

/** Artillery may not be aimed within this distance of a spawn area in a match, m. */
export const NO_FIRE_MARGIN = 150;

/** Another pilot's aircraft as this game sees it (where it is drawn), for aiming and hits. */
export interface PilotTarget {
  id: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Radius of the sphere shots must hit. */
  radius: number;
  alive: boolean;
  /** Flying (air-to-air missiles and radar only lock aircraft). */
  air?: boolean;
  /** On foot: how tall they stand now (0 or absent: a vehicle). */
  tall?: number;
  /** The vehicle they are in, for the perks this game's seekers must respect. */
  vehicle?: string;
}

/** A hit this game scored on another pilot, to be sent to them. */
export interface PvpHit {
  id: number;
  amount: number;
  crit: number;
  missile: boolean;
  /** Penetration, mm, and where the shot came from (their game works out which armour it met). */
  pen?: number;
  fx?: number;
  fy?: number;
  fz?: number;
}

export interface CombatHost {
  /** Apply damage to the aircraft (already scaled for its fragility). `crit` is the chance of a tail-rotor hit. */
  hit(amount: number, reason: string, crit: number): void;
}

export interface PartState {
  def: CompoundPart;
  type: PartType;
  index: number;
  hp: number;
  dead: boolean;
  /** Hit-box centre. */
  cx: number;
  cy: number;
  cz: number;
  /** Gun or launcher position. */
  mx: number;
  my: number;
  mz: number;
  /** Where the mount points (world yaw, pitch), for the renderer. */
  aimYaw: number;
  aimPitch: number;
  cool: number;
  burst: number;
  shot: number;
  biasX: number;
  biasY: number;
  biasZ: number;
  /** SAM: seconds of lock built up, and time until the next launch. */
  lock: number;
  reload: number;
  /** Seconds since this mount last fired, for muzzle flashes. */
  flash: number;
  /** The friendly squad it has turned on instead of the player, if any, and when it next looks round for one. */
  squad: number | null;
  look: number;
}

export interface CompoundState {
  site: CompoundSite;
  parts: PartState[];
  hp: number;
  maxHp: number;
  destroyed: boolean;
  /** The compound can see the aircraft. */
  sees: boolean;
  seeTimer: number;
  /** It can see the player's drone, and when it next looks. */
  seesDrone: boolean;
  droneTimer: number;
  /** Distance to the aircraft. */
  dist: number;
  /** Some weapon here is in range and shooting. */
  engaged: boolean;
  /**
   * Blast damage beyond what the parts it hit could absorb: it shakes the
   * whole compound, so a heavy warhead is not wasted on a light target.
   */
  structural: number;
  /** Combat clock time at which a fallen compound is rebuilt. */
  respawnAt: number;
  /** How far a friendly squad has got with taking the fallen compound (0–1), and whether it is theirs now (Holds). Neither is rebuilt. */
  taking: number;
  held: boolean;
}

export const enum Owner {
  Player = 0,
  Mg = 1,
  Aaa = 2,
  /** A soldier's rifle, and the rockets one of them carries. */
  Rifle = 3,
  Rocket = 4,
}

/** What the player is told when a round of each kind finishes them off. */
const HIT_BY: Record<Owner, string> = {
  [Owner.Player]: 'Shot down',
  [Owner.Mg]: 'Shot down by machine-gun fire',
  [Owner.Aaa]: 'Shot down by anti-aircraft fire',
  [Owner.Rifle]: 'Shot down by rifle fire',
  [Owner.Rocket]: 'Knocked out by a rocket launcher',
};

/** Bursts of explosive minigun rounds shown as one: within this far (m) and long (s), and no more than this many at once. */
const FLASH = { reach: 14, hold: 0.11, most: 2 };

export interface Bullet {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  owner: Owner;
  damage: number;
  splash: number;
  tracer: boolean;
  nearMissed: boolean;
  /** How far it has come from the muzzle, m. */
  flown?: number;
  /** Fired by another pilot: drawn and stopped by what it hits, but their game decides the damage. */
  remote?: boolean;
  /** Squads shooting at each other or at a compound: drawn, but the round hurts nobody (they wear their target down at a set rate). */
  show?: boolean;
  /** A soldier's round: which side fired it. */
  team?: 0 | 1;
  /** Armour it goes through, mm. */
  pen?: number;
  /** Falling at least this steeply (deg) it meets the roof (see GunSpec.plunge). */
  plunge?: number;
  /** A tank shell (bigger tracer and impact), or a bomb (bursts on whatever it meets). */
  shell?: boolean;
  /** A gunship's explosive round: the size of its burst (overrides the size from its splash). */
  blast?: number;
  /** Fired by a soldier: share of another soldier's health it takes. */
  flesh?: number;
  /** From the hands: how that fades with the distance flown, and how the air slows it (see HandArm). */
  reach?: HandArm['reach'];
  drag?: number;
  /** From a soldier's launcher: drawn as a rocket. */
  rocket?: boolean;
  /** From an automatic gun with explosive rounds: its bursts are shown a few at a time (see `flash`). */
  rapid?: boolean;
  bomb?: boolean;
  /** A bomb of this aircraft's: where it will come down, and the combat time it gets there. */
  fall?: BombFall;
  /** A bomb's model, and the size of its burst (default 3). */
  kind?: BombKind;
  size?: number;
  /** A cluster dispenser, still closed. */
  cluster?: BombSpec['cluster'];
  /** One of a cluster's bomblets: it bursts without a report of its own. */
  bomblet?: boolean;
  /** A guided bomb's aim: a point, or another pilot followed as they move. */
  guide?: { x: number; y: number; z: number; pilot: number | null; accel: number };
}

/**
 * The penetration a round is reported with against a vehicle. The target's game judges it by the
 * face it came from; one plunging onto a ground vehicle whose roof it beats goes in whatever
 * that face is, so it is sent as more than any plate.
 */
export function penOn(b: Pick<Bullet, 'pen' | 'plunge' | 'vx' | 'vy' | 'vz'>, vehicle?: string): number {
  const pen = b.pen ?? 12;
  if (b.plunge === undefined || !vehicle || !Object.hasOwn(VEHICLES, vehicle)) return pen;
  const spec = VEHICLES[vehicle];
  const steep = Math.atan2(-b.vy, Math.hypot(b.vx, b.vz)) >= (b.plunge * Math.PI) / 180;
  return isGround(spec) && steep && pen >= spec.armor.top ? THROUGH_ROOF : pen;
}
const THROUGH_ROOF = 2000;

/** Where a bomb will strike the ground, and when (combat time). */
export interface BombFall {
  x: number;
  y: number;
  z: number;
  at: number;
}

/**
 * The bomb sight: where a bomb let go now would come down (continuously computed impact point),
 * how long it would fall, and what in a compound stands inside its blast there.
 */
export interface BombSight {
  on: boolean;
  x: number;
  y: number;
  z: number;
  /** Seconds of fall. */
  t: number;
  /** Blast radius, m. */
  radius: number;
  /** The live target nearest the impact point inside the lethal part of the blast, if any. */
  target: string | null;
  /** On a bomb run: a compound or another pilot stands near the impact point. */
  run: boolean;
  /** The nuclear bomb is selected: `t` is the time to its burst, and `radius` how far it kills. */
  nuke: boolean;
}

/** Another pilot's missile, flown by their game and followed here from its reported track. */
export interface RemoteTrack {
  /** Pilot who fired it, and their id for it. */
  from: number;
  id: number;
  /** It is chasing this aircraft. */
  atMe: boolean;
  /** Combat time of the last report. */
  seenAt: number;
  /** Distance still to close on the reported position, eased out over a few frames. */
  cx: number;
  cy: number;
  cz: number;
}

export type MissileTarget =
  | { kind: 'player' }
  | { kind: 'flare'; flare: Flare }
  | { kind: 'pilot'; id: number }
  | { kind: 'point'; x: number; y: number; z: number; part: PartState | null }
  | { kind: 'none' };

export interface Missile {
  enemy: boolean;
  x: number;
  y: number;
  z: number;
  /** Heading (unit) and speed once the motor runs; free-fall velocity before. */
  dx: number;
  dy: number;
  dz: number;
  speed: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  /** Seconds of drop before the motor lights (player missiles fall clear of the rails). */
  delay: number;
  target: MissileTarget;
  minDist: number;
  alive: boolean;
  /** Launcher, so a SAM site waits for its last shot. */
  source: PartState | null;
  /** Combat time a pilot's flare was last weighed against this missile. */
  decoyAt?: number;
  /** The aircraft a flare pulled it off, which the seeker may take back. */
  prey?: MissileTarget;
  /** Combat time the seeker last looked for its prey while on a flare. */
  recheckAt?: number;
  /** The seeker's lagging picture of an aircraft target: position, velocity, acceleration, and the last true velocity. */
  seen?: number[];
  /** This aircraft's missiles: a number other pilots' games know it by. */
  id?: number;
  /** Another pilot's missile (see RemoteTrack). */
  remote?: RemoteTrack;
  /** Artillery: the round it is (otherwise the loadout's missile), flown high toward a map point. */
  spec?: MissileSpec;
  loft?: number;
  arty?: boolean;
  /** Top speed for this flight (short artillery shots fly slower, so they can bend into the arc). */
  vmax?: number;
  /** A drone, flown by its pilot (ours) or followed from reports (another's: `theirs`). */
  drone?: DroneFlight;
  /** Another player's drone: whether they are on the other side, and when a round of ours last struck it. */
  theirs?: { foe: boolean; struckAt: number };
}

/** A missile coming for this aircraft: a SAM, or another pilot's missile locked on to it. */
export function chasesPlayer(m: Missile): boolean {
  return m.alive && ((m.enemy && m.target.kind === 'player') || !!m.remote?.atMe);
}

/** A round another pilot fired, waiting to appear when their aircraft is drawn firing it. */
interface QueuedRound {
  /** From someone on foot. */
  foot?: boolean;
  at: number;
  b: Bullet;
  advance: number;
  from: number;
}

export interface Flare {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  /** Dropped by another pilot: it can lure missiles chasing them, never the SAMs chasing you. */
  remote?: boolean;
}

export type CombatEvent =
  /** `size` 1 is a 20 to 30 mm cannon, less for machine guns. */
  | { type: 'gunFire'; x: number; y: number; z: number; dx: number; dy: number; dz: number; size: number }
  | { type: 'cannonFire'; x: number; y: number; z: number; dx: number; dy: number; dz: number; remote?: boolean }
  | { type: 'artyLaunch'; x: number; y: number; z: number; heavy: boolean }
  | { type: 'artyImpact'; x: number; y: number; z: number; heavy: boolean }
  | { type: 'bombRelease'; x: number; y: number; z: number; kind?: BombKind }
  /** The nuclear bomb left the bay, with this position and velocity; or it stayed aboard, and why. */
  | { type: 'nukeRelease'; x: number; y: number; z: number; vx: number; vy: number; vz: number }
  | { type: 'nukeHeld'; why: string }
  /** The bomb selector moved to another type (by hand, or because the last one ran out). */
  | { type: 'bombSelect'; name: string; left: number }
  /**
   * One of this aircraft's bombs went off: whether it hurt anything, the targets it destroyed
   * (and the first one's name), and when it hurt nothing, how far it fell from the nearest
   * target (null: none near). `troops`: the soldiers it put down.
   */
  | { type: 'bombHit'; x: number; y: number; z: number; hit: boolean; kills: number; killed: string | null; troops: number; miss: number | null }
  /** A soldier's launcher fired. */
  | { type: 'rocketFire'; x: number; y: number; z: number; dx: number; dy: number; dz: number }
  /** A soldier is out of the fight. `last`: nobody in the squad is left. */
  | { type: 'soldierDown'; x: number; y: number; z: number; team: 0 | 1; byPlayer: boolean; last: boolean }
  | { type: 'enemyFire'; x: number; y: number; z: number; kind: Owner; dist: number; remote?: boolean }
  // `cal`: the round's damage, which sizes the dent it leaves in the ground. `wall`: it struck a
  // building or other structure, facing along this normal. `soft`: it struck a soldier.
  | { type: 'impact'; x: number; y: number; z: number; water: boolean; hit: boolean; player: boolean; cal?: number; wall?: [number, number, number]; shell?: boolean; soft?: boolean }
  | { type: 'flak'; x: number; y: number; z: number }
  // `remote`: it happened in another pilot's world and was passed on by the relay.
  /** `show`: for the eye only (another pilot's wreck going up); it damages nothing. */
  | { type: 'explosion'; x: number; y: number; z: number; size: number; remote?: boolean; show?: boolean }
  | { type: 'partDestroyed'; x: number; y: number; z: number; size: number; part: PartState; compound: CompoundState; remote?: boolean }
  | { type: 'compoundDestroyed'; compound: CompoundState; remote?: boolean }
  | { type: 'compoundRespawned'; compound: CompoundState }
  | { type: 'missileLaunch'; enemy: boolean; x: number; y: number; z: number; remote?: boolean; at?: number }
  /** Our drone left its tray, or ended without being flown into something. */
  | { type: 'droneLaunch'; x: number; y: number; z: number }
  | { type: 'droneLost'; x: number; y: number; z: number; why: DroneLoss | 'shot' }
  | { type: 'flare'; x: number; y: number; z: number; remote?: boolean }
  /** A gunship's battery fired: which gun (its index), from where and along which line. */
  | { type: 'batteryFire'; gun: number; size: number; x: number; y: number; z: number; dx: number; dy: number; dz: number }
  /** A bundle of chaff bursting into a cloud. */
  | { type: 'chaff'; x: number; y: number; z: number }
  /** A gunship's area lock taken (on), let go, or tried with nothing under the sight (none). */
  | { type: 'areaLock'; on: boolean; none?: boolean; x: number; y: number; z: number }
  | { type: 'playerHit'; amount: number; fromX: number; fromZ: number; missile: boolean }
  | { type: 'nearMiss' }
  | { type: 'hitConfirm'; kill: boolean }
  | { type: 'locked' }
  /** On foot: a shot from the weapon in hand, a reload begun, a weapon brought up. */
  | { type: 'handFire'; arm: HandArm; x: number; y: number; z: number; dx: number; dy: number; dz: number }
  /** A reload begins, or the next shell of one: how long it takes, and whether the weapon was empty. */
  | { type: 'reload'; arm: HandArm; time: number; dry: boolean }
  | { type: 'draw'; arm: HandArm }
  /** A grenade leaves this player's hand, bounces, or a smoke grenade opens. */
  | { type: 'toss'; x: number; y: number; z: number; vx: number; vy: number; vz: number; fuse: number; smoke: boolean }
  | { type: 'clink'; x: number; y: number; z: number }
  | { type: 'smokeOut'; x: number; y: number; z: number }
  /** The missile in hand has nothing locked. */
  | { type: 'noLock' }
  | { type: 'empty'; weapon: 'gun' | 'missile' | 'flares' | 'bombs' | 'grenades' };

interface PendingBlast {
  t: number;
  x: number;
  y: number;
  z: number;
  damage: number;
  radius: number;
  size: number;
}

/** Where the sight line meets the world, and what is under the reticle. */
export interface AimState {
  x: number;
  y: number;
  z: number;
  dist: number;
  part: PartState | null;
  compound: CompoundState | null;
  /** On foot: an enemy, a machine or a target is squarely under the sights. */
  enemy: boolean;
}

export interface LockState {
  /** Another pilot being locked (takes priority over compound parts). */
  pilot: PilotTarget | null;
  part: PartState | null;
  compound: CompoundState | null;
  progress: number;
  locked: boolean;
}

/** Remaining strength shown on the HUD: 1 intact, 0 the moment it falls. */
export function compoundHealth(c: CompoundState): number {
  if (c.destroyed) return 0;
  const f = c.hp / c.maxHp;
  return Math.max(0, Math.min(1, (f - COMPOUNDS.breakAt) / (1 - COMPOUNDS.breakAt)));
}

/** What a vehicle's weapons have left (see `stow`). */
const STOWED = ['gunAmmo', 'shellsLeft', 'shell', 'bombStock', 'bombType', 'missilesLeft', 'rocketsLeft', 'heavyLeft', 'flaresLeft', 'chaffLeft', 'batteryAmmo', 'gunSel'] as const;

export class Combat {
  /** Every compound the aircraft has come near this session, live or wrecked. */
  readonly compounds = new Map<string, CompoundState>();
  /** Compounds near enough to matter this frame. */
  active: CompoundState[] = [];
  readonly bullets: Bullet[] = [];
  readonly missiles: Missile[] = [];
  readonly flares: Flare[] = [];
  /** Chaff clouds in the air (radar decoys; they drift and fall slowly). */
  readonly chaff: Flare[] = [];
  events: CombatEvent[] = [];
  readonly aim: AimState = { x: 0, y: 0, z: 0, dist: 0, part: null, compound: null, enemy: false };
  readonly lock: LockState = { pilot: null, part: null, compound: null, progress: 0, locked: false };

  loadout: Loadout = LOADOUTS.medium;
  /** A match against other players: shorter seeker and artillery reach (MATCH_RULES). */
  matchRules = false;
  /** The squads go on fighting while this player is in the menu or paused: others are here too. */
  shared = false;
  /** Another player is within `r` of a point (set by Multiplayer). */
  company: ((x: number, z: number, r: number) => boolean) | null = null;
  gunAmmo = 0;
  missilesLeft = 0;
  /** Artillery: rounds left, the point picked on the map, rounds still to leave in this fire mission, and splashes to show. */
  rocketsLeft = 0;
  heavyLeft = 0;
  artyTarget: { x: number; z: number } | null = null;
  artyQueue: { kind: 'rocket' | 'heavy'; n: number; x: number; z: number } | null = null;
  private artyTimer = 0;
  /** The launcher is laid but a building or high ground sits in the first part of the climb. */
  artyMasked = false;
  /** Recent impacts (combat time), for the fire map. */
  readonly artySplashes: { x: number; z: number; t: number; heavy: boolean }[] = [];
  flaresLeft = 0;
  chaffLeft = 0;
  /** A gunship's battery: rounds left in each gun, the gun selected, and whether it bears on the sight line. */
  batteryAmmo: number[] = [];
  gunSel = 0;
  readonly battery = { bears: false, tof: 0, range: 0, rounds: 0 };
  /** Countermeasure salvos fired by the missile-warning system (for the HUD). */
  autoSalvos = 0;
  /** Main gun: rounds left of each shell type, the one loaded, and seconds until it is ready. */
  shellsLeft: number[] = [];
  shell = 0;
  reloading = 0;
  /** Bombs left of each type in the loadout, and the type selected. */
  bombStock: number[] = [];
  /** The B-52 is to carry the nuclear bomb (its password has been given); read by arm(). */
  nuke = false;
  /** Why the nuclear bomb cannot be let go just now, for the pilot (see NukeWar); null: free to drop. */
  nukeHold: (() => string | null) | null = null;
  bombType = 0;
  /** Bombs left of the selected type. */
  get bombsLeft(): number {
    return this.bombStock[this.bombType] ?? 0;
  }
  set bombsLeft(n: number) {
    if (this.bombStock.length) this.bombStock[this.bombType] = n;
  }
  /** Every bomb still aboard. */
  get bombsTotal(): number {
    let n = 0;
    for (const k of this.bombStock) n += k;
    return n;
  }
  /** The bomb type selected. */
  get bomb(): BombSpec | undefined {
    return this.loadout.bombs?.[this.bombType];
  }
  /** Where a bomb released now would land (aircraft with bombs aboard). */
  readonly bombSight: BombSight = { on: false, x: 0, y: 0, z: 0, t: 0, radius: 0, target: null, run: false, nuke: false };
  destroyedCount = 0;
  /** Seconds of combat so far: the clock compound rebuilds run on. */
  time = 0;
  /** Threat picture for the warning system. */
  samLocking = false;
  incoming = 0;
  /** World bearings (atan2 of x, z offsets) of compounds shooting at the aircraft. */
  threats: number[] = [];
  /** Other pilots' aircraft, refreshed every frame by multiplayer. */
  pilots: PilotTarget[] = [];
  /** This vehicle's perks (data/perks.ts), set by `arm`. */
  perk: PerkEffects = NO_PERKS;
  /** Hits scored on other pilots since multiplayer last collected them. */
  pvpHits: PvpHit[] = [];
  /** Missiles other pilots have fired at this aircraft that have not reported a track yet. */
  extraIncoming = 0;
  /**
   * Online: every round this aircraft fires is noted here (x, y, z, vx, vy, vz,
   * combat time, tracer) for multiplayer to pass on, which empties it.
   */
  recordShots = false;
  readonly firedRounds: number[] = [];
  /** Start position: no compounds near it. */
  home = { x: 0, z: 0 };

  private sites = new Map<string, CompoundSite | null>();
  /** Wrecks reported by other pilots for compounds this aircraft has not reached yet. */
  private remoteParts = new Map<string, Set<number>>();
  /** Fallen elsewhere: combat-clock time it fell. */
  private remoteCmps = new Map<string, number>();
  private refreshTimer = 0;
  private gunTimer = 0;
  private muzzle = 0;
  private missileTimer = 0;
  private flareQueue = 0;
  private flareTimer = 0;
  private flareCool = 0;
  private dispenser = 0;
  private lockCheck = 0;
  private lockVisible = false;
  private aimTimer = 0;
  private pending: PendingBlast[] = [];
  private nextMissileId = 1;
  /** The aircraft as of the last update. */
  private lastP: PlayerState | null = null;
  private queuedRounds: QueuedRound[] = [];
  private gunAcc = 0;
  private bombTimer = 0;
  /** Bombs of a stick still to go, and their type. */
  private stickLeft = 0;
  private stickType = 0;
  private sightTimer = 0;
  /** This frame's barrel, for launchers on a turret. */
  private barrel: CombatInput['barrel'] = null;
  private flareAcc = 0;
  private chaffAcc = 0;
  private batAcc: number[] = [];
  /** Missiles chasing the aircraft that the warning system has already answered. */
  private autoSeen = 0;
  private missileAcc = 0;
  private shellAcc = 0;
  private sample = newSample();
  private readonly rand: () => number;
  private v = [0, 0, 0];
  private u = [0, 0, 0];

  constructor(private world: World, private host: CombatHost, rand: () => number = Math.random) {
    this.rand = rand;
  }

  /** Load the weapons for an aircraft and clear everything in the air (a fresh spawn). */
  arm(aircraftId: string): void {
    const stock = LOADOUTS[aircraftId] ?? { flares: 30, salvo: 4, dispensers: [[-1, -0.5, 1.5], [1, -0.5, 1.5]] };
    const base = this.nuke && aircraftId === 'b52' ? nukeLoadout(stock) : stock;
    this.perk = perkEffects(aircraftId);
    this.loadout = perkLoadout(aircraftId, this.matchRules ? matchLoadout(aircraftId, base) : base);
    this.mountBase = null;
    this.hands = this.loadout.arms ? new Hands(this.loadout.arms, this.loadout.grenades) : null;
    this.takeUp();
    this.flashes.length = 0;
    this.gunAmmo = this.loadout.gun?.ammo ?? 0;
    this.shellsLeft = this.loadout.cannon?.shells.map((q) => q.ammo) ?? [];
    this.shell = 0;
    this.reloading = 0;
    this.bombStock = this.loadout.bombs?.map((b) => b.count) ?? [];
    this.bombType = 0;
    this.stickLeft = 0;
    this.missilesLeft = this.loadout.missile?.rails.length ?? 0;
    this.rocketsLeft = this.loadout.artillery?.rocket.count ?? 0;
    this.heavyLeft = this.loadout.artillery?.heavy.count ?? 0;
    this.artyTarget = null;
    this.artyQueue = null;
    this.artyTimer = 0;
    this.artyMasked = false;
    this.artySplashes.length = 0;
    this.flaresLeft = this.loadout.flares;
    this.chaffLeft = this.loadout.chaff ?? 0;
    this.batteryAmmo = this.loadout.battery?.map((g) => g.ammo) ?? [];
    this.batAcc = this.batteryAmmo.map(() => 0);
    this.gunSel = 0;
    this.battery.bears = false;
    this.autoSeen = 0;
    this.autoSalvos = 0;
    this.chaff.length = 0;
    this.bullets.length = 0;
    this.missiles.length = 0;
    this.grenades.clear();
    this.flares.length = 0;
    this.pending.length = 0;
    this.events.length = 0;
    this.flareQueue = 0;
    this.gunTimer = this.missileTimer = this.flareCool = 0;
    this.lock.pilot = null;
    this.lock.part = null;
    this.lock.compound = null;
    this.lock.progress = 0;
    this.lock.locked = false;
    this.samLocking = false;
    this.incoming = 0;
    this.threats.length = 0;
    this.refreshTimer = 0;
    for (const c of this.compounds.values()) {
      for (const p of c.parts) {
        p.lock = 0;
        p.reload = 2;
        p.cool = 1 + this.rand() * 2;
        p.burst = 0;
      }
    }
  }

  /** A vehicle that changes shape: its guns and launchers are where this shape puts them. Ammunition and locks carry on. */
  remount(kind: FormKind): void {
    const L = this.loadout, m = L.mounts?.[kind];
    if (!m) return;
    this.mountBase ??= { gun: L.gun, missile: L.missile };
    if (this.mountBase.gun) L.gun = { ...this.mountBase.gun, ...m.gun };
    if (this.mountBase.missile) L.missile = { ...this.mountBase.missile, ...m.missile };
  }
  /** On foot: what is carried and how much is left of it. */
  hands: Hands | null = null;

  /** The weapon in the hands, or null in a vehicle. */
  get inHand(): HandArm | null {
    return this.hands ? this.hands.arms[this.hands.i] : null;
  }

  private mountBase: Pick<Loadout, 'gun' | 'missile'> | null = null;

  /** Everything left in the racks, to put a vehicle's weapons back as they were with `unstow`. */
  stow(): unknown {
    const k = this as unknown as Record<string, unknown>;
    return { loadout: this.loadout, perk: this.perk, mountBase: this.mountBase, state: Object.fromEntries(STOWED.map((f) => [f, Array.isArray(k[f]) ? [...(k[f] as unknown[])] : k[f]])) };
  }

  unstow(s: unknown): void {
    const q = s as { loadout: Loadout; perk: PerkEffects; mountBase: Pick<Loadout, 'gun' | 'missile'> | null; state: Record<string, unknown> };
    this.loadout = q.loadout;
    this.perk = q.perk;
    this.mountBase = q.mountBase;
    Object.assign(this, q.state);
  }

  /** Reload a vehicle standing empty from what `stow` put away, for `dt` seconds of a supply point's work. True once it is full. */
  rearmStowed(s: unknown, dt: number): boolean {
    const mine = this.stow();
    this.unstow(s);
    const full = this.fullyArmed;
    if (!full) {
      this.rearm(dt, SUPPLY.gunTime, SUPPLY.flareTime, SUPPLY.missileEvery);
      Object.assign(s as object, this.stow());
    }
    this.unstow(mine);
    return full;
  }

  /** Back on foot with what was carried before. */
  giveHands(h: Hands): void {
    this.hands = h;
    this.takeUp();
  }

  /** How far rounds from the hands stray now, radians: what the crosshair shows. */
  spread(p: PlayerState, aimed: boolean): number {
    const H = this.hands, a = this.inHand;
    if (!H || !a) return 0;
    return (aimed ? a.aimed : a.hip * (1 - 0.35 * (p.kneel ?? 0))) * (a.look === 'machinegun' && (p.kneel ?? 0) > 0.5 ? 0.5 : 1) * (1 + Math.hypot(p.vx, p.vz) * 0.16) + H.bloom * (aimed ? 0.35 : 1);
  }

  /** True when every gun, rail and flare bucket is full. */
  get fullyArmed(): boolean {
    const L = this.loadout;
    if (this.hands) return this.hands.full;
    return this.gunAmmo >= (L.gun?.ammo ?? 0) && this.missilesLeft >= (L.missile?.rails.length ?? 0) && this.flaresLeft >= L.flares &&
      (L.bombs ?? []).every((b, i) => this.bombStock[i] >= b.count) && (L.cannon?.shells ?? []).every((q, i) => this.shellsLeft[i] >= q.ammo) &&
      this.rocketsLeft >= (L.artillery?.rocket.count ?? 0) && this.heavyLeft >= (L.artillery?.heavy.count ?? 0) &&
      this.chaffLeft >= (L.chaff ?? 0) && (L.battery ?? []).every((g, i) => this.batteryAmmo[i] >= g.ammo);
  }

  /**
   * Reload from a supply point over `dt` seconds: the gun and flares fill at a
   * steady rate, missiles go back on their rails one at a time.
   */
  rearm(dt: number, gunTime: number, flareTime: number, missileEvery: number): void {
    if (this.hands) {
      this.hands.restock(dt / ON_FOOT.restock);
      this.takeUp();
      return;
    }
    const L = this.loadout;
    if (L.gun && this.gunAmmo < L.gun.ammo) {
      this.gunAcc += (L.gun.ammo / gunTime) * dt;
      const n = Math.floor(this.gunAcc);
      this.gunAcc -= n;
      this.gunAmmo = Math.min(L.gun.ammo, this.gunAmmo + n);
    }
    if (this.flaresLeft < L.flares) {
      this.flareAcc += (L.flares / flareTime) * dt;
      const n = Math.floor(this.flareAcc);
      this.flareAcc -= n;
      this.flaresLeft = Math.min(L.flares, this.flaresLeft + n);
    }
    const ch = L.chaff ?? 0;
    if (this.chaffLeft < ch) {
      this.chaffAcc += (ch / flareTime) * dt;
      const n = Math.floor(this.chaffAcc);
      this.chaffAcc -= n;
      this.chaffLeft = Math.min(ch, this.chaffLeft + n);
    }
    // The gunship's guns fill together, each at its own rate (the howitzer's shells a few at a time).
    L.battery?.forEach((g, i) => {
      if (this.batteryAmmo[i] >= g.ammo) return;
      this.batAcc[i] += (g.ammo / gunTime) * dt;
      const n = Math.floor(this.batAcc[i]);
      this.batAcc[i] -= n;
      this.batteryAmmo[i] = Math.min(g.ammo, this.batteryAmmo[i] + n);
    });
    // Shells and bombs come aboard one at a time, like missiles.
    const shells = L.cannon?.shells ?? [];
    const short = shells.findIndex((q, i) => this.shellsLeft[i] < q.ammo);
    const bombI = (L.bombs ?? []).findIndex((b, i) => this.bombStock[i] < b.count);
    const bombShort = bombI >= 0;
    // A rocket pod is swapped round by round here; the heavy missile goes in last.
    const rocketShort = this.rocketsLeft < (L.artillery?.rocket.count ?? 0);
    const heavyShort = this.heavyLeft < (L.artillery?.heavy.count ?? 0);
    if (short >= 0 || bombShort || rocketShort || heavyShort) {
      this.shellAcc += dt;
      const each = short >= 0 ? 0.12 : bombShort ? (L.bombs![bombI].load ?? 1) : rocketShort ? 2 : heavyShort ? 4 : 1;
      if (this.shellAcc >= missileEvery * each) {
        this.shellAcc = 0;
        if (short >= 0) this.shellsLeft[short]++;
        else if (bombShort) this.bombStock[bombI]++;
        else if (rocketShort) this.rocketsLeft++;
        else this.heavyLeft++;
      }
    }
    const rails = L.missile?.rails.length ?? 0;
    if (this.missilesLeft < rails) {
      this.missileAcc += dt;
      if (this.missileAcc >= missileEvery) {
        this.missileAcc = 0;
        this.missilesLeft++;
      }
    } else this.missileAcc = 0;
  }

  takeEvents(): CombatEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  /** Soldiers on the ground, and the side this vehicle is on (its fire never hurts its own). */
  troops: Troops | null = null;
  side: 0 | 1 = 0;
  /** The player as squads in a match see them while they are in the menu: not there. */
  private nobody = {} as PlayerState;
  /** The vehicle as of the last update. */
  get player(): PlayerState | null {
    return this.lastP;
  }

  /** Holes blasted in the ground (the game's), which shots and blasts then reach into. */
  craters: CraterField | null = null;
  /** Buildings, decks and masts: rounds and missiles stop on them (and damage what they hit). */
  solids: { test(ax: number, ay: number, az: number, bx: number, by: number, bz: number, out: SolidHit): boolean; hit(h: SolidHit, damage: number): void } | null = null;
  private solidHit = newSolidHit();
  private losHit = newSolidHit();

  /** A building stands between these two points. */
  occluded(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    return !!this.solids && this.solids.test(ax, ay, az, bx, by, bz, this.losHit);
  }

  /**
   * A round flying a→b bursts beside (px, py, pz): is a building in the way? Seen from where
   * the path comes closest, as the burst would be, not from the step's start (a round can round
   * a corner in one step). That point is kept a little short of b, which may lie on a wall it
   * struck, so it stays on the open side.
   */
  burstBlocked(ax: number, ay: number, az: number, bx: number, by: number, bz: number, px: number, py: number, pz: number): boolean {
    const sx = bx - ax, sy = by - ay, sz = bz - az;
    const ll = sx * sx + sy * sy + sz * sz;
    const len = Math.sqrt(ll) || 1;
    const tMax = Math.max(0, 1 - 0.3 / len);
    const t = ll > 0 ? Math.max(0, Math.min(tMax, ((px - ax) * sx + (py - ay) * sy + (pz - az) * sz) / ll)) : 0;
    return this.occluded(ax + sx * t, ay + sy * t, az + sz * t, px, py, pz);
  }

  /**
   * Something seen from (ax, ay, az) at (tx, ty, tz) is in cover: a tree stands in the last
   * stretch of the sight line before it (a seeker cannot see through a wood to an aircraft or
   * vehicle sheltering in it).
   */
  covered(ax: number, ay: number, az: number, tx: number, ty: number, tz: number): boolean {
    const d = Math.hypot(tx - ax, ty - ay, tz - az);
    if (d < 1 || !this.solids) return false;
    const k = Math.min(1, 70 / d);
    return this.solids.test(tx + (ax - tx) * k, ty + (ay - ty) * k, tz + (az - tz) * k, tx, ty, tz, this.losHit) && this.losHit.kind >= ColliderKind.Trunk;
  }

  /** Ground or sea surface under a point. */
  surface(x: number, z: number, detail = 12): number {
    const h = Math.max(0, this.world.sample(x, z, detail, this.sample));
    return this.craters && h > 0 ? Math.max(0.05, h + this.craters.delta(x, z)) : h;
  }

  /** True when nothing but air lies between two points. */
  lineOfSight(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    if (this.grenades.veiled(ax, ay, az, bx, by, bz)) return false;
    const d = Math.hypot(bx - ax, bz - az);
    const n = Math.max(6, Math.min(36, Math.ceil(d / 70)));
    for (let k = 1; k < n; k++) {
      const t = k / n;
      const x = ax + (bx - ax) * t, y = ay + (by - ay) * t, z = az + (bz - az) * t;
      if (y < this.surface(x, z, 40) + 1.5) return false;
    }
    return true;
  }

  /** A soldier at one point can see the other: no ground, building, wood or compound wall between. `at`: the part of a compound looked at, which does not hide itself. */
  sight(ax: number, ay: number, az: number, bx: number, by: number, bz: number, at?: PartState): boolean {
    const d = Math.hypot(bx - ax, bz - az);
    const n = Math.max(4, Math.min(40, Math.ceil(d / 12)));
    for (let k = 1; k < n; k++) {
      const t = k / n;
      if (ay + (by - ay) * t < this.surface(ax + (bx - ax) * t, az + (bz - az) * t) + 0.2) return false;
    }
    return !this.grenades.veiled(ax, ay, az, bx, by, bz) && !this.blocked(ax, ay, az, bx, by, bz, at);
  }

  /** Something solid between two points: a building, a tree, or a compound's walls and what stands inside them. */
  blocked(ax: number, ay: number, az: number, bx: number, by: number, bz: number, at?: PartState): boolean {
    return this.occluded(ax, ay, az, bx, by, bz) || this.walled(ax, ay, az, bx, by, bz, true, at);
  }

  /**
   * A compound's wall (or, with `parts`, a building of one still standing) cuts this line. A line
   * that only touches one, such as a burst against its face, does not count.
   */
  private walled(ax: number, ay: number, az: number, bx: number, by: number, bz: number, parts: boolean, at?: PartState): boolean {
    const mx = (ax + bx) / 2, mz = (az + bz) / 2, half = Math.hypot(bx - ax, bz - az) / 2;
    for (const c of this.active) {
      const s = c.site;
      if (Math.hypot(s.x - mx, s.z - mz) > s.half * 1.6 + half) continue;
      for (const w of s.walls) if (cutsBox(ax, ay, az, bx, by, bz, w.x, w.y + WALL.height / 2 - 0.6, w.z, w.yaw, w.len / 2, WALL.height / 2 + 0.6, WALL.half)) return true;
      if (parts) for (const q of c.parts) if (!q.dead && q !== at && cutsBox(ax, ay, az, bx, by, bz, q.cx, q.cy, q.cz, q.def.yaw, q.type.hx, q.type.hy, q.type.hz)) return true;
    }
    return false;
  }

  update(dt: number, p: PlayerState, input: CombatInput, live: boolean): void {
    if (dt <= 0) return;
    this.time += dt;
    this.lastP = p;
    this.refreshTimer -= dt;
    if (this.refreshTimer <= 0) {
      this.refreshTimer = 1;
      this.respawnDue(p);
      this.refresh(p);
    }
    for (const c of this.active) c.dist = Math.hypot(c.site.x - p.x, c.site.z - p.z);
    this.updateAim(dt, input);
    if (live) {
      this.updatePlayerWeapons(dt, p, input);
      this.updateEnemies(dt, p);
      this.troops?.update(dt, p);
    } else if (this.matchRules || this.shared) this.troops?.update(dt, Object.assign(this.nobody, p, { alive: false }));
    this.bombTimer -= dt;
    this.updateBombSight(dt, p, live);
    this.updateFlares(dt);
    this.releaseRounds();
    this.updateBullets(dt, p);
    this.updateMissiles(dt, p);
    this.updateGrenades(dt);
    this.updatePending(dt);
    this.incoming = this.extraIncoming;
    for (const m of this.missiles) if (chasesPlayer(m)) this.incoming++;
  }

  // ---- Compounds ------------------------------------------------------------------

  private refresh(p: PlayerState): void {
    const sites = compoundsNear(this.world, p.x, p.z, COMPOUNDS.activeRange, this.sites, { x: this.home.x, z: this.home.z, r: COMPOUNDS.homeClear });
    this.active = sites.map((s) => this.compounds.get(s.id) ?? this.makeCompound(s));
    // Forget generated cells once the cache grows; they are cheap to make again.
    if (this.sites.size > 600) this.sites.clear();
  }

  private makeCompound(site: CompoundSite): CompoundState {
    const parts = site.parts.map((def, index): PartState => {
      const type = PART_TYPES[def.kind];
      return {
        def, type, index, hp: type.hp, dead: false,
        cx: def.x, cy: def.y + type.hy - 0.25, cz: def.z,
        mx: def.x, my: def.y + (type.mount ?? type.hy * 2), mz: def.z,
        aimYaw: def.yaw, aimPitch: 0.25,
        cool: 1 + this.rand() * 2, burst: 0, shot: 0, biasX: 0, biasY: 0, biasZ: 0,
        lock: 0, reload: 2, flash: 9, squad: null, look: (index % 6) * GUNS.look / 6,
      };
    });
    const maxHp = parts.reduce((s, q) => s + q.hp, 0);
    const c: CompoundState = { site, parts, hp: maxHp, maxHp, structural: 0, destroyed: false, sees: false, seeTimer: this.rand() * 0.4, seesDrone: false, droneTimer: 0, dist: Infinity, engaged: false, respawnAt: Infinity, taking: 0, held: false };
    this.compounds.set(site.id, c);
    // Wrecked by another pilot before this aircraft came near: it is already a ruin, no blasts.
    const dead = this.remoteParts.get(site.id);
    if (dead) for (const i of dead) if (parts[i]) { parts[i].hp = 0; parts[i].dead = true; }
    const fell = this.remoteCmps.get(site.id);
    if (fell !== undefined) {
      this.wreck(c);
      c.respawnAt = fell + COMPOUNDS.respawnTime;
    }
    else if (dead) {
      c.hp = Math.max(0, parts.reduce((s, q) => s + Math.max(0, q.hp), 0));
      if (c.hp <= COMPOUNDS.breakAt * c.maxHp) this.wreck(c);
    }
    this.remoteParts.delete(site.id);
    this.remoteCmps.delete(site.id);
    return c;
  }

  /** Down with no blasts or events; the rebuild clock starts. */
  private wreck(c: CompoundState): void {
    c.destroyed = true;
    c.engaged = c.held = false;
    c.taking = c.hp = 0;
    c.respawnAt = this.time + COMPOUNDS.respawnTime;
    for (const q of c.parts) {
      q.dead = true;
      q.hp = 0;
    }
  }

  /**
   * A part another pilot destroyed. It blows up here too, but sets nothing else
   * off: their world sends its own chain of secondary blasts.
   */
  applyRemotePart(id: string, index: number): void {
    const c = this.compounds.get(id);
    if (!c) {
      let s = this.remoteParts.get(id);
      if (!s) this.remoteParts.set(id, (s = new Set()));
      s.add(index);
      return;
    }
    const part = c.parts[index];
    if (!part || part.dead || c.destroyed) return;
    part.hp = 0;
    part.dead = true;
    const t = part.type;
    const size = Math.min(2.2, 0.5 + Math.max(t.hx, t.hz, t.hy) / 5);
    this.events.push({ type: 'partDestroyed', x: part.cx, y: part.cy, z: part.cz, size, part, compound: c, remote: true });
    this.recount(c);
  }

  /** A compound another pilot brought down `age` seconds ago; it rebuilds on the same schedule as theirs. */
  applyRemoteCompound(id: string, age = 0): void {
    const fell = this.time - Math.max(0, Math.min(COMPOUNDS.respawnTime, age));
    const c = this.compounds.get(id);
    if (!c) {
      this.remoteCmps.set(id, fell);
      return;
    }
    if (c.destroyed) return;
    this.destroyCompound(c, true);
    c.respawnAt = fell + COMPOUNDS.respawnTime;
  }

  /** Damage one part; it may go up, and take the compound with it. Returns the damage the part could not absorb. */
  damagePart(c: CompoundState, part: PartState, amount: number, byPlayer: boolean): number {
    if (part.dead || c.destroyed || amount <= 0) return 0;
    const excess = Math.max(0, amount - part.hp);
    part.hp -= amount;
    const kill = part.hp <= 0;
    if (byPlayer) this.events.push({ type: 'hitConfirm', kill });
    if (kill) {
      part.hp = 0;
      part.dead = true;
      const t = part.type;
      const size = Math.min(2.2, 0.5 + Math.max(t.hx, t.hz, t.hy) / 5);
      this.events.push({ type: 'partDestroyed', x: part.cx, y: part.cy, z: part.cz, size, part, compound: c });
      if (t.secondary) {
        this.pending.push({ t: 0.15 + this.rand() * 0.45, x: part.cx, y: part.cy + 1, z: part.cz, damage: t.secondary[0], radius: t.secondary[1], size: 0.7 + t.secondary[1] / 25 });
      }
    }
    this.recount(c);
    return excess;
  }

  private recount(c: CompoundState): void {
    if (c.destroyed) return;
    c.hp = Math.max(0, c.parts.reduce((s, q) => s + Math.max(0, q.hp), 0) - c.structural);
    if (c.hp <= COMPOUNDS.breakAt * c.maxHp) this.destroyCompound(c);
  }

  destroyCompound(c: CompoundState, remote = false): void {
    if (c.destroyed) return;
    this.wreck(c);
    if (!remote) this.destroyedCount++;
    this.events.push({ type: 'compoundDestroyed', compound: c, remote });
    for (const m of this.missiles) if (m.source && c.parts.includes(m.source)) m.source = null;
  }

  /** Start the wait for a fallen compound's rebuilding afresh. */
  rebuildLater(c: CompoundState): void {
    c.respawnAt = this.time + COMPOUNDS.respawnTime;
  }

  /** Fallen compounds whose time is up are rebuilt, once the aircraft is well clear of them. */
  private respawnDue(p: PlayerState): void {
    for (const c of this.compounds.values()) {
      if (!c.destroyed || c.held || c.taking > 0 || this.time < c.respawnAt) continue;
      if (Math.hypot(c.site.x - p.x, c.site.z - p.z) < COMPOUNDS.respawnClear || this.company?.(c.site.x, c.site.z, COMPOUNDS.respawnClear)) continue;
      this.respawnCompound(c);
    }
  }

  /** The enemy moves back in: every part stands again at full strength, guns cold. */
  respawnCompound(c: CompoundState): void {
    if (!c.destroyed) return;
    for (const q of c.parts) {
      q.hp = q.type.hp;
      q.dead = false;
      q.aimYaw = q.def.yaw;
      q.aimPitch = 0.25;
      q.cool = 1 + this.rand() * 2;
      q.burst = 0;
      q.lock = 0;
      q.reload = 3;
      q.flash = 9;
    }
    c.structural = 0;
    c.hp = c.maxHp;
    c.destroyed = false;
    c.sees = false;
    c.engaged = c.held = false;
    c.taking = 0;
    c.respawnAt = Infinity;
    this.events.push({ type: 'compoundRespawned', compound: c });
  }

  /** Blast damage to every part within `radius` of a point. */
  blast(x: number, y: number, z: number, damage: number, radius: number, byPlayer: boolean): void {
    for (const c of this.active) {
      if (c.destroyed || Math.hypot(c.site.x - x, c.site.z - z) > c.site.half * 1.6 + radius) continue;
      let excess = 0;
      for (const q of c.parts) {
        if (q.dead) continue;
        const d = this.boxDistance(q, x, y, z);
        if (d < radius) excess += this.damagePart(c, q, damage * Math.pow(1 - d / radius, 0.8), byPlayer);
      }
      if (excess > 0 && !c.destroyed) {
        c.structural += excess * COMPOUNDS.structuralShare;
        this.recount(c);
      }
    }
    // Last, so whatever this blast has just brought down shelters nobody.
    if (byPlayer) {
      this.troops?.blast(x, y, z, damage, radius);
      this.burstOnFoot(x, y, z, damage, radius);
    }
  }

  private boxDistance(q: PartState, x: number, y: number, z: number): number {
    const t = q.type, yaw = q.def.yaw;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const dx = x - q.cx, dz = z - q.cz;
    const lx = dx * c - dz * s, lz = dx * s + dz * c, ly = y - q.cy;
    const ox = Math.max(0, Math.abs(lx) - t.hx), oy = Math.max(0, Math.abs(ly) - t.hy - 0.25), oz = Math.max(0, Math.abs(lz) - t.hz);
    return Math.hypot(ox, oy, oz);
  }

  /** First live part a segment passes through, with the fraction along it. */
  private segmentPart(ax: number, ay: number, az: number, bx: number, by: number, bz: number): { t: number; c: CompoundState; q: PartState } | null {
    let best: { t: number; c: CompoundState; q: PartState } | null = null;
    const len = Math.hypot(bx - ax, by - ay, bz - az);
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    for (const c of this.active) {
      if (c.destroyed) continue;
      // Quick reject: the compound is nowhere near the segment.
      if (Math.hypot(c.site.x - mx, c.site.z - mz) > c.site.half * 1.6 + len / 2) continue;
      for (const q of c.parts) {
        if (q.dead) continue;
        const t = this.segmentBox(q, ax, ay, az, bx, by, bz);
        if (t < (best?.t ?? Infinity)) best = { t, c, q };
      }
    }
    return best;
  }

  private segmentBox(q: PartState, ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
    const T = q.type, yaw = q.def.yaw;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const adx = ax - q.cx, adz = az - q.cz, bdx = bx - q.cx, bdz = bz - q.cz;
    const lax = adx * c - adz * s, laz = adx * s + adz * c;
    const lbx = bdx * c - bdz * s, lbz = bdx * s + bdz * c;
    const a = [lax, ay - q.cy, laz], d = [lbx - lax, by - ay, lbz - laz], h = [T.hx, T.hy + 0.25, T.hz];
    let t0 = 0, t1 = 1;
    for (let k = 0; k < 3; k++) {
      if (Math.abs(d[k]) < 1e-9) {
        if (Math.abs(a[k]) > h[k]) return Infinity;
        continue;
      }
      let u = (-h[k] - a[k]) / d[k], v = (h[k] - a[k]) / d[k];
      if (u > v) [u, v] = [v, u];
      t0 = Math.max(t0, u);
      t1 = Math.min(t1, v);
      if (t0 > t1) return Infinity;
    }
    return t0;
  }

  // ---- Aim and lock ---------------------------------------------------------------

  private updateAim(dt: number, input: CombatInput): void {
    const r = input.ray;
    if (!r) return;
    this.aimTimer -= dt;
    if (this.aimTimer > 0) return;
    this.aimTimer = 1 / 30;
    const far = Math.max(4500, this.loadout.missile?.guidance === 'saclos' ? 0 : Math.min(7000, this.loadout.missile?.lockRange ?? 0));
    // Terrain: march out with a growing step, then refine the crossing.
    let hitT = far;
    let prevT = 0;
    for (let t = 4; t < far; t += 6 + t * 0.045) {
      const y = r.oy + r.dy * t;
      if (y < this.surface(r.ox + r.dx * t, r.oz + r.dz * t, 24)) {
        let lo = prevT, hi = t;
        for (let k = 0; k < 7; k++) {
          const m = (lo + hi) / 2;
          if (r.oy + r.dy * m < this.surface(r.ox + r.dx * m, r.oz + r.dz * m, 12)) hi = m;
          else lo = m;
        }
        hitT = hi;
        break;
      }
      prevT = t;
    }
    const hit = this.segmentPart(r.ox, r.oy, r.oz, r.ox + r.dx * hitT, r.oy + r.dy * hitT, r.oz + r.dz * hitT);
    let t = hit ? hit.t * hitT : hitT, foe = false;
    // Another aircraft on the sight line is what the guns range on, not the ground behind it.
    for (const q of this.pilots) {
      if (!q.alive) continue;
      const along = (q.x - r.ox) * r.dx + (q.y - r.oy) * r.dy + (q.z - r.oz) * r.dz;
      if (along <= 0 || along >= t) continue;
      const off = Math.hypot(r.ox + r.dx * along - q.x, r.oy + r.dy * along - q.y, r.oz + r.dz * along - q.z);
      if (off < q.radius * 2) t = along;
      foe = off < q.radius * (this.hands ? 1 : 2);
    }
    // So is an enemy player's drone, or a gun below the camera would shoot under something that small.
    for (const m of this.missiles) {
      if (!m.alive || !m.theirs?.foe) continue;
      const along = (m.x - r.ox) * r.dx + (m.y - r.oy) * r.dy + (m.z - r.oz) * r.dz;
      if (along <= 0 || along >= t || Math.hypot(r.ox + r.dx * along - m.x, r.oy + r.dy * along - m.y, r.oz + r.dz * along - m.z) > 1.5 + along * 0.008) continue;
      t = along;
      foe = true;
    }
    // On foot the shot leaves from the shoulder, not the camera: what the sights rest on has to be exact.
    if (this.hands) {
      // Walls, a stretch at a time: one long line crosses more ground than a single test will look over.
      for (let from = 0; from < Math.min(t, 1200); from += 150) {
        const to = Math.min(t, from + 150);
        if (!this.solids?.test(r.ox + r.dx * from, r.oy + r.dy * from, r.oz + r.dz * from, r.ox + r.dx * to, r.oy + r.dy * to, r.oz + r.dz * to, this.solidHit)) continue;
        const wall = Math.hypot(this.solidHit.x - r.ox, this.solidHit.y - r.oy, this.solidHit.z - r.oz);
        if (wall < t - 3) foe = false;
        t = wall;
        break;
      }
      const u = Math.min(t, 400), man = this.troops?.struck(r.ox, r.oy, r.oz, r.ox + r.dx * u, r.oy + r.dy * u, r.oz + r.dz * u, this.side);
      if (man) {
        t = Math.min(t, man.t * u);
        foe = true;
      }
    }
    const a = this.aim;
    a.x = r.ox + r.dx * t;
    a.y = r.oy + r.dy * t;
    a.z = r.oz + r.dz * t;
    a.dist = t;
    a.part = hit?.q ?? null;
    a.compound = hit?.c ?? null;
    a.enemy = foe || (!!hit && t > hit.t * hitT - 1 && !hit.c.held);
    // A compound counts as under the reticle even between its buildings.
    if (!a.compound && t < far) {
      for (const c of this.active) {
        if (!c.destroyed && Math.hypot(c.site.x - a.x, c.site.z - a.z) < c.site.half * 1.15) a.compound = c;
      }
    }
  }

  private updateLock(dt: number, p: PlayerState, input: CombatInput): void {
    const m = this.loadout.missile, L = this.lock;
    if (!m || !input.ray || this.missilesLeft <= 0 || !p.alive) {
      L.pilot = null;
      L.part = null;
      L.compound = null;
      L.progress = 0;
      L.locked = false;
      return;
    }
    const r = input.ray;
    const cone = Math.cos((m.lockCone * Math.PI) / 180);
    // Another pilot inside the seeker's cone comes first: whoever sits closest to the sight line.
    let pilot: PilotTarget | null = null, pilotScore = cone;
    if (m.guidance === 'saclos' || m.guidance === 'drone') {
      // Wire-guided, or a drone: no lock, the gunner flies it.
      L.pilot = null;
      L.part = null;
      L.compound = null;
      L.progress = 0;
      L.locked = false;
      return;
    }
    const airOnly = m.guidance === 'air';
    for (const q of this.pilots) {
      if (!q.alive || (airOnly && !q.air)) continue;
      const dx = q.x - r.ox, dy = q.y - r.oy, dz = q.z - r.oz;
      const d = Math.hypot(dx, dy, dz);
      // A stealthy target is only seen inside part of the seeker's reach.
      if (d < 5 || d > m.lockRange * perkEffects(q.vehicle).seekerRange) continue;
      const dot = (dx * r.dx + dy * r.dy + dz * r.dz) / d + (L.pilot?.id === q.id ? 0.004 : 0);
      if (dot > pilotScore) {
        pilotScore = dot;
        pilot = q;
      }
    }
    if (pilot) {
      if (L.pilot?.id !== pilot.id) {
        L.progress = 0;
        L.locked = false;
        this.lockCheck = 0;
      }
      L.pilot = pilot;
      L.part = null;
      L.compound = null;
      this.lockCheck -= dt;
      if (this.lockCheck <= 0) {
        this.lockCheck = 0.25;
        this.lockVisible = this.lineOfSight(p.x, p.y - 1, p.z, pilot.x, pilot.y, pilot.z) && !this.covered(p.x, p.y - 1, p.z, pilot.x, pilot.y, pilot.z);
      }
      if (!this.lockVisible) {
        L.progress = Math.max(0, L.progress - dt * 2);
        L.locked = false;
        return;
      }
      L.progress = Math.min(1, L.progress + dt / (m.lockTime * perkEffects(pilot.vehicle).seekerTime));
      if (L.progress >= 1 && !L.locked) {
        L.locked = true;
        this.events.push({ type: 'locked' });
      }
      return;
    }
    if (L.pilot) {
      L.pilot = null;
      L.progress = 0;
      L.locked = false;
    }
    if (airOnly) {
      // Air-to-air and surface-to-air seekers see nothing on the ground.
      L.part = null;
      L.compound = null;
      L.progress = 0;
      L.locked = false;
      return;
    }
    let best: PartState | null = this.aim.part, bestC: CompoundState | null = this.aim.compound;
    if (best && Math.hypot(best.cx - p.x, best.cy - p.y, best.cz - p.z) > m.lockRange) best = null;
    if (!best) {
      let bestScore = cone;
      bestC = null;
      // Hold on to the part already being tracked unless another sits clearly nearer the sight line.
      const cur = L.part;
      if (cur && !cur.dead && L.compound && !L.compound.destroyed) {
        const dx = cur.cx - r.ox, dy = cur.cy - r.oy, dz = cur.cz - r.oz;
        const dot = (dx * r.dx + dy * r.dy + dz * r.dz) / Math.hypot(dx, dy, dz);
        if (dot > cone && Math.hypot(cur.cx - p.x, cur.cz - p.z) < m.lockRange) {
          best = cur;
          bestC = L.compound;
          bestScore = dot + 0.004;
        }
      }
      for (const c of this.active) {
        if (c.destroyed || c.dist > m.lockRange + 200) continue;
        for (const q of c.parts) {
          if (q.dead) continue;
          const dx = q.cx - r.ox, dy = q.cy - r.oy, dz = q.cz - r.oz;
          const dot = (dx * r.dx + dy * r.dy + dz * r.dz) / Math.hypot(dx, dy, dz);
          // Whatever sits closest to the sight line, with a nudge toward the defences.
          const score = dot + (q.type.weapon ? 0.002 : 0);
          if (score > bestScore && Math.hypot(q.cx - p.x, q.cz - p.z) < m.lockRange) {
            bestScore = score;
            best = q;
            bestC = c;
          }
        }
      }
    }
    if (best !== L.part) {
      L.part = best;
      L.compound = bestC;
      L.progress = 0;
      L.locked = false;
      this.lockCheck = 0;
    }
    if (!best) return;
    this.lockCheck -= dt;
    if (this.lockCheck <= 0) {
      this.lockCheck = 0.25;
      this.lockVisible = this.lineOfSight(p.x, p.y - 1, p.z, best.cx, best.cy + best.type.hy * 0.5, best.cz);
    }
    if (!this.lockVisible) {
      L.progress = Math.max(0, L.progress - dt * 2);
      L.locked = false;
      return;
    }
    L.progress = Math.min(1, L.progress + dt / m.lockTime);
    if (L.progress >= 1 && !L.locked) {
      L.locked = true;
      this.events.push({ type: 'locked' });
    }
  }

  // ---- Player weapons ------------------------------------------------------------

  /** Rotate a body-axis vector to world axes at the player's pose (`inv` for world → body). */
  private rotate(p: PlayerState, bx: number, by: number, bz: number, out: number[], inv = false): number[] {
    const x = inv ? -p.qx : p.qx, y = inv ? -p.qy : p.qy, z = inv ? -p.qz : p.qz, w = p.qw;
    const tx = 2 * (y * bz - z * by), ty = 2 * (z * bx - x * bz), tz = 2 * (x * by - y * bx);
    out[0] = bx + w * tx + (y * tz - z * ty);
    out[1] = by + w * ty + (z * tx - x * tz);
    out[2] = bz + w * tz + (x * ty - y * tx);
    return out;
  }

  private updatePlayerWeapons(dt: number, p: PlayerState, input: CombatInput): void {
    this.barrel = input.barrel ?? null;
    this.updateLock(dt, p, input);
    const L = this.loadout;
    if (this.hands) {
      this.useHands(dt, p, input, this.hands);
      return;
    }
    // Gun: the first round leaves the moment the trigger is pressed.
    const gun = L.gun;
    if (gun && input.gun && p.alive) {
      if (this.gunAmmo <= 0) {
        if (this.gunTimer <= 0) this.events.push({ type: 'empty', weapon: 'gun' });
        this.gunTimer = 0.6;
      }
      this.gunTimer -= dt;
      while (this.gunTimer <= 0 && this.gunAmmo > 0) {
        if (gun.onTurret) this.fireTurretGun(p, input);
        else this.fireGun(p);
        this.gunTimer += 1 / gun.rate;
      }
    } else {
      this.gunTimer = Math.max(0, this.gunTimer - dt);
    }

    // Main gun: one shell at a time, then the loader needs `reload` seconds.
    const C = L.cannon;
    if (C) {
      if (input.switchAmmo && C.shells.length > 1) {
        this.shell = (this.shell + 1) % C.shells.length;
        // Swapping what is loaded costs a reload.
        this.reloading = C.reload;
      }
      if (this.reloading > 0) {
        this.reloading = Math.max(0, this.reloading - dt);
        // An empty type is skipped once the loaded one runs out.
        if (this.shellsLeft[this.shell] <= 0) {
          const next = this.shellsLeft.findIndex((n) => n > 0);
          if (next >= 0) this.shell = next;
        }
      }
      if (input.cannon && p.alive) {
        if (this.shellsLeft[this.shell] <= 0) this.events.push({ type: 'empty', weapon: 'gun' });
        else if (this.reloading <= 0) this.fireCannon(p, input);
      }
    }
    if (L.bombs) {
      // The shell selector steps through the bomb types on a vehicle with no main gun.
      if (input.switchAmmo && !C && L.bombs.length > 1) this.selectBomb(true);
      if (input.bomb && p.alive) {
        if (this.bombsTotal <= 0) this.events.push({ type: 'empty', weapon: 'bombs' });
        else {
          if (this.bombsLeft <= 0) this.selectBomb(false);
          // A press lets go a whole stick, rippled out one at a time.
          if (this.stickLeft <= 0 && this.bombTimer <= 0) {
            this.stickType = this.bombType;
            this.stickLeft = Math.min(this.bomb!.stick ?? 1, this.bombsLeft);
          }
        }
      }
      if (this.stickLeft > 0 && p.alive) this.dropBomb(p);
    }

    if (L.artillery) this.updateArtillery(dt, p, input, L.artillery.rocket, L.artillery.heavy);

    this.missileTimer -= dt;
    if ((input.missile || input.missileHeld) && p.alive) {
      // Only a fresh press reports an empty rack, so holding the button does not drone.
      if (!L.missile || this.missilesLeft <= 0) {
        if (input.missile) this.events.push({ type: 'empty', weapon: 'missile' });
      } else if (this.missileTimer <= 0) this.fireMissile(p);
    }

    if (L.battery) this.updateBattery(dt, p, input);

    this.flareCool -= dt;
    if (input.flares && p.alive) {
      if (this.flaresLeft <= 0) this.events.push({ type: 'empty', weapon: 'flares' });
      else if (this.flareCool <= 0) this.salvo(p);
    }
    // A missile-warning system answers every new missile with a salvo of its own.
    if (L.autoDispense && p.alive) {
      let n = 0;
      for (const m of this.missiles) if (chasesPlayer(m)) n++;
      n += this.extraIncoming;
      if (n < this.autoSeen) this.autoSeen = n;
      if (n > this.autoSeen && this.flareCool <= 0 && this.flaresLeft > 0) {
        this.autoSeen = n;
        this.autoSalvos++;
        this.salvo(p);
      }
    }
    if (this.flareQueue > 0) {
      this.flareTimer -= dt;
      if (this.flareTimer <= 0) this.releaseFlares(p);
    }
  }

  // ---- On foot --------------------------------------------------------------------

  /** The seeker looks through the weapon in hand: only a missile launcher has one. */
  private takeUp(): void {
    const H = this.hands;
    if (!H) return;
    this.loadout.missile = this.inHand?.missile;
    this.missilesLeft = this.inHand?.missile ? H.mags[H.i] : 0;
  }

  private useHands(dt: number, p: PlayerState, input: CombatInput, H: Hands): void {
    if (p.alive && input.arm !== undefined && H.pick(input.arm)) {
      this.takeUp();
      this.events.push({ type: 'draw', arm: this.inHand! });
    }
    const a = this.inHand!;
    if (H.update(dt)) {
      this.takeUp();
      // Shells go in one by one.
      if (H.reloading > 0) this.reloadEvent(H);
    }
    if (!p.alive) return;
    if (input.frag || input.smoke) this.toss(p, !input.frag, input, H);
    if (input.reload && H.reload()) this.reloadEvent(H);
    if (input.gun && input.pull) H.breakOff();
    if (!input.gun || !H.ready) return;
    if (!a.auto && !input.pull) return;
    if (H.mags[H.i] <= 0) {
      if (H.reload()) this.reloadEvent(H);
      else if (input.pull) this.events.push({ type: 'empty', weapon: a.missile ? 'missile' : 'gun' });
      return;
    }
    if (a.missile) {
      if (!this.lock.locked) {
        this.events.push({ type: 'noLock' });
        return;
      }
      this.missilesLeft = 1;
      this.missileTimer = 0;
      this.fireMissile(p);
      this.missiles[this.missiles.length - 1].spec = a.missile;
      H.shot(a, this.rand);
      const m = this.missiles[this.missiles.length - 1];
      this.events.push({ type: 'handFire', arm: a, x: m.x, y: m.y, z: m.z, dx: m.dx, dy: m.dy, dz: m.dz });
      this.takeUp();
    } else {
      // More than one a frame when the frame is long; `ready` counts the rounds due.
      for (let n = 0; n < 4 && H.mags[H.i] > 0 && H.ready; n++) this.fireHand(p, a, !!input.aimed, H);
    }
    if (H.mags[H.i] <= 0 && H.reload()) this.reloadEvent(H);
  }

  private reloadEvent(H: Hands): void {
    this.events.push({ type: 'reload', arm: H.arm, time: H.reloadTime, dry: H.dry });
  }

  /** A grenade, thrown the way the player looks and a little up. */
  private toss(p: PlayerState, smoke: boolean, input: CombatInput, H: Hands): void {
    if (!input.ray) return;
    if (!H.toss(smoke, GRENADES.busy)) {
      if (H.bag[smoke ? 1 : 0] <= 0) this.events.push({ type: 'empty', weapon: 'grenades' });
      return;
    }
    const r = input.ray, k = GRENADES.speed, h = Math.hypot(r.dx, r.dz) || 1;
    // From beside the head, but never from the far side of a wall in front of it.
    const ey = p.eyeY ?? p.y + 0.7, sx = p.x - (r.dz / h) * 0.2 + r.dx * 0.35, sy = ey + r.dy * 0.35, sz = p.z + (r.dx / h) * 0.2 + r.dz * 0.35;
    const shut = this.occluded(p.x, ey, p.z, sx, sy, sz);
    const g = {
      x: shut ? p.x : sx, y: shut ? ey : sy, z: shut ? p.z : sz,
      vx: r.dx * k + p.vx * 0.7, vy: r.dy * k + GRENADES.lift, vz: r.dz * k + p.vz * 0.7, fuse: smoke ? GRENADES.smokeFuse : GRENADES.fuse, smoke,
    };
    this.grenades.throw({ ...g, remote: false });
    this.events.push({ type: 'toss', ...g });
  }

  /** Another player's grenade: it flies here too, and their game does the harm. */
  addRemoteGrenade(x: number, y: number, z: number, vx: number, vy: number, vz: number, fuse: number, smoke: boolean): void {
    this.grenades.throw({ x, y, z, vx, vy, vz, fuse, smoke, remote: true });
  }

  /** Grenades in the air and on the ground, and smoke. */
  readonly grenades = new Grenades({
    surface: (x, z) => this.surface(x, z),
    wall: (ax, ay, az, bx, by, bz, out) => (this.solids?.test(ax, ay, az, bx, by, bz, out) ? 'face' : this.walled(ax, ay, az, bx, by, bz, true) ? 'across' : null),
  });

  private updateGrenades(dt: number): void {
    for (const { type, g } of this.grenades.update(dt)) {
      if (type === 'clink') this.events.push({ type: 'clink', x: g.x, y: g.y, z: g.z });
      else if (type === 'smoke') this.events.push({ type: 'smokeOut', x: g.x, y: g.y, z: g.z });
      else if (!g.remote) {
        const F = GRENADES.frag;
        this.events.push({ type: 'explosion', x: g.x, y: g.y + 0.15, z: g.z, size: F.size });
        this.blastAll({ damage: F.damage, splash: F.radius, pen: F.pen } as Bullet, g.x, g.y + 0.15, g.z);
      }
    }
  }

  /** A round from the shoulder toward what the sights are on, allowing for its drop. */
  private fireHand(p: PlayerState, a: HandArm, aimed: boolean, H: Hands): void {
    const ey = p.eyeY ?? p.y + 0.7, t = this.aim;
    let dx = t.x - p.x, dy = t.y - ey, dz = t.z - p.z;
    let l = Math.hypot(dx, dy, dz) || 1;
    // Rockets drop as they fly and the soldier holds over; rifles are all but flat.
    dy += dropAt(a, l, G);
    l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    // Shot spreads round the way the barrel points; a single round strays from it.
    const s = this.spread(p, aimed), stray = a.pellets ? 0 : s, tx = dx, ty = dy, tz = dz;
    dx += this.gauss() * stray; dy += this.gauss() * stray; dz += this.gauss() * stray;
    l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    // From beside the cheek, a little ahead.
    const h = Math.hypot(dx, dz) || 1, rx = -dz / h, rz = dx / h;
    const x = p.x + rx * 0.1 + dx * 0.55, y = ey - 0.09 + dy * 0.55, z = p.z + rz * 0.1 + dz * 0.55;
    H.shot(a, this.rand);
    const rocket = a.blast !== undefined;
    for (let n = 1; n < (a.pellets ?? 0); n++) {
      const qx = tx + this.gauss() * s, qy = ty + this.gauss() * s, qz = tz + this.gauss() * s, ql = (Math.hypot(qx, qy, qz) || 1) / a.speed;
      const q: Bullet = { x, y, z, vx: qx / ql, vy: qy / ql, vz: qz / ql, life: a.life, owner: Owner.Player, damage: a.damage, splash: 0, pen: a.pen, flesh: a.flesh, reach: a.reach, drag: a.drag, tracer: false, nearMissed: true };
      this.bullets.push(q);
      // The others see a few of them.
      if (this.recordShots && n % 3 === 0) this.firedRounds.push(q.x, q.y, q.z, q.vx, q.vy, q.vz, this.time, 0);
    }
    const b: Bullet = {
      x, y, z, vx: dx * a.speed, vy: dy * a.speed, vz: dz * a.speed,
      life: a.life, owner: Owner.Player, damage: a.damage, splash: a.splash, pen: a.pen, flesh: a.flesh, reach: a.reach, drag: a.drag,
      shell: rocket ? true : undefined, blast: a.blast, rocket: rocket || undefined,
      tracer: H.fired % a.tracerEvery === 0, nearMissed: true,
    };
    this.bullets.push(b);
    if (this.recordShots) this.firedRounds.push(b.x, b.y, b.z, b.vx, b.vy, b.vz, this.time, rocket ? 2 : b.tracer ? 1 : 0);
    this.events.push({ type: 'handFire', arm: a, x, y, z, dx, dy, dz });
  }

  /** A burst of this player's, on everyone on foot near it (the shooter too). */
  private burstOnFoot(x: number, y: number, z: number, damage: number, radius: number): void {
    const reach = radius * ON_FOOT.burstReach, full = Math.min(1.6, damage / ON_FOOT.burstDeadly);
    if (full < 0.02 || radius < 1.5) return;
    const share = (qx: number, qy: number, qz: number, tall: number): number => {
      const cy = Math.max(qy - 0.8, Math.min(qy + tall - 0.95, y)), d = Math.hypot(qx - x, cy - y, qz - z);
      if (d >= reach || this.occluded(x, y + 0.3, z, qx, qy + 0.3, qz)) return 0;
      return full * Math.min(1, 1.35 * (1 - d / reach));
    };
    for (const q of this.pilots) {
      if (!q.alive || !q.tall) continue;
      const k = share(q.x, q.y, q.z, q.tall);
      if (k < 0.02) continue;
      this.pvpHits.push({ id: q.id, amount: k, crit: 0, missile: true, pen: 100, fx: x, fy: y, fz: z });
      this.events.push({ type: 'hitConfirm', kill: false });
    }
    const p = this.lastP;
    if (p?.foot && p.alive) {
      const k = share(p.x, p.y, p.z, 1.8);
      if (k >= 0.02) this.hitPlayer(k * this.perk.blastTaken, 'Caught in your own blast', 0, x, z, false);
    }
  }

  /** What a round does to someone on foot, as a share of their health. */
  private flesh(b: Bullet, where: Zone): number {
    const k = where === 'head' ? ON_FOOT.head : where === 'legs' ? ON_FOOT.legs : 1;
    return Math.min(PVP.maxHit, (b.flesh ?? Math.min(1.2, b.damage * ON_FOOT.fleshPerDamage)) * (b.reach ? fade(b.reach, b.flown ?? 0) : 1) * k);
  }

  // ---- Artillery ----------------------------------------------------------------------

  /** Ground distance from the vehicle to a map point, and whether a round of this kind can reach it. */
  artyCheck(kind: 'rocket' | 'heavy', x: number, z: number): { dist: number; ok: boolean; why: string } {
    const A = this.loadout.artillery, p = this.lastP;
    if (!A || !p) return { dist: 0, ok: false, why: 'No launcher' };
    const r = A[kind];
    const dist = Math.hypot(x - p.x, z - p.z);
    if (dist < r.minRange) return { dist, ok: false, why: `Too close: ${(r.minRange / 1000).toFixed(1)} km minimum` };
    if (dist > r.maxRange) return { dist, ok: false, why: `Out of range: ${(r.maxRange / 1000).toFixed(1)} km maximum` };
    // A match: no shelling where either team's vehicles start.
    if (this.matchRules && this.world.arena?.inSpawnZone(x, z, NO_FIRE_MARGIN)) return { dist, ok: false, why: 'No fire: spawn area' };
    if ((kind === 'rocket' ? this.rocketsLeft : this.heavyLeft) <= 0) return { dist, ok: false, why: 'None left: resupply' };
    return { dist, ok: true, why: 'In range' };
  }

  /** Areas artillery may not be aimed at (a match's spawn areas, widened by the margin), x0 z0 x1 z1. */
  get noFireZones(): [number, number, number, number][] {
    if (!this.matchRules || !this.world.arena) return [];
    const m = NO_FIRE_MARGIN;
    return this.world.arena.spawnZones.map(([x0, z0, x1, z1]) => [x0 - m, z0 - m, x1 + m, z1 + m]);
  }

  /** Seconds a round takes to get there (roughly: climb, cruise and dive). */
  artyFlightTime(kind: 'rocket' | 'heavy', dist: number): number {
    const r = this.loadout.artillery?.[kind];
    return r ? 4 + (dist * (1 + r.loft * 0.6)) / (r.speed * 0.85) : 0;
  }

  /** Pick the point on the map the next fire mission goes to. */
  setArtyTarget(x: number, z: number): void {
    this.artyTarget = { x, z };
  }

  /** Start a fire mission on the picked point: `n` rockets, or the heavy missile. False if it cannot go. */
  fireArty(kind: 'rocket' | 'heavy', n = 1): boolean {
    const t = this.artyTarget;
    if (!t || this.artyQueue) return false;
    if (!this.artyCheck(kind, t.x, t.z).ok) {
      this.events.push({ type: 'empty', weapon: 'missile' });
      return false;
    }
    const left = kind === 'rocket' ? this.rocketsLeft : this.heavyLeft;
    this.artyQueue = { kind, n: Math.max(1, Math.min(n, left)), x: t.x, z: t.z };
    return true;
  }

  /** Stop a fire mission that has not finished leaving the launcher. */
  cancelArty(): void {
    this.artyQueue = null;
  }

  /** The bearing and elevation the launcher must be laid on for the current mission or the picked point (null: none). */
  get artyAim(): { x: number; z: number; heavy: boolean } | null {
    const q = this.artyQueue;
    if (q) return { x: q.x, z: q.z, heavy: q.kind === 'heavy' };
    return this.artyTarget ? { ...this.artyTarget, heavy: false } : null;
  }

  /**
   * Whether the first stretch of the climb is clear of buildings and ground. Checked along the
   * bearing the pod points, at a little under the angle the round actually climbs (it bends
   * from the pod's elevation onto its arc), out to `L` metres.
   */
  private launchClear(b: { x: number; y: number; z: number; dx: number; dy: number; dz: number }, loft: number): boolean {
    const L = 600;
    const hl = Math.hypot(b.dx, b.dz) || 1;
    const e = Math.atan(loft * 0.8), ce = Math.cos(e), se = Math.sin(e);
    const dx = (b.dx / hl) * ce, dy = se, dz = (b.dz / hl) * ce;
    if (this.solids && this.solids.test(b.x, b.y, b.z, b.x + dx * L, b.y + dy * L, b.z + dz * L, this.solidHit)) return false;
    for (let k = 1; k <= 12; k++) {
      const t = (k / 12) * L;
      if (b.y + dy * t < this.surface(b.x + dx * t, b.z + dz * t) + 2) return false;
    }
    return true;
  }

  private updateArtillery(dt: number, p: PlayerState, input: CombatInput, rocket: ArtilleryRound, heavy: ArtilleryRound): void {
    this.artyTimer -= dt;
    const aim = this.artyAim;
    this.artyMasked = !!input.artyLaid && !!input.barrel && !!aim && !this.launchClear(input.barrel, (aim.heavy ? heavy : rocket).loft);
    const q = this.artyQueue;
    if (!q || !p.alive) return;
    if (!input.artyLaid || this.artyMasked || this.artyTimer > 0 || !input.barrel) return;
    const r = q.kind === 'rocket' ? rocket : heavy;
    if ((q.kind === 'rocket' ? this.rocketsLeft : this.heavyLeft) <= 0) {
      this.artyQueue = null;
      return;
    }
    if (q.kind === 'rocket') this.rocketsLeft--;
    else this.heavyLeft--;
    q.n--;
    this.artyTimer = r.reload;
    // Each round has its own scatter about the aim point.
    const tx = q.x + this.gauss() * r.spread, tz = q.z + this.gauss() * r.spread;
    const ty = this.surface(tx, tz);
    const b = input.barrel;
    const fired = (q.kind === 'rocket' ? rocket.count - this.rocketsLeft : 1) - 1;
    const cell = r.rails[Math.max(0, fired) % r.rails.length];
    // From its cell at the mouth of the pod, along the pod.
    const sx = -b.dz, sz = b.dx, sl = Math.hypot(sx, sz) || 1;
    const x = b.x + (sx / sl) * cell[0], y = b.y + cell[1], z = b.z + (sz / sl) * cell[0];
    this.missiles.push({
      enemy: false, x, y, z, dx: b.dx, dy: b.dy, dz: b.dz, speed: 60,
      vx: p.vx + b.dx * 60, vy: p.vy + b.dy * 60, vz: p.vz + b.dz * 60,
      age: 0, delay: 0, target: { kind: 'point', x: tx, y: ty, z: tz, part: null }, minDist: Infinity, alive: true, source: null,
      id: this.nextMissileId++, spec: r, loft: r.loft, arty: true,
      vmax: Math.min(r.speed, 220 + Math.hypot(tx - x, tz - z) * 0.07),
    });
    this.events.push({ type: 'missileLaunch', enemy: false, x, y, z });
    this.events.push({ type: 'artyLaunch', x, y, z, heavy: q.kind === 'heavy' });
    if (q.n <= 0) this.artyQueue = null;
  }

  private fireGun(p: PlayerState): void {
    const gun = this.loadout.gun!;
    const mz = gun.muzzles[this.muzzle++ % gun.muzzles.length];
    const o = this.rotate(p, mz[0], mz[1], mz[2], this.v);
    let ox = p.x + o[0], oy = p.y + o[1], oz = p.z + o[2];
    // Toward the aim point, raised for the drop over the distance.
    const a = this.aim;
    let dy = a.y - oy;
    const dx = a.x - ox, dz = a.z - oz;
    const tof = Math.hypot(dx, dy, dz) / gun.speed;
    dy += 0.5 * G * tof * tof;
    // Inside the turret's travel (full travel aims anywhere).
    const b = this.rotate(p, dx, dy, dz, this.u, true);
    const l = Math.hypot(b[0], b[1], b[2]) || 1;
    const R = Math.PI / 180;
    const yaw = Math.max(-gun.yawLimit * R, Math.min(gun.yawLimit * R, Math.atan2(b[0] / l, -b[2] / l)));
    const pitch = Math.max(gun.pitchMin * R, Math.min(gun.pitchMax * R, Math.asin(Math.max(-1, Math.min(1, b[1] / l)))));
    const w = this.rotate(p, Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch), this.u);
    if (gun.reach) {
      ox += w[0] * gun.reach; oy += w[1] * gun.reach; oz += w[2] * gun.reach;
    }
    const s = gun.spread;
    const gx = w[0] + this.gauss() * s, gy = w[1] + this.gauss() * s, gz = w[2] + this.gauss() * s;
    const gl = Math.hypot(gx, gy, gz);
    this.gunAmmo--;
    this.bullets.push({
      x: ox, y: oy, z: oz,
      vx: (gx / gl) * gun.speed + p.vx, vy: (gy / gl) * gun.speed + p.vy, vz: (gz / gl) * gun.speed + p.vz,
      life: gun.blast ? 7 : 4, owner: Owner.Player, damage: gun.damage, splash: gun.splash, pen: gun.pen ?? 12, plunge: gun.plunge,
      shell: gun.blast ? true : undefined, blast: gun.blast, rapid: gun.blast ? true : undefined,
      tracer: this.gunAmmo % gun.tracerEvery === 0, nearMissed: true,
    });
    if (this.recordShots) {
      const b = this.bullets[this.bullets.length - 1];
      this.firedRounds.push(b.x, b.y, b.z, b.vx, b.vy, b.vz, this.time, b.tracer ? 1 : 0);
    }
    this.events.push({ type: 'gunFire', x: ox, y: oy, z: oz, dx: gx / gl, dy: gy / gl, dz: gz / gl, size: Math.min(1.5, 0.45 + gun.damage / 45) });
  }

  /** A turret gun (autocannon, machine gun, coax): from the muzzle along the barrel, not the sight. */
  private fireTurretGun(p: PlayerState, input: CombatInput): void {
    const gun = this.loadout.gun!, b = input.barrel;
    if (!b) return;
    const mz = gun.muzzles[this.muzzle++ % gun.muzzles.length];
    // Barrel's right-hand side, for twin and offset guns.
    let rx = -b.dz, rz = b.dx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;
    let ox = b.x + rx * mz[0] + b.dx * mz[2], oy = b.y + mz[1], oz = b.z + rz * mz[0] + b.dz * mz[2];
    if (gun.reach) {
      const o = this.rotate(p, mz[0], mz[1], mz[2], this.v);
      ox = p.x + o[0] + b.dx * gun.reach; oy = p.y + o[1] + b.dy * gun.reach; oz = p.z + o[2] + b.dz * gun.reach;
    }
    // Radar-laid: a barrel close to the lead fires on the lead.
    let fx = b.dx, fy = b.dy, fz = b.dz;
    const ld = input.lead;
    if (gun.lead && ld && fx * ld.dx + fy * ld.dy + fz * ld.dz > Math.cos((gun.lead * Math.PI) / 180)) {
      fx = ld.dx; fy = ld.dy; fz = ld.dz;
    }
    const sp = gun.spread;
    const gx = fx + this.gauss() * sp, gy = fy + this.gauss() * sp, gz = fz + this.gauss() * sp;
    const gl = Math.hypot(gx, gy, gz);
    this.gunAmmo--;
    this.bullets.push({
      x: ox, y: oy, z: oz,
      vx: (gx / gl) * gun.speed + p.vx, vy: (gy / gl) * gun.speed + p.vy, vz: (gz / gl) * gun.speed + p.vz,
      life: gun.blast ? 7 : 5, owner: Owner.Player, damage: gun.damage, splash: gun.splash, pen: gun.pen ?? 12,
      shell: gun.blast ? true : undefined, blast: gun.blast, rapid: gun.blast ? true : undefined,
      tracer: this.gunAmmo % gun.tracerEvery === 0, nearMissed: true,
    });
    if (this.recordShots) {
      const q = this.bullets[this.bullets.length - 1];
      this.firedRounds.push(q.x, q.y, q.z, q.vx, q.vy, q.vz, this.time, q.tracer ? 1 : 0);
    }
    this.events.push({ type: 'gunFire', x: ox, y: oy, z: oz, dx: gx / gl, dy: gy / gl, dz: gz / gl, size: Math.min(1.5, 0.45 + gun.damage / 45) });
  }

  /** The main gun: the loaded shell leaves along the barrel. */
  private fireCannon(p: PlayerState, input: CombatInput): void {
    const C = this.loadout.cannon!, b = input.barrel;
    if (!b) return;
    const sh = C.shells[this.shell];
    this.shellsLeft[this.shell]--;
    this.reloading = C.reload;
    const sp = C.spread;
    const gx = b.dx + this.gauss() * sp, gy = b.dy + this.gauss() * sp, gz = b.dz + this.gauss() * sp;
    const gl = Math.hypot(gx, gy, gz);
    this.bullets.push({
      x: b.x, y: b.y, z: b.z,
      vx: (gx / gl) * sh.speed + p.vx, vy: (gy / gl) * sh.speed + p.vy, vz: (gz / gl) * sh.speed + p.vz,
      life: 6, owner: Owner.Player, damage: sh.damage, splash: sh.splash, pen: sh.pen, shell: true,
      tracer: true, nearMissed: true,
    });
    if (this.recordShots) {
      const q = this.bullets[this.bullets.length - 1];
      this.firedRounds.push(q.x, q.y, q.z, q.vx, q.vy, q.vz, this.time, 2);
    }
    this.events.push({ type: 'cannonFire', x: b.x, y: b.y, z: b.z, dx: b.dx, dy: b.dy, dz: b.dz });
  }

  // ---- Gunship battery ----------------------------------------------------------------

  /** Step to the next gun of the battery (one with rounds left, if any has). */
  selectGun(i?: number): void {
    const B = this.loadout.battery;
    if (!B) return;
    if (i !== undefined) {
      this.gunSel = Math.max(0, Math.min(B.length - 1, i));
      return;
    }
    for (let k = 1; k <= B.length; k++) {
      const j = (this.gunSel + k) % B.length;
      if (this.batteryAmmo[j] > 0 || k === B.length) {
        this.gunSel = j;
        return;
      }
    }
  }

  /**
   * The fire-control solution for a battery gun on the aim point: the direction (world, unit)
   * that puts a round there, allowing for the aircraft's own velocity, which the round keeps,
   * and the drop over its flight. Returns the time of flight, or 0 with no aim point.
   */
  private solve(p: PlayerState, gi: number, out: number[]): number {
    const g = this.loadout.battery![gi], a = this.aim;
    if (a.dist <= 0) return 0;
    const o = this.rotate(p, g.muzzle[0], g.muzzle[1], g.muzzle[2], this.v);
    const ox = p.x + o[0], oy = p.y + o[1], oz = p.z + o[2];
    let t = Math.hypot(a.x - ox, a.y - oy, a.z - oz) / g.speed;
    let wx = 0, wy = 0, wz = 0;
    for (let k = 0; k < 5; k++) {
      wx = a.x - ox - p.vx * t;
      wy = a.y - oy - p.vy * t + 0.5 * G * t * t;
      wz = a.z - oz - p.vz * t;
      t = Math.hypot(wx, wy, wz) / g.speed;
    }
    const l = Math.hypot(wx, wy, wz) || 1;
    out[0] = ox; out[1] = oy; out[2] = oz;
    out[3] = wx / l; out[4] = wy / l; out[5] = wz / l;
    return t;
  }

  private readonly sol = [0, 0, 0, 0, 0, 0];

  /** The battery: switch guns, keep the solution on the sight line, and fire the selected gun. */
  private updateBattery(dt: number, p: PlayerState, input: CombatInput): void {
    const B = this.loadout.battery!;
    if (input.switchAmmo) this.selectGun();
    const g = B[this.gunSel], S = this.battery, sol = this.sol;
    const tof = this.solve(p, this.gunSel, sol);
    S.tof = tof;
    S.range = this.aim.dist;
    S.rounds = this.batteryAmmo[this.gunSel];
    // Bears: out of the left side, below the arc's top.
    const b = this.rotate(p, sol[3], sol[4], sol[5], this.u, true);
    S.bears = tof > 0 && -b[0] >= BATTERY_ARC.side && b[1] <= BATTERY_ARC.up;
    if (input.gun && p.alive) {
      if (this.batteryAmmo[this.gunSel] <= 0) {
        if (this.gunTimer <= 0) this.events.push({ type: 'empty', weapon: 'gun' });
        this.gunTimer = 0.6;
      }
      this.gunTimer -= dt;
      while (this.gunTimer <= 0 && this.batteryAmmo[this.gunSel] > 0 && S.bears) {
        this.fireBattery(p, g, sol);
        this.gunTimer += 1 / g.rate;
      }
      if (!S.bears) this.gunTimer = Math.max(this.gunTimer, 0);
    } else {
      this.gunTimer = Math.max(0, this.gunTimer - dt);
    }
  }

  private fireBattery(p: PlayerState, g: NonNullable<Loadout['battery']>[number], sol: number[]): void {
    const s = g.spread;
    const gx = sol[3] + this.gauss() * s, gy = sol[4] + this.gauss() * s, gz = sol[5] + this.gauss() * s;
    const gl = Math.hypot(gx, gy, gz);
    const left = --this.batteryAmmo[this.gunSel];
    const shell = g.blast > 0;
    this.bullets.push({
      x: sol[0], y: sol[1], z: sol[2],
      vx: (gx / gl) * g.speed + p.vx, vy: (gy / gl) * g.speed + p.vy, vz: (gz / gl) * g.speed + p.vz,
      life: g.speed < 600 ? 16 : 9, owner: Owner.Player, damage: g.damage, splash: g.splash, pen: g.pen,
      shell: shell || undefined, blast: shell ? g.blast : undefined,
      tracer: left % g.tracerEvery === 0, nearMissed: true,
    });
    if (this.recordShots) {
      const q = this.bullets[this.bullets.length - 1];
      this.firedRounds.push(q.x, q.y, q.z, q.vx, q.vy, q.vz, this.time, shell ? 2 : q.tracer ? 1 : 0);
    }
    this.events.push({ type: 'batteryFire', gun: this.gunSel, size: g.blast || 0.2, x: sol[0], y: sol[1], z: sol[2], dx: sol[3], dy: sol[4], dz: sol[5] });
  }

  /**
   * Step the selector to the next bomb type. By hand it goes to the next type whatever is
   * left of it; when a type runs out, to the next one that still has bombs.
   */
  private selectBomb(manual: boolean): void {
    const n = this.bombStock.length;
    if (n < 2) return;
    let i = this.bombType;
    for (let k = 1; k <= n; k++) {
      const j = (this.bombType + k) % n;
      if (manual || this.bombStock[j] > 0) {
        i = j;
        break;
      }
    }
    if (i === this.bombType) return;
    this.bombType = i;
    this.events.push({ type: 'bombSelect', name: this.bomb!.name, left: this.bombsLeft });
  }

  /** Release the next bomb of the stick: it leaves with the aircraft's velocity and falls. */
  private dropBomb(p: PlayerState): void {
    if (this.bombTimer > 0) return;
    const t = this.stickType, B = this.loadout.bombs![t];
    if (!B || this.bombStock[t] <= 0) {
      this.stickLeft = 0;
      return;
    }
    if (B.kind === 'nuke') {
      const why = this.nukeHold?.();
      if (why) {
        this.stickLeft = 0;
        this.bombTimer = 0.5;
        this.events.push({ type: 'nukeHeld', why });
        return;
      }
    }
    // Which one of this type it is picks its rack: the model empties the same racks in the same order.
    const k = B.count - this.bombStock[t];
    this.bombStock[t]--;
    this.stickLeft--;
    this.bombTimer = this.stickLeft > 0 ? (B.interval ?? 0.13) : 0.35;
    const st = B.from?.length ? B.from[k % B.from.length] : [k % 2 ? 1.4 : -1.4, -0.9, 0];
    const o = this.rotate(p, st[0], st[1], st[2], this.v);
    const x = p.x + o[0], y = p.y + o[1], z = p.z + o[2], vy = p.vy - BOMB_EJECT;
    // The nuclear bomb is not one of this aircraft's rounds: it falls, and bursts, in everybody's game (see NukeWar).
    if (B.kind === 'nuke') {
      this.events.push({ type: 'nukeRelease', x, y, z, vx: p.vx, vy, vz: p.vz }, { type: 'bombRelease', x: p.x, y: p.y, z: p.z, kind: B.kind });
      if (this.bombStock[t] <= 0 && this.bombType === t) this.selectBomb(false);
      return;
    }
    const hit = this.bombImpact(x, y, z, p.vx, vy, p.vz);
    // Guided: it takes the target nearest where it would have fallen, and steers for it.
    const aim = B.guided && hit ? this.targetPoint(hit[0], hit[1], hit[2], B.guided.reach) : null;
    this.bullets.push({
      x, y, z, vx: p.vx, vy, vz: p.vz,
      life: 90, owner: Owner.Player, damage: B.damage, splash: B.radius, pen: B.pen ?? 120, bomb: true, tracer: false, nearMissed: true,
      kind: B.kind, size: B.blast ?? 3, cluster: B.cluster, guide: aim && B.guided ? { ...aim, accel: B.guided.accel } : undefined,
      fall: hit ? { x: aim?.x ?? hit[0], y: aim?.y ?? hit[1], z: aim?.z ?? hit[2], at: this.time + hit[3] } : undefined,
    });
    if (this.recordShots) this.firedRounds.push(x, y, z, p.vx, vy, p.vz, this.time, BOMB_CODE + BOMB_KINDS.indexOf(B.kind));
    this.events.push({ type: 'bombRelease', x: p.x, y: p.y, z: p.z, kind: B.kind });
    if (this.stickLeft <= 0 && this.bombStock[t] <= 0 && this.bombType === t) this.selectBomb(false);
  }

  /** A guided bomb: steer so the fall ends on the target, as far as the fins allow. */
  private steerBomb(b: Bullet, dt: number): void {
    const g = b.guide!;
    if (g.pilot !== null) {
      const q = this.pilots.find((q) => q.id === g.pilot);
      if (q?.alive) {
        g.x = q.x;
        g.y = q.y;
        g.z = q.z;
      }
    }
    const dy = b.y - g.y;
    if (dy <= 0) return;
    const t = (b.vy + Math.sqrt(b.vy * b.vy + 2 * G * dy)) / G;
    if (t < 0.1) return;
    let ex = (g.x - b.x) / t - b.vx, ez = (g.z - b.z) / t - b.vz;
    const e = Math.hypot(ex, ez), max = g.accel * dt;
    if (e > max) {
      ex *= max / e;
      ez *= max / e;
    }
    b.vx += ex;
    b.vz += ez;
    if (b.fall) {
      b.fall.x = g.x;
      b.fall.y = g.y;
      b.fall.z = g.z;
      b.fall.at = this.time + t;
    }
  }

  /** A cluster dispenser splits: its bomblets carry on down, spread over a circle round where it was falling. */
  private openCluster(b: Bullet, ground: number): void {
    const C = b.cluster!;
    const h = Math.max(1, b.y - ground);
    const tf = (b.vy + Math.sqrt(b.vy * b.vy + 2 * G * h)) / G;
    for (let k = 0; k < C.bomblets; k++) {
      const a = this.rand() * Math.PI * 2, r = C.spread * Math.sqrt(this.rand());
      this.bullets.push({
        x: b.x, y: b.y, z: b.z,
        vx: b.vx + (Math.cos(a) * r) / tf, vy: b.vy * (0.92 + this.rand() * 0.16), vz: b.vz + (Math.sin(a) * r) / tf,
        life: 60, owner: b.owner, damage: C.damage, splash: C.radius, pen: 60, bomb: true, bomblet: true, kind: 'bomblet',
        size: 0.9, tracer: false, nearMissed: true, remote: b.remote,
      });
    }
    if (!b.remote) this.events.push({ type: 'explosion', x: b.x, y: b.y, z: b.z, size: 0.35 });
  }

  /**
   * A bomb or high-explosive shell bursts: the blast, and anyone caught in it. `mark`: where
   * this round's events began (a direct hit is scored before the burst), for a bomb's report.
   */
  private burst(b: Bullet, x: number, y: number, z: number, mark = this.events.length): void {
    // Another pilot's bomb: what it does comes from their game, with its blast.
    if (b.remote && b.bomb) return;
    const size = b.size ?? (b.bomb ? 3 : b.blast ?? Math.min(1.4, 0.35 + b.splash * 0.09));
    if (b.rapid) this.flash(x, y, z, size);
    else this.events.push({ type: 'explosion', x, y, z, size });
    if (b.remote) return;
    if (b.bomb && b.owner === Owner.Player && !b.bomblet) {
      // Nearest target before the blast takes any of it away, for a miss distance.
      const near = this.nearestTarget(x, y, z, 600);
      this.blastAll(b, x, y, z);
      let hit = false, kills = 0, troops = 0, killed: string | null = null;
      for (let i = mark; i < this.events.length; i++) {
        const e = this.events[i];
        if (e.type === 'hitConfirm') hit = true;
        else if (e.type === 'partDestroyed' && !e.remote) {
          kills++;
          killed ??= e.part.type.name;
        } else if (e.type === 'soldierDown' && e.byPlayer) troops++;
      }
      // Ahead of what the blast set off, so a compound falling has the last word.
      this.events.splice(mark, 0, { type: 'bombHit', x, y, z, hit, kills, killed, troops, miss: hit || !near ? null : Math.round(near.d) });
      return;
    }
    this.blastAll(b, x, y, z);
  }

  /**
   * The bursts of an automatic gun with explosive rounds. A hundred a second would each dig a
   * crater, throw up smoke and go out to every other player, so those close together in place and
   * time show as one, a little bigger the more there were. What each round does to what it hit
   * is untouched.
   */
  private flash(x: number, y: number, z: number, size: number): void {
    const F = this.flashes;
    let n = 0;
    for (const f of F) if (this.time - f.at < FLASH.hold) F[n++] = f;
    F.length = n;
    if (n >= FLASH.most || F.some((f) => Math.hypot(f.x - x, f.y - y, f.z - z) < FLASH.reach)) {
      this.flashDebt = Math.min(20, this.flashDebt + 1);
      return;
    }
    F.push({ x, y, z, at: this.time });
    this.events.push({ type: 'explosion', x, y, z, size: size * (1 + this.flashDebt * 0.015) });
    this.flashDebt = 0;
  }
  private readonly flashes: { x: number; y: number; z: number; at: number }[] = [];
  private flashDebt = 0;

  private blastAll(b: Bullet, x: number, y: number, z: number): void {
    this.blast(x, y, z, b.damage * (b.bomb ? 1 : 0.6), b.splash, true);
    for (const q of this.pilots) {
      if (!q.alive || q.tall) continue; // on foot: burstOnFoot
      const d = Math.hypot(q.x - x, q.y - y, q.z - z);
      if (d < b.splash) {
        const k = 1 - d / b.splash;
        this.pvpHits.push({ id: q.id, amount: b.damage * PVP.shellScale * k * k, crit: 0, missile: true, pen: (b.pen ?? 0) * 0.15 + 20 * k, fx: x, fy: y, fz: z });
        this.events.push({ type: 'hitConfirm', kill: false });
      }
    }
  }

  /**
   * Where a bomb let go at this point and velocity strikes the ground: [x, y, z, seconds], or
   * null if it would fall longer than a bomb lives. It flies the same drag-free arc as in
   * updateBullets; the ground is sampled along the exact parabola, then the crossing refined.
   */
  bombImpact(x: number, y: number, z: number, vx: number, vy: number, vz: number): [number, number, number, number] | null {
    const at = (t: number) => y + vy * t - 0.5 * G * t * t;
    const below = (t: number) => at(t) < this.surface(x + vx * t, z + vz * t);
    if (below(0)) return [x, this.surface(x, z), z, 0];
    // Steps short enough not to jump a ridge: about 40 m of travel, no more than half a second.
    const speed = Math.hypot(vx, vz);
    let lo = 0, hi = 0;
    for (let k = 0; ; k++) {
      if (hi >= 90) return null;
      const h = Math.min(0.5, Math.max(0.05, 40 / Math.max(1, speed + Math.abs(vy - G * hi))));
      lo = hi;
      hi += h;
      if (below(hi)) break;
      if (k > 2000) return null;
    }
    for (let k = 0; k < 14; k++) {
      const m = (lo + hi) / 2;
      if (below(m)) hi = m;
      else lo = m;
    }
    const t = hi, px = x + vx * t, pz = z + vz * t;
    return [px, this.surface(px, pz), pz, t];
  }

  /** Where the live target nearest a point stands (within `reach`): a compound part's centre, or another pilot. */
  private targetPoint(x: number, y: number, z: number, reach: number): { x: number; y: number; z: number; pilot: number | null } | null {
    let best: { x: number; y: number; z: number; pilot: number | null } | null = null, bd = reach;
    for (const c of this.active) {
      if (c.destroyed || Math.hypot(c.site.x - x, c.site.z - z) > c.site.half * 1.6 + reach) continue;
      for (const q of c.parts) {
        if (q.dead) continue;
        const d = this.boxDistance(q, x, y, z);
        if (d < bd) {
          bd = d;
          best = { x: q.cx, y: q.cy, z: q.cz, pilot: null };
        }
      }
    }
    for (const q of this.pilots) {
      if (!q.alive) continue;
      const d = Math.hypot(q.x - x, q.y - y, q.z - z);
      if (d < bd) {
        bd = d;
        best = { x: q.x, y: q.y, z: q.z, pilot: q.id };
      }
    }
    return best;
  }

  /** The nearest live compound part or other pilot within `reach` of a point, and its distance. */
  private nearestTarget(x: number, y: number, z: number, reach: number): { d: number; name: string } | null {
    let best: { d: number; name: string } | null = null;
    for (const c of this.active) {
      if (c.destroyed || Math.hypot(c.site.x - x, c.site.z - z) > c.site.half * 1.6 + reach) continue;
      for (const q of c.parts) {
        if (q.dead) continue;
        const d = this.boxDistance(q, x, y, z);
        if (d < reach && d < (best?.d ?? Infinity)) best = { d, name: q.type.name };
      }
    }
    for (const q of this.pilots) {
      if (!q.alive) continue;
      const d = Math.hypot(q.x - x, q.y - y, q.z - z);
      if (d < reach && d < (best?.d ?? Infinity)) best = { d, name: 'Enemy vehicle' };
    }
    const men = this.troops?.nearest(x, y, z, reach) ?? Infinity;
    if (men < (best?.d ?? Infinity) && men < reach) best = { d: men, name: 'Enemy soldiers' };
    return best;
  }

  /** Keep the bomb sight on where the next bomb would land, while there are bombs to drop. */
  private updateBombSight(dt: number, p: PlayerState, live: boolean): void {
    const S = this.bombSight, B = this.bomb;
    if (!B || this.bombsLeft <= 0 || !live || !p.alive) {
      S.on = false;
      return;
    }
    this.sightTimer -= dt;
    if (this.sightTimer > 0 && S.on) return;
    this.sightTimer = 1 / 30;
    S.nuke = B.kind === 'nuke';
    if (S.nuke) {
      // Under its parachutes it drops well short of where a plain bomb would; the doors stand open while it is selected.
      this.sightTimer = 0.1;
      const at = nukeImpact({ x: p.x, y: p.y - 0.9, z: p.z, vx: p.vx, vy: p.vy - BOMB_EJECT, vz: p.vz, age: 0, chute: 0, landed: false }, (x, z) => this.surface(x, z));
      S.on = S.run = p.agl > 30;
      S.x = at.x;
      S.y = at.y;
      S.z = at.z;
      S.t = at.t;
      S.radius = B.radius;
      S.target = null;
      return;
    }
    const hit = this.bombImpact(p.x, p.y - 0.9, p.z, p.vx, p.vy - BOMB_EJECT, p.vz);
    // Too low for a fall to mean anything (taxiing, or just off the runway).
    if (!hit || hit[3] < 1.2) {
      S.on = false;
      return;
    }
    S.on = true;
    S.x = hit[0];
    S.y = hit[1];
    S.z = hit[2];
    S.t = hit[3];
    // A cluster's footprint is the circle its bomblets cover; a guided bomb reaches out for a target.
    S.radius = B.cluster ? B.cluster.spread + B.cluster.radius : B.radius;
    S.target = this.nearestTarget(hit[0], hit[1], hit[2], B.guided ? B.guided.reach : S.radius * BOMB_LETHAL)?.name ?? null;
    S.run = !!S.target || this.active.some((c) => !c.destroyed && Math.hypot(c.site.x - hit[0], c.site.z - hit[2]) < BOMB_RUN) ||
      this.pilots.some((q) => q.alive && Math.hypot(q.x - hit[0], q.z - hit[2]) < BOMB_RUN);
  }

  /** Missiles fired from launchers that never empty: which rail is next. */
  private launches = 0;
  /** An endless launcher: this rail has just fired and the next missile is on its way up. */
  railEmpty(i: number): boolean {
    const m = this.loadout.missile;
    if (!m?.infinite || !this.launches) return false;
    const n = m.rails.length;
    return this.missileTimer > 0 && (this.launches - 1) % n === i;
  }

  /** The drone this player is flying, or null. */
  get drone(): Missile | null {
    return this.missiles.find((m) => m.drone && !m.remote && m.alive) ?? null;
  }

  /** What the drone's pilot asks of it (set by the game each frame). */
  readonly droneStick: DroneStick = { x: 0, y: 0, z: 0, yaw: 0 };

  /** Set the drone off where it is. */
  setOffDrone(): void {
    const m = this.drone;
    if (m) this.detonate(m, 0.7, true);
  }

  /** Give the drone up: its motors stop. */
  dropDrone(): void {
    const d = this.drone?.drone;
    if (d && !d.lost) d.lost = 'dropped';
  }

  /** Something brought the drone down in the air: its own charge does no harm there. */
  private downDrone(m: Missile): void {
    this.events.push({ type: 'droneLost', x: m.x, y: m.y, z: m.z, why: 'shot' });
    this.detonate(m, 0.6, false);
  }

  /** An enemy player's round or blast went off here: it takes our drone with it if it is close. */
  blastDrone(x: number, y: number, z: number, size: number): void {
    const m = this.drone;
    if (m && Math.hypot(m.x - x, m.y - y, m.z - z) < 7 + size * 2.5) this.downDrone(m);
  }

  /** The first enemy player's drone within `slack` of a round's path this step. */
  private droneOnSegment(ax: number, ay: number, az: number, bx: number, by: number, bz: number, slack: number): Missile | null {
    for (const m of this.missiles) if (m.alive && m.theirs?.foe && segPointDist(ax, ay, az, bx, by, bz, m.x, m.y, m.z) < slack) return m;
    return null;
  }

  private launchDrone(p: PlayerState, spec: MissileSpec): void {
    const tray = spec.rails[spec.rails.length - this.missilesLeft];
    this.missilesLeft--;
    this.missileTimer = spec.reload;
    const o = this.rotate(p, tray[0], tray[1] + 0.3, tray[2], this.v), f = this.rotate(p, 0, 0, -1, this.u);
    const x = p.x + o[0], y = p.y + o[1], z = p.z + o[2], yaw = Math.atan2(f[0], -f[2]);
    Object.assign(this.droneStick, { x: 0, y: 0, z: 0, yaw });
    this.missiles.push({
      enemy: false, x, y, z, dx: Math.sin(yaw), dy: 0, dz: -Math.cos(yaw), speed: 0, vx: 0, vy: 0, vz: 0, age: 0, delay: 0,
      target: { kind: 'none' }, minDist: Infinity, alive: true, source: null, id: this.nextMissileId++, spec, drone: newDrone(yaw, spec.life),
    });
    this.events.push({ type: 'droneLaunch', x, y, z });
  }

  private fireMissile(p: PlayerState): void {
    const spec = this.loadout.missile!;
    if (spec.guidance === 'drone') {
      if (!this.drone) this.launchDrone(p, spec);
      return;
    }
    const rail = spec.rails[spec.infinite ? this.launches++ % spec.rails.length : spec.rails.length - this.missilesLeft];
    if (!spec.infinite) this.missilesLeft--;
    this.missileTimer = spec.reload;
    let o = this.rotate(p, rail[0], rail[1], rail[2], this.v);
    let f = this.rotate(p, 0, 0, -1, this.u);
    const b = spec.elev === undefined ? this.barrel : null;
    if (spec.elev !== undefined) {
      const e = (spec.elev * Math.PI) / 180;
      f = this.rotate(p, 0, Math.sin(e), -Math.cos(e), this.u);
    }
    // Raised launchers throw it clear; a turret's do too, along the barrel.
    const kick = b || spec.elev !== undefined ? 40 : 0;
    if (b) {
      // On a turret: from the launcher, the way it points.
      o = [b.x - p.x + (rail[0] < 0 ? -0.5 : 0.5) * -b.dz, b.y - p.y, b.z - p.z + (rail[0] < 0 ? -0.5 : 0.5) * b.dx];
      f = [b.dx, b.dy, b.dz];
    }
    const L = this.lock;
    const target: MissileTarget = L.locked && L.pilot
      ? { kind: 'pilot', id: L.pilot.id }
      : L.locked && L.part
        ? { kind: 'point', x: L.part.cx, y: L.part.cy, z: L.part.cz, part: L.part }
        : { kind: 'point', x: this.aim.x, y: this.aim.y, z: this.aim.z, part: null };
    const fl = Math.hypot(f[0], f[1], f[2]);
    const x = p.x + o[0], y = p.y + o[1], z = p.z + o[2];
    this.missiles.push({
      enemy: false, x, y, z,
      dx: f[0] / fl, dy: f[1] / fl, dz: f[2] / fl, speed: kick,
      vx: p.vx + (f[0] / fl) * kick, vy: p.vy + (kick ? (f[1] / fl) * kick : -2.5), vz: p.vz + (f[2] / fl) * kick,
      age: 0, delay: kick ? 0.05 : 0.2, target, minDist: Infinity, alive: true, source: null, id: this.nextMissileId++,
    });
    this.events.push({ type: 'missileLaunch', enemy: false, x, y, z, at: target.kind === 'pilot' ? target.id : undefined });
    // The next missile has to settle its lock again.
    if (L.locked) {
      L.progress = 0.35;
      L.locked = false;
    }
  }

  /**
   * One press of the dispenser: a salvo of flares (and chaff, where carried) queued out of the
   * pods. The first flares go now, and every missile chasing the aircraft weighs them up; chaff
   * gives each a second chance to lose the lock.
   */
  private salvo(p: PlayerState): void {
    const L = this.loadout;
    const n = Math.min(L.salvo, this.flaresLeft);
    this.flaresLeft -= n;
    this.flareQueue += n;
    this.flareCool = 0.8;
    this.releaseFlares(p);
    const decoy = this.flares[this.flares.length - 1];
    const cloud = this.releaseChaff(p);
    for (const m of this.missiles) {
      if (!(m.enemy && m.target.kind === 'player')) continue;
      if (decoy && this.tryDecoy(m, decoy, ENEMY.sam.decoy * this.perk.flareChance, p.x, p.y, p.z, p.vx, p.vy, p.vz)) continue;
      if (cloud) this.tryDecoy(m, cloud, CHAFF.decoy, p.x, p.y, p.z, p.vx, p.vy, p.vz);
    }
  }

  /** Chaff with a salvo: bundles burst into clouds round the tail. The last one, as a decoy, or null. */
  private releaseChaff(p: PlayerState): Flare | null {
    const L = this.loadout;
    const n = Math.min(L.chaffSalvo ?? 0, this.chaffLeft);
    if (n <= 0) return null;
    this.chaffLeft -= n;
    let last: Flare | null = null;
    for (let k = 0; k < n; k++) {
      const side = k % 2 ? 1 : -1;
      const o = this.rotate(p, side * (1.5 + this.rand()), -1 + this.rand(), 6 + this.rand() * 8, this.v);
      const v = this.rotate(p, side * (4 + this.rand() * 10), -2 + this.rand() * 6, 6 + this.rand() * 14, this.u);
      const f: Flare = { x: p.x + o[0], y: p.y + o[1], z: p.z + o[2], vx: p.vx * 0.3 + v[0], vy: v[1], vz: p.vz * 0.3 + v[2], age: -k * 0.04, life: CHAFF.life + this.rand() * 3 };
      this.chaff.push(f);
      last = f;
      if (k % 4 === 0) this.events.push({ type: 'chaff', x: f.x, y: f.y, z: f.z });
    }
    return last;
  }

  private releaseFlares(p: PlayerState): void {
    const L = this.loadout;
    const burst = L.flareBurst ?? 2;
    // A big cascade goes out up and away in a fan (the "angel wings"); the usual pair goes out and down.
    const angel = burst > 2;
    for (let k = 0; k < burst && this.flareQueue > 0; k++) {
      const d = L.dispensers[this.dispenser++ % L.dispensers.length];
      const side = Math.sign(d[0]) || 1;
      const o = this.rotate(p, d[0], d[1], d[2], this.v);
      const r = this.rand();
      const v = angel
        ? this.rotate(p, side * (9 + r * 16), 3 + (1 - r) * 15 + this.rand() * 4, 2 + this.rand() * 9, this.u)
        : this.rotate(p, side * (12 + this.rand() * 8), -5 - this.rand() * 6, 5 + this.rand() * 6, this.u);
      const x = p.x + o[0], y = p.y + o[1], z = p.z + o[2];
      this.flares.push({ x, y, z, vx: p.vx + v[0], vy: p.vy + v[1], vz: p.vz + v[2], age: 0, life: (angel ? 4.6 : 3.6) + this.rand() * 1.4 });
      this.flareQueue--;
      // One pop per pair is plenty for the sound and the flash.
      if (k % 2 === 0) this.events.push({ type: 'flare', x, y, z });
    }
    this.flareTimer = L.flareTick ?? 0.14;
  }

  private updateFlares(dt: number): void {
    const f = this.flares;
    let n = 0;
    const k = Math.exp(-1.1 * dt);
    for (let i = 0; i < f.length; i++) {
      const q = f[i];
      q.age += dt;
      if (q.age >= q.life) continue;
      q.vx *= k;
      q.vz *= k;
      q.vy = q.vy * k - G * 0.5 * dt;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      q.z += q.vz * dt;
      f[n++] = q;
    }
    f.length = n;
    // Chaff hangs in the air: it slows almost at once and settles, spreading as it goes.
    const c = this.chaff, kc = Math.exp(-2.2 * dt);
    let m = 0;
    for (let i = 0; i < c.length; i++) {
      const q = c[i];
      q.age += dt;
      if (q.age >= q.life) continue;
      q.vx *= kc;
      q.vz *= kc;
      q.vy = q.vy * kc - 0.6 * dt;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      q.z += q.vz * dt;
      c[m++] = q;
    }
    c.length = m;
  }

  // ---- Enemy fire ----------------------------------------------------------------

  private updateEnemies(dt: number, p: PlayerState): void {
    this.samLocking = false;
    this.threats.length = 0;
    const speed = Math.hypot(p.vx, p.vy, p.vz);
    for (const c of this.active) {
      c.engaged = false;
      if (c.destroyed || c.dist > ENEMY.sam.range + 300) {
        c.sees = false;
        continue;
      }
      c.seeTimer -= dt;
      if (c.seeTimer <= 0) {
        c.seeTimer = 0.35 + this.rand() * 0.15;
        c.sees = p.alive && this.lineOfSight(c.site.x, c.site.y + 9, c.site.z, p.x, p.y, p.z);
      }
      c.droneTimer -= dt;
      if (c.droneTimer <= 0) {
        c.droneTimer = 0.4;
        const m = this.drone;
        c.seesDrone = !!m && Math.hypot(m.x - c.site.x, m.z - c.site.z) < DRONE_SEEN.aaa + c.site.half && this.lineOfSight(c.site.x, c.site.y + 9, c.site.z, m.x, m.y + 1.5, m.z);
      }
      for (const q of c.parts) {
        const w = q.type.weapon;
        if (!w || q.dead) continue;
        q.flash += dt;
        q.reload -= dt;
        const dx = p.x - q.mx, dy = p.y - q.my, dz = p.z - q.mz;
        const d = Math.hypot(dx, dy, dz);
        // Perks: a stealthy aircraft is locked from closer in, a small one fired on from closer in.
        if (w !== 'sam' && c.seesDrone && this.gunDrone(dt, q, ENEMY[w], w)) continue;
        if (w !== 'sam' && this.gunSquad(dt, q, ENEMY[w], w, c.sees && p.alive ? d : Infinity)) continue;
        const seen = p.foot ? ON_FOOT.spot + (ON_FOOT.spotKneeling - ON_FOOT.spot) * (p.kneel ?? 0) : Infinity;
        const range = w === 'sam' ? ENEMY.sam.range * this.perk.seekerRange : Math.min(seen, ENEMY[w].range * this.perk.spotRange);
        if (!c.sees || !p.alive || d > range) {
          q.lock = Math.max(0, q.lock - dt);
          q.burst = 0;
          continue;
        }
        // Swing the mount round toward the aircraft.
        const slew = w === 'sam' ? 0.8 : ENEMY[w].slew;
        let dYaw = Math.atan2(dx, dz) - q.aimYaw;
        dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
        q.aimYaw += Math.max(-slew * dt, Math.min(slew * dt, dYaw));
        q.aimPitch += Math.max(-slew * dt, Math.min(slew * dt, Math.atan2(dy, Math.hypot(dx, dz)) - q.aimPitch));
        const onTarget = Math.abs(dYaw) < 0.25;
        if (w === 'sam') {
          const S = ENEMY.sam;
          if (p.agl < Math.max(S.minAgl, this.perk.samFloor) || d < S.minRange) {
            q.lock = Math.max(0, q.lock - dt);
            continue;
          }
          q.lock += dt;
          this.samLocking = true;
          c.engaged = true;
          const busy = this.missiles.some((m) => m.source === q);
          if (q.lock >= S.lockTime * this.perk.seekerTime && q.reload <= 0 && !busy && onTarget) this.launchSam(q, p);
          continue;
        }
        const g: EnemyGun = ENEMY[w];
        c.engaged = true;
        q.cool -= dt;
        if (q.burst <= 0) {
          if (q.cool <= 0 && onTarget) {
            q.burst = g.burstMin + Math.floor(this.rand() * (g.burstMax - g.burstMin + 1));
            q.shot = 0;
            // Each burst is off by a little, more against a fast target.
            const b = g.bias + g.biasPerSpeed * speed;
            q.biasX = this.gauss() * b;
            q.biasY = this.gauss() * b;
            q.biasZ = this.gauss() * b;
          }
          continue;
        }
        q.shot -= dt;
        while (q.shot <= 0 && q.burst > 0) {
          this.fireEnemyGun(q, g, w === 'aaa' ? Owner.Aaa : Owner.Mg, p, d);
          q.burst--;
          q.shot += 1 / g.rate;
        }
        if (q.burst <= 0) q.cool = g.pauseMin + this.rand() * (g.pauseMax - g.pauseMin);
      }
      if (c.engaged) this.threats.push(Math.atan2(c.site.x - p.x, c.site.z - p.z));
    }
  }

  /** A gun turns on the player's drone while it can see it. True while it is busy with one. */
  private gunDrone(dt: number, q: PartState, g: EnemyGun, w: 'mg' | 'aaa'): boolean {
    const m = this.drone, range = DRONE_SEEN[w];
    if (!m) return false;
    const dx = m.x - q.mx, dy = m.y - q.my, dz = m.z - q.mz, d = Math.hypot(dx, dy, dz);
    if (d > range) return false;
    let dYaw = Math.atan2(dx, dz) - q.aimYaw;
    dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
    q.aimYaw += Math.max(-g.slew * dt, Math.min(g.slew * dt, dYaw));
    q.aimPitch += Math.max(-g.slew * dt, Math.min(g.slew * dt, Math.atan2(dy, Math.hypot(dx, dz)) - q.aimPitch));
    q.cool -= dt;
    if (q.burst <= 0) {
      if (q.cool > 0 || Math.abs(dYaw) > 0.25) return true;
      q.burst = g.burstMin + Math.floor(this.rand() * (g.burstMax - g.burstMin + 1));
      q.shot = 0;
      q.biasX = this.gauss() * g.bias;
      q.biasY = this.gauss() * g.bias;
      q.biasZ = this.gauss() * g.bias;
    }
    q.shot -= dt;
    while (q.shot <= 0 && q.burst > 0) {
      this.fireEnemyGun(q, g, w === 'aaa' ? Owner.Aaa : Owner.Mg, { x: m.x, y: m.y, z: m.z, vx: m.dx * m.speed, vy: m.dy * m.speed, vz: m.dz * m.speed }, d, true);
      q.burst--;
      q.shot += 1 / g.rate;
      if (this.rand() < droneRisk(w, d, range, m.speed, m.y - this.surface(m.x, m.z))) {
        this.downDrone(m);
        break;
      }
    }
    if (q.burst <= 0) q.cool = g.pauseMin + this.rand() * (g.pauseMax - g.pauseMin);
    return true;
  }

  /** A gun turns on a friendly squad that is nearer to it than the player is (at `playerD`). True while it is busy with one. */
  private gunSquad(dt: number, q: PartState, g: EnemyGun, w: 'mg' | 'aaa', playerD: number): boolean {
    if (!this.troops) return false;
    if ((q.look -= dt) <= 0) {
      q.look = GUNS.look;
      const s = this.troops.prey(q, Math.min(GUNS.range, playerD));
      if ((s?.id ?? null) !== q.squad) q.burst = 0;
      q.squad = s?.id ?? null;
    }
    const at = q.squad === null ? null : this.troops.at(q.squad);
    if (!at) {
      q.squad = null;
      return false;
    }
    const dx = at.x - q.mx, dy = at.y - q.my, dz = at.z - q.mz, d = Math.hypot(dx, dy, dz);
    let dYaw = Math.atan2(dx, dz) - q.aimYaw;
    dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
    q.aimYaw += Math.max(-g.slew * dt, Math.min(g.slew * dt, dYaw));
    q.aimPitch += Math.max(-g.slew * dt, Math.min(g.slew * dt, Math.atan2(dy, Math.hypot(dx, dz)) - q.aimPitch));
    q.cool -= dt;
    if (q.burst <= 0) {
      if (q.cool > 0 || Math.abs(dYaw) > 0.25) return true;
      q.burst = g.burstMin + Math.floor(this.rand() * (g.burstMax - g.burstMin + 1));
      q.shot = 0;
      q.biasX = q.biasY = q.biasZ = 0;
    }
    q.shot -= dt;
    while (q.shot <= 0 && q.burst > 0) {
      this.fireEnemyGun(q, g, w === 'aaa' ? Owner.Aaa : Owner.Mg, { ...at, vx: 0, vy: 0, vz: 0 }, d, true);
      this.troops.rake(q.squad!, GUNS[w] * Math.max(0, Math.min(1, (GUNS.range - d) / (GUNS.range - GUNS.near))), q.mx, q.mz);
      q.burst--;
      q.shot += 1 / g.rate;
    }
    if (q.burst <= 0) q.cool = g.pauseMin + this.rand() * (g.pauseMax - g.pauseMin);
    return true;
  }

  private fireEnemyGun(q: PartState, g: EnemyGun, owner: Owner, p: Pick<PlayerState, 'x' | 'y' | 'z' | 'vx' | 'vy' | 'vz'>, d: number, show = false): void {
    // Lead the target by the time of flight, and hold off for the drop.
    const tof = d / g.speed;
    const tx = p.x + p.vx * tof, ty = p.y + p.vy * tof + 0.5 * G * tof * tof, tz = p.z + p.vz * tof;
    let dx = tx - q.mx, dy = ty - q.my, dz = tz - q.mz;
    const l = Math.hypot(dx, dy, dz) || 1;
    dx = dx / l + q.biasX + this.gauss() * g.spread;
    dy = dy / l + q.biasY + this.gauss() * g.spread;
    dz = dz / l + q.biasZ + this.gauss() * g.spread;
    const n = Math.hypot(dx, dy, dz);
    this.bullets.push({
      x: q.mx, y: q.my, z: q.mz,
      vx: (dx / n) * g.speed, vy: (dy / n) * g.speed, vz: (dz / n) * g.speed,
      life: Math.min(4, (g.range * 1.25) / g.speed), owner, damage: g.damage, splash: show ? 0 : g.proximity, tracer: true, nearMissed: show, show: show || undefined,
    });
    q.flash = 0;
    this.events.push({ type: 'enemyFire', x: q.mx, y: q.my, z: q.mz, kind: owner, dist: d });
  }

  private launchSam(q: PartState, p: PlayerState): void {
    const S = ENEMY.sam;
    q.reload = S.reload;
    q.lock = S.lockTime * this.perk.seekerTime * 0.5;
    q.flash = 0;
    // Off the rail steeply, then the seeker takes over.
    const h = Math.hypot(p.x - q.mx, p.z - q.mz) || 1;
    const el = 0.9;
    const m: Missile = {
      enemy: true, x: q.mx, y: q.my + 0.5, z: q.mz,
      dx: ((p.x - q.mx) / h) * Math.cos(el), dy: Math.sin(el), dz: ((p.z - q.mz) / h) * Math.cos(el), speed: 35,
      vx: 0, vy: 0, vz: 0, age: 0, delay: 0, target: { kind: 'player' }, minDist: Infinity, alive: true, source: q,
    };
    // Flares already burning may take it straight away.
    const fresh = this.flares.filter((f) => f.age < 1.6 && !f.remote);
    if (fresh.length && this.rand() < FLARES.launchInto) {
      m.prey = m.target;
      m.target = { kind: 'flare', flare: fresh[fresh.length - 1] };
    }
    this.missiles.push(m);
    this.events.push({ type: 'missileLaunch', enemy: true, x: q.mx, y: q.my, z: q.mz });
  }

  // ---- Things in flight ---------------------------------------------------------------

  private updateBullets(dt: number, p: PlayerState): void {
    const list = this.bullets;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const ax = b.x, ay = b.y, az = b.z;
      const mark = this.events.length;
      if (b.guide) this.steerBomb(b, dt);
      if (b.drag) {
        const k = 1 / (1 + b.drag * Math.hypot(b.vx, b.vy, b.vz) * dt);
        b.vx *= k; b.vy *= k; b.vz *= k;
      }
      b.vy -= G * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;
      b.life -= dt;
      b.flown = (b.flown ?? 0) + Math.hypot(b.x - ax, b.y - ay, b.z - az);
      let gone = false;
      if (b.cluster && b.vy < 0) {
        const s = this.surface(b.x, b.z);
        if (b.y - s < b.cluster.openAgl) {
          this.openCluster(b, s);
          continue;
        }
      }
      // A wall on this step stops the round there: anything beyond it is out of reach.
      const wall = !!this.solids && this.solids.test(ax, ay, az, b.x, b.y, b.z, this.solidHit);
      if (wall) {
        b.x = this.solidHit.x;
        b.y = this.solidHit.y;
        b.z = this.solidHit.z;
      }
      if (b.remote && b.bomb) {
        // Another pilot's bomb is for the eye: it falls to the ground (their game sends its blast).
      } else if (b.remote) {
        // Stopped by an aircraft or a compound, with sparks; the pilot who fired it scores the hit.
        const meD = p.alive ? segPointDist(ax, ay, az, b.x, b.y, b.z, p.x, p.y, p.z) : Infinity;
        const pilot = meD < p.radius ? null : this.pilotOnSegment(ax, ay, az, b.x, b.y, b.z, 0);
        const hit = meD < p.radius || pilot ? null : this.segmentPart(ax, ay, az, b.x, b.y, b.z);
        if (meD < p.radius || pilot) {
          this.events.push({ type: 'impact', shell: b.shell, x: b.x, y: b.y, z: b.z, water: false, hit: true, player: true });
          gone = true;
        } else if (hit) {
          const t = hit.t;
          this.events.push({ type: 'impact', shell: b.shell, x: ax + (b.x - ax) * t, y: ay + (b.y - ay) * t, z: az + (b.z - az) * t, water: false, hit: true, player: true });
          gone = true;
        } else if (meD < 22 && !b.nearMissed) {
          b.nearMissed = true;
          this.events.push({ type: 'nearMiss' });
        }
      } else if (b.owner === Owner.Player) {
        // Anti-aircraft rounds (35 mm) carry a proximity fuse: they burst beside an aircraft.
        const direct = this.pilotOnSegment(ax, ay, az, b.x, b.y, b.z, 0);
        // A proximity burst does not reach through a building (seen from where the round was,
        // on the open side of any wall this step ran into): the first aircraft in reach that
        // it can see.
        const near = !direct && b.splash >= 3 && !b.shell && !b.bomb ? this.airOnSegment(ax, ay, az, b.x, b.y, b.z, b.splash, true) : null;
        const pilot = direct ?? near;
        const hit = pilot ? null : this.segmentPart(ax, ay, az, b.x, b.y, b.z);
        const man = pilot ? null : this.soldierHit(b, ax, ay, az);
        // Another player's drone is small: a hit, or a proximity burst beside it, and it is gone. Its own game hears the blast and ends it.
        const uav = pilot || hit || man || b.bomb ? null : this.droneOnSegment(ax, ay, az, b.x, b.y, b.z, 0.9 + (b.shell ? 0 : b.splash));
        if (uav && this.time - uav.theirs!.struckAt > 1) {
          uav.theirs!.struckAt = this.time;
          this.events.push({ type: 'explosion', x: uav.x, y: uav.y, z: uav.z, size: 0.5 }, { type: 'hitConfirm', kill: true });
          gone = true;
        }
        if (man && man.t < (hit?.t ?? Infinity)) {
          const hx = ax + (b.x - ax) * man.t, hy = ay + (b.y - ay) * man.t, hz = az + (b.z - az) * man.t;
          // Anything bigger than what is held in the hands is the end of them.
          this.troops!.hit(man, ax, az, b.flesh === undefined ? 1 : this.flesh(b, man.zone));
          this.events.push({ type: 'impact', x: hx, y: hy, z: hz, water: false, hit: true, player: true, cal: b.damage, soft: true });
          if (b.bomb || (b.shell && b.splash > 0)) this.burst(b, hx, hy, hz, mark);
          else if (b.splash > 0) this.blast(hx, hy, hz, b.damage * 0.35, b.splash, true);
          gone = true;
        } else if (pilot) {
          this.pvpHits.push({ id: pilot.id, amount: pilot.tall ? this.flesh(b, struckAt(pilot.x, pilot.y - 0.9, pilot.z, pilot.tall, ax, ay, az, b.x, b.y, b.z)) : b.damage * (b.shell ? PVP.shellScale : PVP.gunScale), crit: PVP.gunCrit, missile: false, pen: penOn(b, pilot.vehicle), fx: ax, fy: ay, fz: az });
          this.events.push({ type: 'hitConfirm', kill: false });
          this.events.push({ type: 'impact', shell: b.shell, x: b.x, y: b.y, z: b.z, water: false, hit: true, player: true, cal: b.damage });
          if (b.bomb || (b.shell && b.splash > 0)) this.burst(b, b.x, b.y, b.z, mark);
          gone = true;
        } else if (hit) {
          const t = hit.t;
          const hx = ax + (b.x - ax) * t, hy = ay + (b.y - ay) * t, hz = az + (b.z - az) * t;
          this.damagePart(hit.c, hit.q, b.damage, true);
          if (b.bomb || (b.shell && b.splash > 0)) this.burst(b, hx, hy, hz, mark);
          else if (b.splash > 0) this.blast(hx, hy, hz, b.damage * 0.35, b.splash, true);
          this.events.push({ type: 'impact', shell: b.shell, x: hx, y: hy, z: hz, water: false, hit: true, player: true, cal: b.damage });
          gone = true;
        }
      } else if (b.show && b.team === this.side) {
        // A friendly squad's round at a compound stops on what it hits. Their rockets do the harm; rifles wear a target down (SquadFight).
        const hit = this.segmentPart(ax, ay, az, b.x, b.y, b.z);
        if (hit) {
          b.x = ax + (b.x - ax) * hit.t;
          b.y = ay + (b.y - ay) * hit.t;
          b.z = az + (b.z - az) * hit.t;
          if (b.owner === Owner.Rocket) this.damagePart(hit.c, hit.q, b.damage, false);
          this.events.push({ type: 'impact', x: b.x, y: b.y, z: b.z, water: false, hit: true, player: false, cal: 3 });
          gone = true;
        }
      } else if (p.alive && !b.show) {
        const d = segPointDist(ax, ay, az, b.x, b.y, b.z, p.x, p.y, p.z);
        if (d < p.radius && (b.pen ?? 12) < ((b.owner === Owner.Rocket ? p.armorFrom?.(ax, az) : undefined) ?? p.armor ?? 0)) {
          // Bounces off the armour.
          this.events.push({ type: 'impact', shell: b.shell, x: b.x, y: b.y, z: b.z, water: false, hit: true, player: false });
          gone = true;
        } else if (d < p.radius) {
          this.hitPlayer(b.damage * p.fragility, HIT_BY[b.owner], 0.02, ax, az, b.owner === Owner.Rocket);
          this.events.push({ type: 'impact', shell: b.shell, x: b.x, y: b.y, z: b.z, water: false, hit: true, player: false });
          gone = true;
        } else if (b.splash > 0 && d < b.splash && !this.burstBlocked(ax, ay, az, b.x, b.y, b.z, p.x, p.y, p.z)) {
          // Flak bursts beside the aircraft.
          this.hitPlayer(b.damage * 0.6 * (1 - d / b.splash) * p.fragility * this.perk.blastTaken, 'Shot down by anti-aircraft fire', 0.02, ax, az, false);
          this.events.push({ type: 'flak', x: b.x, y: b.y, z: b.z });
          gone = true;
        } else if (d < 22 && !b.nearMissed) {
          b.nearMissed = true;
          this.events.push({ type: 'nearMiss' });
        }
      }
      if (!gone && wall && this.solids) {
        const h = this.solidHit;
        const cal = b.owner === Owner.Player ? b.damage || 8 : b.owner === Owner.Rifle ? 3 : 8;
        if (Math.hypot(h.x - p.x, h.z - p.z) < 3000 && !(b.remote && b.bomb)) this.events.push({ type: 'impact', shell: b.shell, x: h.x, y: h.y, z: h.z, water: false, hit: false, player: b.owner === Owner.Player, cal, wall: [h.nx, h.ny, h.nz] });
        // Another pilot's rounds replayed here are for show: the pilot who fired them damages the building.
        if (!b.remote && !b.show) this.solids.hit(h, b.bomb || b.shell ? Math.max(cal, b.damage * 0.5) : cal);
        if (b.bomb || (b.shell && b.splash > 0)) this.burst(b, h.x + h.nx * 0.3, h.y + h.ny * 0.3, h.z + h.nz * 0.3, mark);
        else if (b.owner === Owner.Player && !b.remote && b.splash > 0) this.blast(h.x, h.y, h.z, b.damage * 0.35, b.splash, true);
        gone = true;
      }
      if (!gone && b.y < 1800) {
        const s = this.surface(b.x, b.z);
        if (b.y < s) {
          if (b.bomb || (b.shell && b.splash > 0)) this.burst(b, b.x, s + 0.3, b.z, mark);
          else if (Math.hypot(b.x - p.x, b.z - p.z) < 3000) this.events.push({ type: 'impact', shell: b.shell, x: b.x, y: s, z: b.z, water: s <= 0.01, hit: false, player: b.owner === Owner.Player, cal: b.shell ? Math.max(40, b.damage * 0.08) : b.owner === Owner.Rifle ? 3 : b.damage || 8 });
          if (b.owner === Owner.Player && !b.remote && b.splash > 0 && !b.bomb && !b.shell) this.blast(b.x, s, b.z, b.damage * 0.35, b.splash, true);
          gone = true;
        }
      }
      if (!gone && b.life <= 0) {
        // Flak shells burst at the end of their fuse.
        if (b.owner === Owner.Aaa) this.events.push({ type: 'flak', x: b.x, y: b.y, z: b.z });
        gone = true;
      }
      if (!gone) list[n++] = b;
      // A launcher's warhead goes off on whatever stopped it.
      else if (b.owner === Owner.Rocket) this.events.push({ type: 'explosion', x: b.x, y: Math.max(b.y, this.surface(b.x, b.z) + 0.2), z: b.z, size: FIRE.launcher.blast });
    }
    list.length = n;
  }

  /** The hostile soldier this step of a round (from a to where it is now) strikes, unless a compound wall is in front of them. */
  private soldierHit(b: Bullet, ax: number, ay: number, az: number): Struck | null {
    const s = this.troops?.struck(ax, ay, az, b.x, b.y, b.z, this.side);
    if (!s) return null;
    const x = ax + (b.x - ax) * s.t, y = ay + (b.y - ay) * s.t, z = az + (b.z - az) * s.t;
    // Rounds go through these walls (as they always have, to reach what is inside), so look back along the last
    // stretch, but no further than the muzzle: a wall behind the shooter shelters nobody.
    const v = Math.hypot(b.vx, b.vy, b.vz) || 1, L = Math.min(80, (b.flown ?? 80) - Math.hypot(b.x - x, b.y - y, b.z - z));
    return this.walled(x - (b.vx / v) * L, y - (b.vy / v) * L, z - (b.vz / v) * L, x, y, z, false) ? null : s;
  }

  /** The first live aircraft the segment passes within `pad` of. */
  private airOnSegment(ax: number, ay: number, az: number, bx: number, by: number, bz: number, pad: number, inSight: boolean): PilotTarget | null {
    for (const q of this.pilots) {
      if (!q.alive || !q.air || segPointDist(ax, ay, az, bx, by, bz, q.x, q.y, q.z) >= q.radius + pad) continue;
      // Behind a building from where the round passes closest: on to the next.
      if (inSight && this.burstBlocked(ax, ay, az, bx, by, bz, q.x, q.y, q.z)) continue;
      return q;
    }
    return null;
  }

  /** The first live pilot whose sphere (grown by `pad`) the segment passes through. */
  private pilotOnSegment(ax: number, ay: number, az: number, bx: number, by: number, bz: number, pad: number): PilotTarget | null {
    for (const q of this.pilots) {
      if (q.alive && (q.tall ? onBody(q, ax, ay, az, bx, by, bz, pad) : segPointDist(ax, ay, az, bx, by, bz, q.x, q.y, q.z) < q.radius + pad)) return q;
    }
    return null;
  }

  /** What one of this aircraft's missiles does to another pilot (the target's game scales it for armour and warhead). */
  private missileHit(m: Missile): number {
    return PVP.missileDamage * ((m.spec ?? this.loadout.missile)?.pvpScale ?? 1);
  }

  private hitPilot(q: PilotTarget, amount: number, crit: number, missile: boolean, m?: Missile): void {
    // A drone that dives onto a vehicle meets its roof.
    const pen = m ? penOn({ pen: (m.spec ?? this.loadout.missile)?.pen ?? 100, plunge: m.drone ? DRONE_PLUNGE : undefined, vx: m.dx, vy: m.dy, vz: m.dz }, q.vehicle) : undefined;
    this.pvpHits.push({ id: q.id, amount, crit, missile, pen, fx: m ? m.x - m.dx * 20 : undefined, fy: m ? m.y - m.dy * 20 : undefined, fz: m ? m.z - m.dz * 20 : undefined });
    this.events.push({ type: 'hitConfirm', kill: false });
  }

  /**
   * A flare another pilot dropped: it burns here too, and may pull away a
   * missile this aircraft fired at them.
   */
  remoteFlare(from: number, x: number, y: number, z: number): void {
    const f: Flare = { x, y, z, vx: 0, vy: -3, vz: 0, age: 0, life: 4, remote: true };
    this.flares.push(f);
    for (const m of this.missiles) {
      if (m.enemy || m.target.kind !== 'pilot' || m.target.id !== from) continue;
      if (m.decoyAt !== undefined && this.time - m.decoyAt < 0.7) continue;
      m.decoyAt = this.time;
      const q = this.pilots.find((o) => o.id === from && o.alive);
      if (q) this.tryDecoy(m, f, PVP.decoy * perkEffects(q.vehicle).flareChance, q.x, q.y, q.z, q.vx, q.vy, q.vz);
      else if (this.rand() < PVP.decoy) {
        m.prey = m.target;
        m.target = { kind: 'flare', flare: f };
      }
    }
  }

  /**
   * Weigh one flare salvo against a missile chasing an aircraft at (x, y, z) moving at v.
   * It only shifts the odds: less when the missile is nearly there or coming up the exhaust.
   */
  tryDecoy(m: Missile, f: Flare, base: number, x: number, y: number, z: number, vx: number, vy: number, vz: number): boolean {
    const rx = x - m.x, ry = y - m.y, rz = z - m.z;
    const range = Math.hypot(rx, ry, rz) || 1;
    const close = Math.min(1, range / FLARES.closeRange);
    let chance = base * (FLARES.closeScale + (1 - FLARES.closeScale) * close);
    const sp = Math.hypot(vx, vy, vz);
    if (sp > 5) {
      // +1: the missile looks along the target's motion (from behind); −1: head-on.
      const a = (rx * vx + ry * vy + rz * vz) / (range * sp);
      chance *= a > 0 ? 1 + (FLARES.rearScale - 1) * a : 1 + (FLARES.headScale - 1) * -a;
    }
    if (this.rand() >= chance) return false;
    m.prey = m.target;
    m.recheckAt = this.time;
    m.target = { kind: 'flare', flare: f };
    return true;
  }

  /** A seeker on a flare looks for the aircraft it lost: back on it when the flare dies, or by chance while in view. */
  private seekPrey(m: Missile, p: PlayerState): void {
    const prey = m.prey;
    if (!prey || m.target.kind !== 'flare') return;
    let x: number, y: number, z: number;
    if (prey.kind === 'player') {
      if (!p.alive) return;
      x = p.x; y = p.y; z = p.z;
    } else if (prey.kind === 'pilot') {
      const q = this.pilots.find((o) => o.id === prey.id && o.alive);
      if (!q) return;
      x = q.x; y = q.y; z = q.z;
    } else return;
    const ox = x - m.x, oy = y - m.y, oz = z - m.z;
    const ol = Math.hypot(ox, oy, oz) || 1;
    const inView = (ox * m.dx + oy * m.dy + oz * m.dz) / ol > Math.cos((SEEKER.gimbal * Math.PI) / 180);
    if (!inView) return;
    const f = m.target.flare;
    const burnt = f.age >= f.life;
    if (!burnt && this.time - (m.recheckAt ?? 0) < FLARES.recheck) return;
    m.recheckAt = this.time;
    if (burnt || this.rand() < FLARES.reacquire) {
      m.target = prey;
      m.seen = undefined;
    }
  }

  private hitPlayer(amount: number, reason: string, crit: number, fromX: number, fromZ: number, missile: boolean): void {
    this.host.hit(amount, reason, crit * this.perk.critTaken);
    this.events.push({ type: 'playerHit', amount, fromX, fromZ, missile });
  }

  private updateMissiles(dt: number, p: PlayerState): void {
    const list = this.missiles;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m.remote) this.stepRemoteMissile(m, dt);
      else this.stepMissile(m, dt, p);
      if (m.alive) list[n++] = m;
    }
    list.length = n;
  }

  /** Another pilot's missile: carry on along its last reported heading, easing onto each new report. */
  private stepRemoteMissile(m: Missile, dt: number): void {
    const r = m.remote!;
    if (this.time - r.seenAt > 0.8) {
      // Reports stopped (their game paused, or the message was lost): it is gone.
      m.alive = false;
      return;
    }
    m.age += dt;
    const k = 1 - Math.exp(-dt * 10);
    m.x += m.dx * m.speed * dt + r.cx * k;
    m.y += m.dy * m.speed * dt + r.cy * k;
    m.z += m.dz * m.speed * dt + r.cz * k;
    r.cx -= r.cx * k;
    r.cy -= r.cy * k;
    r.cz -= r.cz * k;
  }

  /**
   * A report of another pilot's missile: where it is, which way it points,
   * how fast it goes. Returns true when this is the first word of it.
   */
  trackRemoteMissile(from: number, id: number, x: number, y: number, z: number, dx: number, dy: number, dz: number, speed: number, age: number, atMe: boolean, drone?: { foe: boolean }): boolean {
    const dl = Math.hypot(dx, dy, dz) || 1;
    let m = this.missiles.find((q) => q.remote?.from === from && q.remote.id === id);
    const fresh = !m;
    if (!m) {
      m = {
        enemy: false, x, y, z, dx: 0, dy: 0, dz: -1, speed: 0, vx: 0, vy: 0, vz: 0, age, delay: 0.2,
        target: { kind: 'none' }, minDist: Infinity, alive: true, source: null,
        remote: { from, id, atMe, seenAt: this.time, cx: 0, cy: 0, cz: 0 },
      };
      this.missiles.push(m);
    }
    const r = m.remote!;
    m.dx = dx / dl;
    m.dy = dy / dl;
    m.dz = dz / dl;
    m.speed = Math.max(0, Math.min(2000, speed));
    m.age = Math.max(m.age, age);
    r.atMe = atMe;
    if (drone) {
      m.theirs ??= { foe: drone.foe, struckAt: -9 };
      m.theirs.foe = drone.foe;
    }
    r.seenAt = this.time;
    const ex = x - m.x, ey = y - m.y, ez = z - m.z;
    if (fresh || Math.hypot(ex, ey, ez) > 80) {
      m.x = x; m.y = y; m.z = z;
      r.cx = r.cy = r.cz = 0;
    } else {
      r.cx = ex; r.cy = ey; r.cz = ez;
    }
    return fresh;
  }

  /** Another pilot's report of their missiles in flight: any of theirs not in it has ended. */
  endRemoteMissiles(from: number, live: Set<number>): void {
    for (const m of this.missiles) if (m.remote?.from === from && !live.has(m.remote.id)) m.alive = false;
  }

  /** Another pilot's missile went off here: its track ends now rather than on the next report. */
  remoteBlast(from: number, x: number, y: number, z: number): void {
    let best: Missile | null = null, bd = 60;
    for (const m of this.missiles) {
      if (m.remote?.from !== from) continue;
      const d = Math.hypot(m.x - x, m.y - y, m.z - z);
      if (d < bd) {
        bd = d;
        best = m;
      }
    }
    if (best) best.alive = false;
  }

  /** Every missile from one pilot is gone (they left). */
  dropRemote(from: number): void {
    for (const m of this.missiles) if (m.remote?.from === from) m.alive = false;
    this.missiles.splice(0, this.missiles.length, ...this.missiles.filter((m) => m.alive));
    this.queuedRounds = this.queuedRounds.filter((q) => q.from !== from);
  }

  /**
   * A round another pilot fired. It appears `delay` seconds from now (when
   * their aircraft, drawn a little in the past, is seen firing it), already
   * `advance` seconds into its flight.
   */
  addRemoteRound(from: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, tracer: boolean, delay: number, advance: number, shell = false, foot = false): void {
    if (this.queuedRounds.length > 400) return;
    this.queuedRounds.push({
      at: this.time + Math.max(0, delay),
      advance: Math.max(0, Math.min(2, advance)),
      from,
      foot,
      b: { x, y, z, vx, vy, vz, life: shell ? 6 : 4, owner: Owner.Player, damage: 0, splash: 0, tracer, nearMissed: false, remote: true, shell, rocket: shell && foot ? true : undefined },
    });
  }

  /** Another pilot's bomb, drawn falling from where their aircraft is seen. Cluster cases split on the way down. */
  addRemoteBomb(from: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, kind: BombKind, delay: number, advance: number): void {
    if (this.queuedRounds.length > 400) return;
    const cluster = kind === 'cbu' ? LOADOUTS.b52.bombs?.find((q) => q.kind === 'cbu')?.cluster : undefined;
    this.queuedRounds.push({
      at: this.time + Math.max(0, delay),
      advance: Math.max(0, Math.min(2, advance)),
      from,
      b: { x, y, z, vx, vy, vz, life: 90, owner: Owner.Player, damage: 0, splash: 0, tracer: false, nearMissed: true, remote: true, bomb: true, kind, cluster },
    });
  }

  private releaseRounds(): void {
    const q = this.queuedRounds;
    if (!q.length) return;
    let n = 0;
    for (const r of q) {
      if (r.at > this.time) {
        q[n++] = r;
        continue;
      }
      const b = r.b, a = r.advance;
      const me = this.lastP;
      if (b.bomb) {
        // A bomb leaves the rack silently.
      } else if (r.foot && !b.shell) {
        this.events.push({ type: 'enemyFire', x: b.x, y: b.y, z: b.z, kind: Owner.Rifle, dist: me ? Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z) : 1000, remote: true });
      } else if (b.shell) {
        const sl = Math.hypot(b.vx, b.vy, b.vz) || 1;
        const at = { x: b.x, y: b.y, z: b.z, dx: b.vx / sl, dy: b.vy / sl, dz: b.vz / sl };
        this.events.push(r.foot ? { type: 'rocketFire', ...at } : { type: 'cannonFire', ...at, remote: true });
      } else this.events.push({ type: 'enemyFire', x: b.x, y: b.y, z: b.z, kind: Owner.Mg, dist: me ? Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z) : 1000, remote: true });
      if (a > 0) {
        b.x += b.vx * a;
        b.y += b.vy * a - 0.5 * G * a * a;
        b.z += b.vz * a;
        b.vy -= G * a;
        b.life -= a;
      }
      this.bullets.push(b);
    }
    q.length = n;
  }

  private readonly droneWorld: DroneWorld = {
    truck: { x: 0, y: 0, z: 0, alive: false }, solids: null,
    sight: (ax, ay, az, bx, by, bz) => this.lineOfSight(ax, ay, az, bx, by, bz),
    surface: (x, z) => this.surface(x, z),
  };

  private stepMissile(m: Missile, dt: number, p: PlayerState): void {
    const spec = m.enemy ? ENEMY.sam : (m.spec ?? this.loadout.missile ?? LOADOUTS.attack.missile!);
    const ax = m.x, ay = m.y, az = m.z;
    m.age += dt;
    if (m.prey) this.seekPrey(m, p);
    // Wire-guided: the target is wherever the sight is now.
    if (!m.enemy && !m.remote && this.loadout.missile?.guidance === 'saclos' && m.target.kind === 'point' && p.alive) {
      m.target.x = this.aim.x;
      m.target.y = this.aim.y;
      m.target.z = this.aim.z;
    }
    if (m.drone) {
      const was = m.drone.lost;
      this.droneWorld.truck = p;
      this.droneWorld.solids = this.solids;
      flyDrone(m, m.drone, m.spec!, this.droneStick, this.droneWorld, dt, this.solidHit);
      if (m.drone.lost && !was) this.events.push({ type: 'droneLost', x: m.x, y: m.y, z: m.z, why: m.drone.lost });
    } else if (m.age < m.delay) {
      // Dropping clear of the rail.
      m.vy -= G * dt;
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.z += m.vz * dt;
      m.speed = Math.max(0, m.vx * m.dx + m.vy * m.dy + m.vz * m.dz);
    } else {
      const burning = m.age < m.delay + spec.burn;
      m.speed = burning ? Math.min(m.vmax ?? spec.speed, m.speed + spec.accel * dt) : Math.max(60, m.speed - 18 * dt);
      // Where to go: a lead point on the target.
      let tx = 0, ty = 0, tz = 0, tvx = 0, tvy = 0, tvz = 0, tax = 0, tay = 0, taz = 0, has = true;
      const t = m.target;
      let aircraft = false;
      if (t.kind === 'player' && p.alive) {
        tx = p.x; ty = p.y; tz = p.z; tvx = p.vx; tvy = p.vy; tvz = p.vz;
        aircraft = true;
      } else if (t.kind === 'flare' && t.flare.age < t.flare.life) {
        const f = t.flare;
        tx = f.x; ty = f.y; tz = f.z; tvx = f.vx; tvy = f.vy; tvz = f.vz;
      } else if (t.kind === 'point') {
        tx = t.x; ty = t.y; tz = t.z;
        // Artillery climbs first: aim above the target by a share of the ground still to cover,
        // so the round arcs up, over everything in between, and comes down steeply.
        if (m.loft) ty += Math.hypot(tx - m.x, tz - m.z) * m.loft;
      } else if (t.kind === 'pilot') {
        const q = this.pilots.find((o) => o.id === t.id && o.alive);
        if (q) {
          tx = q.x; ty = q.y; tz = q.z; tvx = q.vx; tvy = q.vy; tvz = q.vz;
          aircraft = true;
        } else has = false;
      } else has = false;
      if (has && aircraft) {
        // Outside the seeker's field of view: the target is lost and the missile flies on blind.
        const ox = tx - m.x, oy = ty - m.y, oz = tz - m.z;
        const ol = Math.hypot(ox, oy, oz) || 1;
        if ((ox * m.dx + oy * m.dy + oz * m.dz) / ol < Math.cos((SEEKER.gimbal * Math.PI) / 180) && m.age > m.delay + 0.6) {
          m.target = { kind: 'none' };
          has = false;
        } else {
          // The seeker's picture runs late. It follows position, velocity and turn rate, so a
          // steady turn is tracked, but a sudden change (a break, a flip the other way) takes
          // SEEKER.lag to register and can leave it pointing where the target used to be going.
          const s = m.seen ?? (m.seen = [tx, ty, tz, tvx, tvy, tvz, 0, 0, 0, tvx, tvy, tvz]);
          const k = 1 - Math.exp(-dt / SEEKER.lag);
          const tv = [tvx, tvy, tvz], tp = [tx, ty, tz];
          for (let i = 0; i < 3; i++) {
            const meas = (tv[i] - s[9 + i]) / dt;
            s[9 + i] = tv[i];
            s[6 + i] += (Math.max(-60, Math.min(60, meas)) - s[6 + i]) * k;
            s[i] += s[3 + i] * dt + 0.5 * s[6 + i] * dt * dt;
            s[3 + i] += s[6 + i] * dt;
            s[i] += (tp[i] - s[i]) * k;
            s[3 + i] += (tv[i] - s[3 + i]) * k;
          }
          tx = s[0]; ty = s[1]; tz = s[2]; tvx = s[3]; tvy = s[4]; tvz = s[5];
          tax = s[6]; tay = s[7]; taz = s[8];
        }
      }
      if (has) {
        const rx = tx - m.x, ry = ty - m.y, rz = tz - m.z;
        const range = Math.hypot(rx, ry, rz);
        const tgo = range / Math.max(80, m.speed);
        const h2 = 0.5 * tgo * tgo;
        const lx = rx + tvx * tgo + tax * h2, ly = ry + tvy * tgo + tay * h2, lz = rz + tvz * tgo + taz * h2;
        const ll = Math.hypot(lx, ly, lz) || 1;
        // Turn toward it, as fast as the fins allow.
        const wx = lx / ll, wy = ly / ll, wz = lz / ll;
        const ang = Math.acos(Math.max(-1, Math.min(1, m.dx * wx + m.dy * wy + m.dz * wz)));
        const maxTurn = ((spec.turn * (aircraft ? SEEKER.turnScale : 1)) / Math.max(60, m.speed)) * dt * (m.age < m.delay + 0.35 ? 0.4 : 1);
        if (ang > 1e-5) {
          const k = Math.min(1, maxTurn / ang);
          const ndx = m.dx + (wx - m.dx) * k, ndy = m.dy + (wy - m.dy) * k, ndz = m.dz + (wz - m.dz) * k;
          const nl = Math.hypot(ndx, ndy, ndz) || 1;
          m.dx = ndx / nl;
          m.dy = ndy / nl;
          m.dz = ndz / nl;
        }
      }
      m.x += m.dx * m.speed * dt;
      m.y += m.dy * m.speed * dt;
      m.z += m.dz * m.speed * dt;
    }

    // A wall on this step ends the flight there; the fuzes only see what lies before it.
    const wall = !!this.solids && m.age > m.delay && !(m.drone && !m.drone.lost && m.speed < DRONE_BUMP) && this.solids.test(ax, ay, az, m.x, m.y, m.z, this.solidHit);
    if (wall) {
      // Burst just outside the wall it struck.
      const h = this.solidHit;
      m.x = h.x + h.nx * 0.4;
      m.y = h.y + h.ny * 0.4;
      m.z = h.z + h.nz * 0.4;
    }
    // Something with a building between it and the burst is shielded from it, whether the
    // missile struck that building this step or bursts short of it. A target off to the side
    // (past a corner) is not: the building itself decides.
    const shielded = (x: number, y: number, z: number) => this.occluded(m.x, m.y, m.z, x, y, z);
    // Fuzes.
    if (m.enemy) {
      if (m.target.kind === 'player' && p.alive) {
        const S = ENEMY.sam;
        const d = segPointDist(ax, ay, az, m.x, m.y, m.z, p.x, p.y, p.z);
        // Burst when close, or as soon as it starts to pull away after a near pass.
        if (d < S.fuse || (m.minDist < S.fuse * 2.5 && d > m.minDist + 2)) {
          const k = Math.max(0, 1 - Math.max(0, Math.min(d, m.minDist) - p.radius) / (S.fuse * 2));
          if (k > 0 && !shielded(p.x, p.y, p.z)) this.hitPlayer(S.damage * p.fragility * this.perk.blastTaken * (0.45 + 0.55 * k), 'Shot down by a surface-to-air missile', 0.15 * k, m.x - m.dx * 50, m.z - m.dz * 50, true);
          this.detonate(m, 0.9, false);
          return;
        }
        m.minDist = Math.min(m.minDist, d);
      } else if (m.target.kind === 'flare') {
        const f = m.target.flare;
        if (Math.hypot(f.x - m.x, f.y - m.y, f.z - m.z) < 7) {
          this.detonate(m, 0.8, false);
          return;
        }
      }
    } else {
      // Another pilot: the one it chases on a proximity fuse, anyone else on contact.
      const t0 = m.target;
      const tp = t0.kind === 'pilot' ? this.pilots.find((o) => o.id === t0.id && o.alive) : undefined;
      if (tp) {
        const d = segPointDist(ax, ay, az, m.x, m.y, m.z, tp.x, tp.y, tp.z);
        if (d < PVP.fuse || (m.minDist < PVP.fuse * 2.5 && d > m.minDist + 2)) {
          const k = Math.max(0, 1 - Math.max(0, Math.min(d, m.minDist) - tp.radius) / (PVP.fuse * 2));
          if (k > 0 && !shielded(tp.x, tp.y, tp.z)) this.hitPilot(tp, this.missileHit(m) * (0.45 + 0.55 * k), PVP.missileCrit * k, true, m);
          this.detonate(m, 1.2, true);
          return;
        }
        m.minDist = Math.min(m.minDist, d);
      }
      const other = this.pilotOnSegment(ax, ay, az, m.x, m.y, m.z, 1);
      if (other) {
        this.hitPilot(other, this.missileHit(m), PVP.missileCrit, true, m);
        this.detonate(m, 1.2, true, other);
        return;
      }
      if (t0.kind === 'flare' && Math.hypot(t0.flare.x - m.x, t0.flare.y - m.y, t0.flare.z - m.z) < 7) {
        this.detonate(m, 0.8, true);
        return;
      }
      const hit = this.segmentPart(ax, ay, az, m.x, m.y, m.z);
      if (hit) {
        m.x = ax + (m.x - ax) * hit.t;
        m.y = ay + (m.y - ay) * hit.t;
        m.z = az + (m.z - az) * hit.t;
        this.detonate(m, 1.2, true);
        return;
      }
      const t = m.target;
      if (t.kind === 'point' && segPointDist(ax, ay, az, m.x, m.y, m.z, t.x, t.y, t.z) < 2.5) {
        this.detonate(m, 1.2, true);
        return;
      }
    }
    if (wall) {
      this.detonate(m, m.enemy ? 0.9 : 1.2, !m.enemy);
      return;
    }
    const s = this.surface(m.x, m.z);
    if (m.y < s) {
      m.y = s + 0.5;
      this.detonate(m, m.enemy ? 0.9 : 1.2, !m.enemy);
      return;
    }
    if (m.age > spec.life && !m.drone) this.detonate(m, 0.7, !m.enemy);
  }

  private detonate(m: Missile, size: number, byPlayer: boolean, struck?: PilotTarget): void {
    m.alive = false;
    const heavy = !!m.arty && (m.spec?.damage ?? 0) > 4000;
    // A drone carries a few kilograms: a sharp crack, not a missile's fireball.
    this.events.push({ type: 'explosion', x: m.x, y: m.y, z: m.z, size: m.arty ? (heavy ? 4 : 2.2) : m.drone ? Math.min(size, 0.7) : size });
    if (m.arty) {
      this.events.push({ type: 'artyImpact', x: m.x, y: m.y, z: m.z, heavy });
      this.artySplashes.push({ x: m.x, z: m.z, t: this.time, heavy });
      if (this.artySplashes.length > 24) this.artySplashes.shift();
    }
    if (byPlayer) {
      const spec = m.spec ?? this.loadout.missile ?? LOADOUTS.attack.missile!;
      this.blast(m.x, m.y, m.z, spec.damage, spec.radius, true);
      if (m.arty || m.drone) {
        // Everyone inside the burst is caught by it (from above: the roof takes it). A drone's charge only goes through armour it meets.
        const through = m.drone ? 40 : (spec.pen ?? 100);
        for (const q of this.pilots) {
          if (!q.alive || q === struck) continue;
          const d = Math.hypot(q.x - m.x, q.y - m.y, q.z - m.z);
          if (d >= spec.radius || this.occluded(m.x, m.y + 2, m.z, q.x, q.y, q.z)) continue;
          const k = 1 - d / spec.radius;
          this.pvpHits.push({ id: q.id, amount: PVP.missileDamage * (spec.pvpScale ?? 1) * k, crit: PVP.missileCrit * k, missile: true, pen: through * (0.4 + 0.6 * k), fx: q.x + (q.x - m.x) * 0.01, fy: q.y + 5, fz: q.z + (q.z - m.z) * 0.01 });
          this.events.push({ type: 'hitConfirm', kill: false });
        }
      }
    }
  }

  private updatePending(dt: number): void {
    const due: PendingBlast[] = [];
    const keep: PendingBlast[] = [];
    for (const b of this.pending) {
      b.t -= dt;
      (b.t > 0 ? keep : due).push(b);
    }
    this.pending = keep;
    // A blast may set off more; those join the queue for a later frame.
    for (const b of due) {
      this.events.push({ type: 'explosion', x: b.x, y: b.y, z: b.z, size: b.size });
      this.blast(b.x, b.y, b.z, b.damage, b.radius, true);
    }
  }

  /** Roughly normal noise, cheap. */
  private gauss(): number {
    return (this.rand() + this.rand() + this.rand() - 1.5) * 1.15;
  }
}

/** A segment passes through more than a hand's breadth of a box standing at (cx, cy, cz), turned by `yaw`. */
function cutsBox(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, yaw: number, hx: number, hy: number, hz: number): boolean {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const adx = ax - cx, adz = az - cz, ex = bx - ax, ez = bz - az;
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 3; k++) {
    const a = k === 0 ? adx * c - adz * s : k === 1 ? ay - cy : adx * s + adz * c;
    const d = k === 0 ? ex * c - ez * s : k === 1 ? by - ay : ex * s + ez * c;
    const h = k === 0 ? hx : k === 1 ? hy : hz;
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(a) > h) return false;
      continue;
    }
    const u = (-h - a) / d, v = (h - a) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
    if (t0 >= t1) return false;
  }
  return (t1 - t0) * Math.hypot(ex, by - ay, ez) > 0.15;
}

/** The segment passes through someone standing at q (three spheres: legs, chest, head). */
function onBody(q: PilotTarget, ax: number, ay: number, az: number, bx: number, by: number, bz: number, pad: number): boolean {
  const feet = q.y - 0.9, tall = q.tall!;
  return segPointDist(ax, ay, az, bx, by, bz, q.x, feet + tall * 0.68, q.z) < 0.34 + pad ||
    segPointDist(ax, ay, az, bx, by, bz, q.x, feet + tall * 0.3, q.z) < 0.34 + pad ||
    segPointDist(ax, ay, az, bx, by, bz, q.x, feet + tall - 0.14, q.z) < 0.17 + pad;
}

/** Where a round takes someone who stands `tall` at (x, z) with their feet at `feet`. */
export type Zone = 'head' | 'body' | 'legs';
export function struckAt(x: number, feet: number, z: number, tall: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number): Zone {
  if (segPointDist(ax, ay, az, bx, by, bz, x, feet + tall - 0.14, z) < 0.18) return 'head';
  const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return ay + (by - ay) * t - feet < tall * 0.42 ? 'legs' : 'body';
}

function segPointDist(ax: number, ay: number, az: number, bx: number, by: number, bz: number, px: number, py: number, pz: number): number {
  const sx = bx - ax, sy = by - ay, sz = bz - az;
  const ll = sx * sx + sy * sy + sz * sz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * sx + (py - ay) * sy + (pz - az) * sz) / ll));
  return Math.hypot(px - (ax + sx * t), py - (ay + sy * t), pz - (az + sz * t));
}
