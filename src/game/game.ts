import * as THREE from 'three';
import { spinDiscs } from '../render/heliModel';
import { AIRCRAFT } from '../data/aircraft';
import { airStartSpeed, canTransform, isFoot, isGround, isGunship, isHeavyAircraft, isHeli, isJet, kindOf, specFor, VEHICLES, type VehicleKind, type VehicleSpec } from '../data/vehicles';
import { ON_FOOT } from '../data/arms';
import { NAV, TRANSPORT } from '../data/squads';
import { bombCount, MATCH_RULES } from '../data/weapons';
import { Aid, type Helper } from './aid';
import { cellKey, packIds, Trees } from './trees';
import { NukeWar, shockAt, type NukeBlast, type NukeEvent } from './nuke';
import { NUKE } from '../data/nuke';
import { NukeView } from '../render/nukeView';
import type { VehicleFeed } from '../render/cockpit';
import { buildVehicleModel, type VehicleModel } from '../render/vehicleModels';
import { poseOsprey } from '../render/ospreyModel';
import { GroundVehicle } from '../sim/ground';
import { Jet } from '../sim/jet';
import type { Action } from '../data/controls';
import type { QualityName } from '../data/graphics';
import { AIRCRAFT_VISUAL } from '../data/aircraftVisual';
import { CameraRig } from '../render/cameras';
import { CombatView } from '../render/combatView';
import { AirfieldView } from '../render/airfieldView';
import { SupplyView } from '../render/supplyView';
import { Clouds } from '../render/clouds';
import { Effects } from '../render/effects';
import { Engine } from '../render/engine';
import { Hangar } from '../render/hangar';
import { GroundCover } from '../render/groundCover';
import { PropSystem } from '../render/propSystem';
import { Sky } from '../render/sky';
import { TerrainSystem } from '../render/terrainSystem';
import { Water } from '../render/water';
import { warmWreckShader, Wreck, type WreckHit } from '../render/wreck';
import type { Bindings } from '../sim/controls';
import { KTS, Quat, RAD, Vec3 } from '../sim/math';
import { FIXED_DT, Simulation } from '../sim/simulation';
import { seedToString } from '../world/rng';
import { helipadsNear, type Helipad } from '../world/structures';
import { suppliesNear } from '../world/supply';
import { WorkerPool } from '../world/workerPool';
import { World, type MapKind } from '../world/world';
import { toLocal } from '../world/bases';
import { Match, type Team } from './match';
import { Combat, type CombatEvent, type CombatInput, type PlayerState } from './combat';
import { KeyboardInput } from './input';
import { FieldRepair, Resupply, type SupplyEvent } from './resupply';
import { Workshop } from './workshop';
import { DronePilot } from './dronePilot';
import { Spotting } from './spotting';
import { SquadMatch } from './squadMatch';
import { SquadShare } from './squadShare';
import { Transport, type TransportEvent } from './transport';
import { WeatherSystem } from './weather';
import { WorldEnvironment } from './worldEnv';
import { CraterField } from '../world/craters';
import { BuildingDamage, buildingId, type BuildingEvent } from './buildings';
import { BuildingView } from '../render/buildingView';
import { InteriorView } from '../render/interiorView';
import { Interiors } from './interiors';
import { armourFace } from './armour';
import { SquadNav } from './squadNav';
import { SquadSim, type Rope } from './squads';
import { SquadFight } from './squadFight';
import { Garrisons } from './garrisons';
import { Assault } from './assault';
import { Holds } from './holds';
import { OnFoot, type Parked } from './onFoot';
import { Rescues } from './rescue';
import { RopeView } from '../render/ropeView';
import { SquadView } from '../render/squadView';

export interface GameOptions {
  canvas: HTMLCanvasElement;
  hud: HTMLElement;
  seed: number;
  quality: QualityName;
  aircraft?: string;
  bindings?: Bindings;
  weather?: string;
  /** Start hour, or −1 for the default. */
  hour?: number;
  /** The endless open world, or the bounded multiplayer battlefield. */
  map?: MapKind;
  /** The open world, with others allowed in: whether the players can hurt each other. */
  open?: { pvp: boolean };
}

/** What sort of place a start is: it decides how each kind of vehicle starts there. */
export type StartKind = 'pad' | 'roof' | 'runway' | 'garage' | 'road' | 'air' | 'post';

export interface SpawnPoint {
  x: number;
  z: number;
  heading: number;
  /** On foot in a match: this zone of the team's (see Match.zoneList), as long as it is held. */
  zone?: number;
  /** Surface height to stand on (a helipad or roof). Defaults to the ground. */
  y?: number;
  name?: string;
  kind?: StartKind;
  /** Start in the air this high above the point. */
  air?: number;
  /** Start by this player (their id), wherever they are by then. */
  by?: number;
}

/** A start offered on the Deploy page. */
export interface StartPoint extends SpawnPoint {
  name: string;
  kind: StartKind;
  /** What to show beside the name: the kind of place and how far it is. */
  meta: string;
  /** The default choice for its kind. */
  preferred?: boolean;
}

/** How far to look for runways and motor pools to offer as starts. */
const START_RANGE = { heli: 30000, jet: 40000, ground: 25000 } as const;
/** A match: helicopters start hovering this high over their pad, fighter jets this high (m) and fast (m/s), out behind the base. */
const MATCH_AIR_START = { heli: 60, jet: 600, jetSpeed: 220 } as const;
/** A match: heavy aircraft start this high (m above the ground) and at this fraction of their top speed. */
const MATCH_HEAVY_START = { altitude: 1300, speedFraction: 0.75 } as const;

export interface SpawnLoad {
  fuelFraction?: number;
  payload?: number;
}

export type GameMode = 'menu' | 'fly';

const NAV_COLORS = [0xff2a1a, 0x1aff4a, 0xffffff];
const UP = new THREE.Vector3(0, 1, 0);

/** Where the reticle sits on screen (normalised device y), per camera: above the aircraft in the chase view. */
export const AIM_NDC_Y = { chase: 0.3, cockpit: 0, orbit: 0 } as const;
/** Seconds a vehicle may spend outside the battlefield before it is lost. */
export const OUT_OF_BOUNDS = 10;
/** The same for one that ran from a nuclear bomb, once the shock is past: time to turn round and start back, for as long as it does it is let alone. */
const BACK_IN = 40;

/** Ground vehicles aim through the middle of the screen (the camera looks where the gun should). */
export const AIM_NDC_GROUND = 0.04;

/** Another player who is out in the world. */
export interface Fellow {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  heading: number;
}

/** A little way behind someone, facing as they do. */
const behind = (p: Fellow) => ({ x: p.x - Math.sin(p.heading) * 140, z: p.z + Math.cos(p.heading) * 140, heading: p.heading });

/** Top-level orchestration: owns the world, the simulation and the renderer, and runs the frame loop. */
export class Game {
  readonly engine: Engine;
  readonly world: World;
  readonly env: WorldEnvironment;
  readonly pool: WorkerPool;
  readonly terrain: TerrainSystem;
  readonly water: Water;
  readonly props: PropSystem;
  readonly cover: GroundCover;
  readonly sky: Sky;
  readonly rig: CameraRig;
  /** The menu's backdrop: the chosen aircraft parked indoors, away from the helipads. */
  readonly hangar: Hangar;
  readonly clouds: Clouds;
  readonly effects: Effects;
  readonly weather: WeatherSystem;
  readonly input = new KeyboardInput();
  readonly combat: Combat;
  readonly combatView: CombatView;
  /** Craters and dents blasted into the ground. */
  readonly craters = new CraterField();
  /** Damage to buildings, and its holes, rubble and dust. */
  readonly buildings: BuildingDamage;
  /** Trees in the way, and those felled (never to grow back). */
  readonly trees: Trees;
  readonly buildingView: BuildingView;
  /** Buildings with a way in, open round anyone on foot. */
  readonly interiors: Interiors;
  /** Other players on foot (set by Multiplayer): the buildings round them are open here too. */
  readonly footfall: { x: number; z: number }[] = [];
  /** Infantry: squads on foot, and what they look like. */
  readonly squads: SquadSim;
  readonly squadView: SquadView;
  /** Their part in the shooting, and the enemy's squads at the compounds (singleplayer). */
  readonly squadFight: SquadFight;
  readonly garrisons: Garrisons;
  /** Friendly squads near a compound attack it (singleplayer). */
  readonly assault: Assault;
  /** Compounds friendly squads have taken, and squads that need fetching (singleplayer). */
  readonly holds: Holds;
  readonly rescues: Rescues;
  /** Enemy squads in view, marked on the screen and the map. */
  readonly spotting: Spotting;
  readonly ropeView: RopeView;
  /** Buildings cut through or brought down this frame, for the audio. */
  buildingEvents: BuildingEvent[] = [];
  /** The nuclear bomb in the air, and the bursts there have been. */
  readonly nukes: NukeWar;
  /** The B-52 carries one (its password has been given, and it is loaded). */
  nukeLoaded = false;
  nukeEvents: NukeEvent[] = [];
  readonly nukeView: NukeView;
  /** Seconds since this player last started afresh: a burst from before then is not theirs to meet. */
  private life = 0;
  /** Combat events from this frame, for the HUD and audio. */
  combatEvents: CombatEvent[] = [];
  /** Supply points and the ground crew; events from this frame. */
  readonly supply: Resupply;
  /** The field-repair perks: a crew patching up its own vehicle. */
  readonly fieldRepair = new FieldRepair();
  readonly supplyView: SupplyView;
  readonly airfieldView: AirfieldView;
  supplyEvents: SupplyEvent[] = [];
  /** Ropes with players on them, in a match (set by Multiplayer). */
  readonly playerRopes: Rope[] = [];
  /** Squads riding along, and what happened to them this frame. */
  readonly transport: Transport;
  transportEvents: TransportEvent[] = [];
  /** Mouse trigger (left button held), and one-shot missile and flare requests. */
  gunHeld = false;
  /** Right mouse button held: ripple the missiles. */
  missileHeld = false;
  private missileQueued = false;
  private flaresQueued = false;
  private bombQueued = false;
  private switchQueued = false;
  private readonly barrel = { x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: -1 };
  private readonly bPos = new Vec3();
  private readonly bDir = new Vec3();
  private readonly aimDir = new Vec3();
  private readonly player: PlayerState = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 3, agl: 0, alive: true, fragility: 1, armorFrom: (x, z) => this.armorFrom(x, z) };
  private readonly combatInput: CombatInput = { gun: false, missile: false, flares: false, ray: { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: -1 } };
  private readonly aimV = new THREE.Vector3();
  sim!: Simulation;
  model!: VehicleModel;
  /** The vehicle being driven or flown (helicopter, jet or ground vehicle). */
  aircraft: VehicleSpec;
  bindings: Bindings | undefined;

  mode: GameMode = 'fly';
  /** True once the world around the aircraft has finished streaming in. */
  ready = false;
  paused = false;
  frames = 0;
  /** Smoothed frame time, ms. */
  frameMs = 16.7;
  /** Smoothed main-thread time spent in one frame (sim, world streaming, effects, render submit), ms. */
  cpuMs = 0;
  /** Worst main-thread frame time since last read, ms. */
  cpuPeak = 0;
  /** Seconds flown since the last spawn. */
  flightTime = 0;
  /** Where the aircraft last stood on a helipad (or spawned), for respawning. */
  lastPad: SpawnPoint;
  lastLoad: SpawnLoad = {};
  landingLightOn = false;

  /** White-phosphor night-vision goggles. */
  get nightVision(): boolean {
    return this.engine.nightVision.enabled;
  }

  /** Multiplayer: this player's team, the match, and buildings this game brought down (to tell the others). */
  team: Team = 0;
  match: Match | null = null;
  /** The match's squads, in the modes that have them. */
  squadMatch: SquadMatch | null = null;
  readonly collapsedHere: string[] = [];
  /** Seconds spent outside the battlefield; at OUT_OF_BOUNDS the vehicle is lost. */
  outside = 0;

  /** Tests and screenshots: hold the camera here, looking at (tx, ty, tz). */
  debugCam: { x: number; y: number; z: number; tx: number; ty: number; tz: number } | null = null;

  /** Hooks for the UI and audio layers. */
  onFrame: ((dt: number) => void) | null = null;
  onAction: ((action: Action) => void) | null = null;
  onSpawn: (() => void) | null = null;
  /** A vehicle that changes shape: one was asked for (`refused`: why not, or null when it has begun), and it is now this kind. */
  onShapeAsk: ((form: VehicleKind, refused: string | null) => void) | null = null;
  onReshape: (() => void) | null = null;
  /** Called each frame after the origin moves and before combat effects are drawn (multiplayer). */
  onNet: ((dt: number) => void) | null = null;
  /** The other players, for a medic or an engineer among them (set by Multiplayer). */
  mates: (() => Iterable<Helper>) | null = null;
  /** A singleplayer world others may join: whether the players in it can hurt each other. Null in a match, and alone. */
  readonly open: { pvp: boolean } | null;
  /** Its squads, shared with whoever is here. */
  readonly share: SquadShare | null;
  /** Medics and engineers at work on and near this player. */
  readonly aid = new Aid();
  readonly workshop = new Workshop();
  /** Flying the drone truck's drones. */
  readonly drones = new DronePilot(this);
  /** Where everyone else in the match is, so a start can keep clear of them (set by Multiplayer). */
  others: (() => Fellow[]) | null = null;
  /** Events from other pilots' worlds, shown with this frame's combat effects. */
  readonly injected: CombatEvent[] = [];

  /** Body changes of the Osprey already followed. */
  private swaps = 0;
  private readonly stillMotion = matchMedia('(prefers-reduced-motion: reduce)');
  get reducedMotion(): boolean {
    return this.stillMotion.matches;
  }
  /** The player as a soldier, and vehicles left standing. */
  readonly foot: OnFoot;
  private last = 0;
  private raf = 0;
  private hud: HTMLElement;
  readonly renderPos = new Vec3();
  readonly renderQ = new Quat();
  private readonly focus = new THREE.Vector3();
  private padTimer = 0;
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly dust = new THREE.Color(0.55, 0.48, 0.36);
  private dustTimer = 0;
  private readonly foam = { smoke: 0, fire: 0, foam: 0 };
  private readonly camPrev = { x: 0, y: 0, z: 0 };
  private readonly camVel = { x: 0, y: 0, z: 0 };
  private discX = 0;
  private discZ = 0;
  /** The broken-up airframe, once this aircraft is destroyed. */
  wreck: Wreck | null = null;
  /** Knocks our own wreckage took this frame; whoever hears them empties the list. */
  get wreckHits(): WreckHit[] {
    return this.wreck?.hits ?? [];
  }
  private wreckImpacts = 0;
  /** It has hit the ground hard enough to blow up there: once is enough. */
  private wreckBlast = false;
  private castsShadow = true;
  private envScene = new THREE.Scene();
  private pmrem!: THREE.PMREMGenerator;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private envTimer = 0;
  /** The light the environment map was drawn in (hours and overcast, in steps worth a redraw). */
  private envKey = 0;
  private shadowR = 0;
  private readonly shadowTmp = { fwd: new THREE.Vector3(), right: new THREE.Vector3(), up: new THREE.Vector3(), c: new THREE.Vector3() };
  private cloudDrift = new THREE.Vector2();

  constructor(opts: GameOptions) {
    this.hud = opts.hud;
    this.bindings = opts.bindings;
    this.engine = new Engine(opts.canvas, opts.quality);
    this.world = new World(opts.seed, opts.map ?? 'open');
    this.env = new WorldEnvironment(this.world, this.craters);
    this.pool = new WorkerPool(opts.seed, Math.max(1, Math.min(this.engine.quality.workers, (navigator.hardwareConcurrency || 4) - 1)), opts.map ?? 'open');
    this.sky = new Sky(this.engine);
    this.clouds = new Clouds(this.engine, this.sky);
    this.terrain = new TerrainSystem(this.engine, this.pool, this.craters, this.clouds.enabled ? this.clouds.uniforms : undefined, this.sky.uniforms.uSunDir);
    this.water = new Water(this.engine, this.sky);
    this.water.heightAt = (x, z) => this.env.ground(x, z);
    this.trees = new Trees(this.env.colliders);
    this.nukes = new NukeWar({
      ground: (x, z) => Math.max(0, this.world.height(x, z)),
      safe: (x, z) => this.nearStart(x, z),
      colliders: this.env.colliders,
      sweep: (b, from, to) => this.nukeSweep(b, from, to),
      dug: () => { this.craters.version++; },
    });
    this.craters.deep = (x, z) => this.nukes.dig(x, z);
    this.open = opts.open ?? null;
    // (With others about, the trees are the same for everyone: none are down from before.)
    this.feltKey = opts.map === 'arena' || this.open ? null : `heli-sim.felled2.${opts.seed}`; // 2: tree grid step changed, so old keys name other trees
    this.loadFelled();
    this.props = new PropSystem(this.engine, this.pool, {
      onStructures: (key, cell) => {
        this.buildings.restore(key, cell.colliders, cell.x0, cell.z0);
        this.nukes.forget(key);
        this.env.colliders.add(key, cell.x0, cell.z0, cell.colliders);
        this.interiors.addCell(key, cell);
      },
      onRemove: (key) => {
        this.interiors.removeCell(key);
        this.env.colliders.remove(key);
      },
      onForest: (cell) => {
        this.nukes.forget(cellKey(cell.cx, cell.cz));
        this.trees.addCell(cell);
      },
      onForestRemove: (cx, cz) => this.trees.removeCell(cx, cz),
      isFelled: (key) => this.trees.felled.has(key),
    }, this.terrain.shade);
    this.cover = new GroundCover(this.engine, this.pool, this.props.eye);
    this.hangar = new Hangar(this.engine);
    this.rig = new CameraRig(this.engine, (x, z) => this.env.ground(x, z));
    this.effects = new Effects(this.engine);
    warmWreckShader(this.engine.scene);
    this.combat = new Combat(this.world, { hit: (amount, reason, crit) => this.sim.body.takeHit(amount, reason, crit) });
    this.combat.craters = this.craters;
    this.buildings = new BuildingDamage(this.env.colliders);
    this.combat.solids = {
      test: (ax, ay, az, bx, by, bz, out) => this.env.colliders.segment(ax, ay, az, bx, by, bz, out),
      hit: (h, damage) => {
        if (this.nukes.left(h.cx, h.cz) < 1) return; // rubble already
        this.buildings.shot(h, damage);
        this.trees.shot(h, damage);
      },
    };
    this.combat.nukeHold = () => this.match?.state.ended ? 'The round is over' : this.nukes.hold();
    this.combatView = new CombatView(this.engine, this.effects, this.combat, (x, z) => this.combat.surface(x, z, 30));
    this.nukeView = new NukeView(this.engine, this.effects, this.sky, this.clouds, this.nukes, (x, z) => Math.max(0, this.env.ground(x, z)));
    this.buildingView = new BuildingView(this.engine, this.effects, this.combatView, this.props);
    this.interiors = new Interiors(this.env.colliders, (x, z) => this.world.height(x, z), (cell, lx, lz) => {
      const c = this.env.colliders.loadedCell(cell);
      return !!this.buildings.buildings.get(buildingId(cell, lx, lz))?.down || (!!c && this.nukes.left(c.x0 + lx, c.z0 + lz) < 0.97);
    }, new InteriorView(this.engine, this.props));
    const nav = new SquadNav((tx, tz, done) => {
      // After the world close by (its cells count 0.35 to 1.2 a metre), before the far distance.
      this.pool.submit({ type: 'nav', tx, tz }, () => 600, (res) => res.type === 'nav' && done(res.tile));
    });
    this.squads = new SquadSim(nav, (x, z) => this.env.ground(x, z));
    this.squadView = new SquadView(this.engine, this.squads);
    this.squadFight = new SquadFight(this.squads, this.combat);
    this.combat.troops = this.squadFight;
    this.garrisons = new Garrisons(this.squads, this.combat);
    this.assault = new Assault(this.squads, this.combat);
    this.transport = new Transport(this.squads);
    this.supply = new Resupply(this.world);
    this.holds = new Holds(this.squads, this.combat);
    this.rescues = new Rescues(this.squads, this.world, (x, z, range) => this.supply.near(x, z, range));
    this.share = this.open ? new SquadShare(this.squads, this.squadFight, this.transport) : null;
    this.spotting = new Spotting(this.squads, this.combat);
    this.foot = new OnFoot(this);
    this.ropeView = new RopeView(this.engine, () => [this.transport.ropes, this.playerRopes, ...(this.squadMatch ?? this.share)?.ropes() ?? []]);
    this.supplyView = new SupplyView(this.engine, this.supply, (x, z) => Math.max(0, this.world.height(x, z)));
    this.airfieldView = new AirfieldView(this.engine, this.world);
    this.weather = new WeatherSystem(opts.seed, opts.weather ?? 'auto', opts.hour ?? -1);
    this.setupLighting();
    this.aircraft = opts.aircraft && Object.hasOwn(VEHICLES, opts.aircraft) ? VEHICLES[opts.aircraft] : AIRCRAFT.medium;
    this.lastPad = this.findSpawn();
    this.combat.home = { x: this.lastPad.x, z: this.lastPad.z };
    this.deploy(this.aircraft, this.lastPad);
    window.addEventListener('resize', () => this.engine.resize());
  }

  /** Helipads within `range` of a point, nearest first. */
  helipads(x: number, z: number, range = 30000): Helipad[] {
    // A rooftop pad goes with its building: once that is rubble, it is no place to start.
    return helipadsNear(this.world, x, z, range).filter((p) => p.kind !== 'roof' || !this.fallenUnder(p.x, p.z));
  }

  /**
   * A fallen building stood here: the spot is inside its footprint (a metre's grace), and
   * when a height is given, up where its roof was rather than on the ground beside it.
   */
  private fallenUnder(x: number, z: number, y?: number): boolean {
    for (const b of this.buildings.fallen()) {
      const dx = x - b.x, dz = z - b.z;
      const lx = dx * b.cos + dz * b.sin, lz = -dx * b.sin + dz * b.cos;
      if (Math.abs(lx) > b.hx + 1 || Math.abs(lz) > b.hz + 1) continue;
      if (y !== undefined && y < b.base + 3) continue;
      return true;
    }
    return false;
  }

  /** Default start for a kind of vehicle (the current one's by default). */
  findSpawn(kind: VehicleKind = this.kind): SpawnPoint {
    const A = this.world.arena;
    if (A) {
      const b = A.bases[this.team], p = b.pads[1];
      return { x: p[0], z: p[1], heading: p[2], name: `${b.name} pad 2`, kind: 'pad' };
    }
    if (kind === 'heli') return this.anchor;
    if (kind === 'foot') return this.footSpot(this.anchor);
    const list = this.starts(kind);
    return list.find((s) => s.preferred) ?? list[0];
  }

  private anchorPoint: SpawnPoint | null = null;
  /**
   * The middle of the singleplayer map: the nearest city heliport to the world origin, else
   * the nearest helipad, else open ground. Starts for every kind are offered around it.
   */
  get anchor(): SpawnPoint {
    if (this.anchorPoint) return this.anchorPoint;
    const pads = this.helipads(0, 0);
    const pad = pads.find((p) => p.kind === 'ground' && p.rank === 3) ?? pads.find((p) => p.kind === 'ground') ?? pads[0];
    if (pad) return (this.anchorPoint = { x: pad.x, z: pad.z, y: pad.y, heading: pad.heading, name: pad.name, kind: 'pad' });
    for (let ring = 0; ring < 400; ring++) {
      const r = ring * 180;
      const n = Math.max(1, Math.floor(ring * 1.5));
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + ring * 0.7;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        const h = this.world.height(x, z);
        if (h > 4 && h < 300 && Math.abs(this.world.height(x + 12, z) - h) < 0.5 && Math.abs(this.world.height(x, z + 12) - h) < 0.5) return (this.anchorPoint = { x, z, heading: 0, name: 'Open ground', kind: 'road' });
      }
    }
    return (this.anchorPoint = { x: 0, z: 0, heading: 0, name: 'Open ground', kind: 'road' });
  }

  /**
   * The places a kind of vehicle can start, nearest the middle of the map first:
   * helicopters on helipads (or in the air), jets on an air base's runway (or in the air),
   * ground vehicles at a motor pool (or on the nearest road). In a match, the team's base.
   */
  starts(kind: VehicleKind): StartPoint[] {
    const km = (d: number) => `${(d / 1000).toFixed(1)} km`;
    const A = this.world.arena;
    if (A) {
      const b = A.bases[this.team];
      if (kind === 'heli') return b.pads.map(([x, z, heading], k) => ({ x, z, heading, name: `${b.name} pad ${k + 1}`, kind: 'pad', meta: 'Team base', preferred: k === 1 }));
      if (kind === 'foot') return this.footStarts();
      const spot = this.match?.spawnForKind(this.team, kind, 0);
      const name = kind === 'jet' ? `${b.name} runway` : `${b.name} motor pool`;
      return spot ? [{ ...spot, name, kind: kind === 'jet' ? 'runway' : 'garage', meta: 'Team base', preferred: true }] : [];
    }
    const o = this.anchor;
    const dist = (p: { x: number; z: number }) => Math.hypot(p.x - o.x, p.z - o.z);
    if (kind === 'heli') {
      const found = this.helipads(o.x, o.z, START_RANGE.heli).slice(0, 13);
      const pads: StartPoint[] = found.map((p) => ({
        x: p.x, z: p.z, y: p.y, heading: p.heading, name: p.name, kind: p.kind === 'roof' ? 'roof' : 'pad',
        meta: p.kind === 'roof' ? `Roof · ${km(dist(p))}` : km(dist(p)),
        // A city heliport by default.
        preferred: p.kind === 'ground' && p.rank === 3,
      }));
      const best = pads.findIndex((p) => p.preferred);
      pads.forEach((p, i) => (p.preferred = i === (best >= 0 ? best : 0)));
      return [...this.besideFriends(300), ...pads, { x: o.x, z: o.z, heading: o.heading, name: 'Free flight', kind: 'air', air: 300, meta: 'Airborne, 300 m' }];
    }
    if (kind === 'foot') return this.footStarts();
    const sites = suppliesNear(this.world, o.x, o.z, START_RANGE[kind]).filter((s) => s.serves === kind && s.spawn);
    sites.sort((a, b) => dist(a) - dist(b));
    const list: StartPoint[] = sites.slice(0, 12).map((s) => ({
      x: s.x, z: s.z, y: s.y, heading: s.heading, name: s.name, kind: kind === 'jet' ? 'runway' : 'garage',
      meta: `${kind === 'jet' ? 'Runway' : 'Motor pool'} · ${km(dist(s))}`,
    }));
    if (list[0]) list[0].preferred = true;
    if (kind === 'jet') list.push({ x: o.x, z: o.z, heading: o.heading, name: 'Air start', kind: 'air', air: 700, meta: 'Airborne, 700 m' }, ...this.besideFriends(700));
    else list.push({ x: o.x, z: o.z, heading: o.heading, name: `Road near ${o.name ?? 'the start'}`, kind: 'road', meta: 'Nearest clear road' });
    if (!list.some((s) => s.preferred)) list[0].preferred = true;
    return list;
  }

  /** In a shared world: in the air behind each player on this one's side. The world has no edge, and they may be anywhere in it. */
  private besideFriends(air: number): StartPoint[] {
    if (!this.friend(this.team)) return [];
    return (this.others?.() ?? []).map((p) => ({ ...behind(p), name: `With ${p.name}`, kind: 'air', air, by: p.id, meta: `Airborne, ${air} m · ${(Math.hypot(p.x - this.anchor.x, p.z - this.anchor.z) / 1000).toFixed(1)} km` }));
  }

  /**
   * In a shared world others may stand where this start is. Beside them, then: helicopters in a
   * hover over the pad, others further along or a little to one side.
   */
  private clearOfOthers(data: VehicleSpec, at: SpawnPoint): { spot: SpawnPoint; up: number } {
    const others = this.others?.() ?? [], kind = kindOf(data);
    if (!this.share || !others.length) return { spot: at, up: 0 };
    const friend = at.by ? others.find((p) => p.id === at.by) : null;
    if (friend) at = { ...at, ...behind(friend) };
    const air = at.air ?? (kind === 'jet' && at.kind !== 'runway' ? 700 : 0), base = (p: SpawnPoint) => (p.y ?? Math.max(0, this.env.ground(p.x, p.z))) + air;
    const [side, ahead, gap] = air ? [70, 0, 60] : kind === 'jet' ? [0, 60, 40] : kind === 'foot' ? [2.5, 0, 2] : [14, 0, 10];
    const along = (k: number): SpawnPoint => {
      const s = ((k + 1) >> 1) * (k & 1 ? 1 : -1) * side, f = k * ahead, c = Math.cos(at.heading), n = Math.sin(at.heading);
      return k ? { ...at, x: at.x + c * s + n * f, z: at.z + n * s - c * f } : at;
    };
    if (kind === 'heli' && !air) return Match.clearStart(1, 6, 28, 24, () => at, base, others);
    return Match.clearStart(8, air ? 3 : 1, 60, gap, along, base, others, () => 0);
  }

  /** Where a soldier can start: what their side holds first, then its bases. */
  private footStarts(): StartPoint[] {
    const A = this.world.arena, m = this.match, km = (d: number) => `${(d / 1000).toFixed(1)} km`;
    if (A) {
      const b = A.bases[this.team], g = b.garage, list: StartPoint[] = [];
      m?.zoneList().forEach((z, i) => {
        if (m.state.owners[i] === this.team) list.push({ ...this.zoneSpot(i), name: z.name, kind: 'post', meta: 'Held by your team', zone: i });
      });
      list.push({ x: g.x + Math.sin(g.heading) * 24, z: g.z - Math.cos(g.heading) * 24, heading: g.heading, name: b.name, kind: 'garage', meta: 'Team base' });
      list[0].preferred = true;
      return list;
    }
    const o = this.anchor, dist = (p: { x: number; z: number }) => Math.hypot(p.x - o.x, p.z - o.z);
    const held: StartPoint[] = [...this.combat.compounds.values()].filter((c) => c.held).map((c) => ({ ...this.footSpot({ x: c.site.x, z: c.site.z, heading: 0 }), name: c.site.name, kind: 'post', meta: `Held · ${km(dist(c.site))}` }));
    const pads: StartPoint[] = this.helipads(o.x, o.z, START_RANGE.heli).filter((p) => p.kind === 'ground').slice(0, 6).map((p) => ({ ...this.footSpot({ x: p.x, z: p.z, heading: p.heading }), name: p.name, kind: 'pad', meta: `Helipad · ${km(dist(p))}`, preferred: p.rank === 3 }));
    const depots: StartPoint[] = suppliesNear(this.world, o.x, o.z, START_RANGE.ground).filter((s) => s.serves === 'ground' && s.spawn).slice(0, 4).map((s) => ({ x: s.x, z: s.z, y: s.y, heading: s.heading, name: s.name, kind: 'garage', meta: `Motor pool · ${km(dist(s))}` }));
    const list = [...held, ...pads, ...depots];
    if (!list.length) list.push({ ...this.footSpot(o), name: o.name ?? 'Open ground', kind: 'road', meta: 'Open ground' });
    const best = Math.max(0, held.length ? 0 : list.findIndex((p) => p.preferred));
    list.forEach((p, i) => (p.preferred = i === best));
    return list;
  }

  /** Beside a pad rather than in the middle of it, where the next helicopter will want to land. */
  private footSpot(at: SpawnPoint): SpawnPoint {
    const a = at.heading + 0.9, r = 11;
    for (let k = 0; k < 10; k++) {
      const x = at.x + Math.sin(a + k * 0.63) * r, z = at.z - Math.cos(a + k * 0.63) * r, y = this.env.ground(x, z);
      if (y > 0.4 && this.env.colliders.topAt(x, z, y + 40) < y + 0.5) return { ...at, x, z, y: undefined, heading: at.heading };
    }
    return at;
  }

  /** On open ground inside a zone, on the side the team came from, facing its middle. */
  private zoneSpot(i: number): SpawnPoint {
    const z = this.match!.zoneList()[i], home = this.world.arena!.bases[this.team].garage;
    const a0 = Math.atan2(home.x - z.x, -(home.z - z.z)), c = { depth: 0, nx: 0, ny: 1, nz: 0 };
    for (let k = 0; k < 40; k++) {
      const a = a0 + (Math.random() - 0.5) * (1 + k * 0.15), r = z.r * (0.45 + 0.45 * Math.random());
      const x = z.x + Math.sin(a) * r, q = z.z - Math.cos(a) * r, y = this.env.ground(x, q);
      if (y > 0.5 && !this.env.colliders.sphere(x, y + 1.2, q, 0.8, c) && this.env.colliders.topAt(x, q, y + 60) < y + 0.3) return { x, z: q, heading: Math.atan2(z.x - x, -(z.z - q)), name: z.name, zone: i };
    }
    return { x: z.x, z: z.z, heading: a0 + Math.PI, name: z.name, zone: i };
  }

  /**
   * Somewhere a ground vehicle can start near a point: on a road if one is close (facing
   * along it), otherwise on open, level ground, clear of buildings.
   */
  groundSpawn(at: SpawnPoint, clearance = 5): SpawnPoint {
    const sc = { depth: 0, nx: 0, ny: 1, nz: 0 };
    const clear = (x: number, z: number) => {
      const h = this.env.ground(x, z);
      if (h < 0.8) return false;
      if (Math.abs(this.env.ground(x + 4, z) - h) > 1.2 || Math.abs(this.env.ground(x, z + 4) - h) > 1.2) return false;
      return !this.env.colliders.sphere(x, h + 2, z, clearance, sc) && this.env.colliders.topAt(x, z, h + 60) < h + 0.5;
    };
    for (let ring = 0; ring < 30; ring++) {
      const r = ring * 15;
      const n = Math.max(1, ring * 6);
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + ring;
        const x = at.x + Math.cos(a) * r, z = at.z + Math.sin(a) * r;
        const hit = this.world.roadAt(x, z);
        if (hit?.road && hit.d < 40 && !hit.bridge) {
          const P = hit.road.points, i = hit.index;
          const q0 = P[i], q1 = P[Math.min(P.length - 1, i + 1)];
          const px = q0.x + (q1.x - q0.x) * hit.t, pz = q0.z + (q1.z - q0.z) * hit.t;
          if (clear(px, pz)) return { x: px, z: pz, heading: Math.atan2(q1.x - q0.x, -(q1.z - q0.z)), name: at.name };
        }
        if (ring > 3 && clear(x, z)) return { x, z, heading: at.heading, name: at.name };
      }
    }
    return { x: at.x, z: at.z, heading: at.heading, name: at.name };
  }

  /** Put an aircraft on the surface at a spawn point, or in the air at `altitude` above it. */
  spawn(data: VehicleSpec, at: SpawnPoint, altitude = 0, speed = 0, load: SpawnLoad = this.lastLoad): void {
    if (this.model) {
      this.engine.scene.remove(this.model.root);
      this.model.dispose();
    }
    // One that changes shape always starts as a helicopter.
    if (canTransform(data.id)) data = VEHICLES[data.id]!;
    this.aircraft = data;
    this.swaps = 0;
    this.lastLoad = load;
    const ground = at.y ?? Math.max(0, this.env.ground(at.x, at.z));
    // Hold the simulation until the buildings and pads around the new position have streamed in.
    this.ready = false;
    this.sim = new Simulation(
      data,
      this.env,
      altitude > 0
        ? { x: at.x, y: ground + altitude, z: at.z, heading: at.heading, airborne: true, speed, ...load }
        : { x: at.x, y: ground, z: at.z, heading: at.heading, ...load },
      this.bindings,
      this.world.seed,
    );
    this.input.attach(this.sim, () => this.sim.actions.releaseAll());
    this.model = buildVehicleModel(data);
    this.hangar.show(data);
    this.engine.scene.add(this.model.root);
    this.fit(data, at.heading);
    if (altitude === 0) this.lastPad = at;
    this.onSpawn?.();
  }

  /** Step out of the vehicle in use at a point beside it; `keep`: it stays there, else it leaves. */
  stepOut(at: SpawnPoint, keep: boolean): void {
    if (keep) {
      this.foot.park();
      (this.model as VehicleModel | undefined) = undefined;
    }
    this.spawn(VEHICLES[this.foot.as] ?? VEHICLES.rifleman!, at, 0, 0, {});
    // The world round here is already loaded.
    this.ready = true;
  }

  /** Back into a vehicle that was left standing. */
  takeSeat(data: VehicleSpec, sim: Simulation, model: VehicleModel): void {
    this.engine.scene.remove(this.model.root);
    this.model.dispose();
    this.aircraft = data;
    this.sim = sim;
    this.model = model;
    this.swaps = sim.shape?.swaps ?? 0;
    this.input.attach(sim, () => this.sim.actions.releaseAll());
    this.fit(data, sim.body.att.heading);
    this.onSpawn?.();
  }

  /** Open the buildings round everyone on foot. Someone in one that comes down goes with it. */
  private enterable(events: BuildingEvent[]): void {
    const me = this.foot.riding ? null : this.foot.body;
    if (me && !me.destroyed) for (const e of events) {
      if (e.type !== 'collapsed' || e.quiet) continue;
      const b = e.b, dx = me.pos.x - b.x, dz = me.pos.z - b.z;
      if (Math.abs(dx * b.cos + dz * b.sin) < b.hx && Math.abs(-dx * b.sin + dz * b.cos) < b.hz && me.pos.y < b.base + b.height + 3) me.takeHit(2, 'Buried by a falling building');
    }
    const near = [...this.footfall];
    if (me) near.push(me.pos);
    this.interiors.update(near);
  }

  /** All of a vehicle as it looks from outside: the view from its seats hides what is in the way. */
  showWhole(m: VehicleModel): void {
    m.root.visible = m.exterior.visible = m.shell.visible = true;
    for (const o of m.hideInside ?? []) o.visible = true;
    m.cockpit.visible = false;
  }

  /** Rotors, wheels and lights of an empty vehicle. */
  animateParked(p: Parked, dt: number): void {
    const { sim, model, aircraft } = this;
    this.sim = p.sim;
    this.model = p.model;
    this.aircraft = p.data;
    this.animateModel(dt);
    this.sim = sim;
    this.model = model;
    this.aircraft = aircraft;
  }

  /** Everything that goes by which vehicle is in use follows a change of it. */
  private fit(data: VehicleSpec, heading: number): void {
    this.wreck?.dispose();
    this.wreck = null;
    this.wreckBlast = false;
    this.castsShadow = true;
    this.effects.reset();
    this.combat.matchRules = !!this.match;
    this.env.groundVehicle = isGround(data) || isFoot(data);
    this.env.colliders.walkIn = isFoot(data);
    this.combat.nuke = this.nukeLoaded;
    this.combat.arm(data.id);
    this.combatView.reset();
    this.supply.reset();
    this.transport.serve(data, !this.match || !!this.squadMatch);
    this.homeCheck = 0;
    // The crew serve this kind of vehicle only (and, in a match, this team).
    this.supply.serve(kindOf(data), this.match ? this.team : null);
    this.gunHeld = this.missileHeld = this.missileQueued = this.flaresQueued = this.bombQueued = this.switchQueued = false;
    this.rig.reset();
    this.rig.freeAim = isGround(data) || isFoot(data);
    this.rig.bodyChase = isJet(data);
    this.rig.aimYaw = heading;
    this.rig.aimPitch = 0.02;
    this.rig.sight = false;
    // Gunships: the sensor under the nose, slaved to the guns out of the left side until it is used.
    this.rig.gunship = isGunship(data);
    this.rig.stare = null;
    if (isJet(data) && data.gunship) {
      this.rig.sensorAt.set(...data.gunship.sensor);
      this.rig.aimYaw = heading - Math.PI / 2;
      this.rig.aimPitch = -0.5;
    }
    if (isGround(data) && this.rig.mode === 'cockpit') this.rig.mode = 'chase';
    if (isFoot(data) && this.rig.mode === 'chase') this.rig.mode = 'cockpit';
    this.flightTime = 0;
    this.padTimer = 0;
    this.foot.changed();
  }

  /** The helipad a helicopter flight starts from doubles as a supply point. */
  setSupplyHome(at: SpawnPoint): void {
    this.supply.setHome(at.x, at.y ?? Math.max(0, this.env.ground(at.x, at.z)), at.z, at.heading);
    this.setSquadHome(at);
  }

  /** The friendly squads stand here: round the home helipad, or by the motor pool a troop carrier starts from. */
  private setSquadHome(at: { x: number; z: number; heading: number }): void {
    const s = this.squadHome;
    if (!s || Math.hypot(s.x - at.x, s.z - at.z) > 150) {
      // Squads out in the field do not follow; those holding a compound, waiting for help or close to the new place stay.
      for (const q of [...this.squads.squads]) {
        if (!q.team && !q.stranded && !q.remote && Math.hypot(q.x - at.x, q.z - at.z) > 1500 && !this.holds.has(q)) this.squads.remove(q.id);
      }
      this.squadHome = { x: at.x, z: at.z, heading: at.heading, placed: false };
    }
  }

  /** Singleplayer: the home pad (or motor pool) with the friendly squads round it, and whether they are out yet. */
  private squadHome: { x: number; z: number; heading: number; placed: boolean } | null = null;

  private homeCheck = 0;

  private smokeDue = 0;

  /** Orange smoke beside a squad waiting to be fetched: a thick rag of it at the ground, drawn out by the wind high above. */
  private markRescue(dt: number): void {
    const c = this.rescues.status.call, w = this.rig.world;
    if (!c || c.aboard || Math.hypot(c.x - w.x, c.z - w.z) > 9000) return;
    this.smokeDue += dt * 7;
    for (; this.smokeDue >= 1; this.smokeDue--) {
      const r = Math.random, k = 0.85 + 0.25 * r();
      this.effects.smoke(c.x + 7 + r() * 0.6, c.y + 0.3, c.z + 7 + r() * 0.6, (r() - 0.5) * 0.8, 3.4 + r() * 2.2, (r() - 0.5) * 0.8, 26 + r() * 14, 0.9, 30 + r() * 16, 1.0 * k, 0.36 * k, 0.05 * k, 0.78, 0.3, 1.25);
    }
  }

  /** Squads missing at home: two belong there, as long as there are not too many out in the field. */
  private homeWant(h: { x: number; z: number }): number {
    const ours = this.squads.squads.filter((q) => q.team === 0 && !q.stranded && !q.remote);
    // (Another player's at the same home will do as well.)
    const here = this.share?.standing(0, h.x, h.z, 150) ?? ours.filter((q) => Math.hypot(q.x - h.x, q.z - h.z) < 150).length, aboard = this.transport.aboard.length;
    const free = ours.filter((q) => !this.holds.has(q)).length;
    return Math.min(2 - here, TRANSPORT.most - free - aboard, TRANSPORT.all - ours.length - aboard);
  }

  /** Once in a while, with the player well away or only just started: is home short of a squad? */
  private homeShort(h: { x: number; z: number }, dt: number): boolean {
    if ((this.homeCheck -= dt) > 0) return false;
    this.homeCheck = 5;
    const away = Math.hypot(this.renderPos.x - h.x, this.renderPos.z - h.z) > TRANSPORT.away;
    return (away || this.flightTime < 1) && this.homeWant(h) > 0;
  }

  /** Once the ground round the home pad is known: one squad waits by the pad, another walks round it. */
  private placeHomeSquads(dt: number): void {
    const h = this.squadHome, nav = this.squads.nav;
    if (!h || h.placed && !this.homeShort(h, dt)) return;
    // The nearest open ground in a direction, at least `from` metres out: null if there is none, undefined while it is not known.
    const spot = (a: number, from: number): { x: number; z: number } | null | undefined => {
      for (let r = from; r < from + 50; r += 4) {
        const x = h.x + Math.sin(a) * r, z = h.z - Math.cos(a) * r;
        const open = nav.open(Math.floor(x / NAV.cell), Math.floor(z / NAV.cell));
        if (open < 0) return undefined;
        if (open) return { x, z };
      }
      return null;
    };
    const near: { x: number; z: number }[] = [], round: { x: number; z: number }[] = [];
    for (let k = 0; k < 8; k++) {
      // Ahead of the pad and to the right first, where the pilot sees them.
      const a = h.heading + 0.7 + (k * Math.PI) / 4;
      const p = spot(a, 20), q = spot(a, 46);
      if (p === undefined || q === undefined) return;
      if (p) near.push(p);
      if (q) round.push(q);
    }
    h.placed = true;
    // Those still here keep their places; only who is missing is replaced.
    let want = this.homeWant(h);
    if (near.length && want > 0 && !this.squads.squads.some((q) => q.team === 0 && Math.hypot(q.x - near[0].x, q.z - near[0].z) < 14)) {
      this.squads.add(0, near[0].x, near[0].z, h.heading);
      want--;
    }
    if (round.length > 2 && want > 0) this.squads.patrol(this.squads.add(0, round[2].x, round[2].z, h.heading).id, round.filter((_, k) => k % 2 === 0), 6);
  }

  /** Back to where the vehicle last started (or, for a helicopter, the last helipad it stood on). */
  respawn(): void {
    // On foot after getting out of something: that, where it started.
    if (this.foot.from) {
      this.aircraft = this.foot.from.data;
      this.lastPad = this.foot.from.pad;
    }
    // The last pad was on a roof that has since come down: the nearest pad still there.
    const p = this.lastPad;
    if (this.kind === 'heli' && !p.air && this.fallenUnder(p.x, p.z, p.y)) {
      const pad = this.helipads(p.x, p.z)[0];
      this.lastPad = pad ? { x: pad.x, z: pad.z, y: pad.y, heading: pad.heading, name: pad.name, kind: 'pad' } : this.findSpawn();
    }
    this.deploy(this.aircraft, this.lastPad);
  }

  /**
   * Start a vehicle at a place the way its kind starts there: helicopters on the pad, jets on
   * the runway (or in the air, from anywhere else), ground vehicles in a motor pool's bay or
   * on the nearest clear road. A start with `air` set is in the air, whatever the vehicle.
   */
  deploy(data: VehicleSpec, at: SpawnPoint): void {
    if (canTransform(data.id)) data = VEHICLES[data.id]!;
    this.life = 0;
    const { spot: open, up } = this.clearOfOthers(data, at);
    this.foot.forget();
    this.foot.clearParked(this.match ? null : at);
    if (isFoot(data)) {
      const m = this.match, held = m && at.zone !== undefined && m.state.owners[at.zone] === this.team;
      // A match: a zone the team still holds, or its base. Never anywhere else.
      const from = !m ? open : held ? this.zoneSpot(at.zone!) : this.footStarts().find((s) => s.zone === undefined)!;
      if (m) this.supply.home = null;
      this.spawn(data, from);
      if (!m && at.kind === 'pad') this.setSquadHome(at);
      this.lastPad = held || !m ? at : from;
      return;
    }
    if (this.match) {
      // A match: always from this team's base (never the other team's).
      const m = this.match, others = this.others?.() ?? [], ground = (p: SpawnPoint) => Math.max(0, this.env.ground(p.x, p.z));
      const air = kindOf(data) === 'heli' ? MATCH_AIR_START.heli : 0;
      // Clear of everyone else: a pad's hover has room for several, one above another.
      const { spot, up } = Match.clearStart(kindOf(data) === 'heli' ? 3 : 15, air ? 6 : 1, 28, air ? 26 : 8, (k) => m.spawnFor(this.team, data, k), (p) => ground(p) + air, others);
      // The team's own pads, runway and motor pool are its supply points; no other home.
      this.supply.home = null;
      // Ground blasted at the base is made good before anyone starts on it.
      this.clearSpawnCraters(true);
      // Aircraft start already flying (helicopters in a hover over the pad, jets out behind
      // the base, heading for the enemy): no sitting on the ground to be picked off.
      const kind = kindOf(data);
      if (isHeavyAircraft(data)) {
        // Bombers and gunships start far out, flying in: they need the room, and the trip in.
        const { spot: start, up: high } = Match.clearStart(5, 4, 180, 150, (k) => m.heavyStart(this.team, k), (p) => ground(p) + MATCH_HEAVY_START.altitude, others);
        const speed = Math.min(MATCH_AIR_START.jetSpeed, (data.perf.topSpeedKmh / 3.6) * MATCH_HEAVY_START.speedFraction);
        this.spawn(data, start, MATCH_HEAVY_START.altitude + high, speed);
      } else if (kind === 'heli') this.spawn(data, spot, MATCH_AIR_START.heli + up, 0);
      else if (kind === 'jet') {
        // Fighters start out behind the base, flying in: a run in before the fight.
        const { spot: start, up: high } = Match.clearStart(12, 3, 150, 90, (k) => m.fighterStart(this.team, k), (p) => ground(p) + MATCH_AIR_START.jet, others);
        this.spawn(data, start, MATCH_AIR_START.jet + high + (Math.random() - 0.5) * 40, isJet(data) ? airStartSpeed(data, MATCH_AIR_START.jetSpeed) : MATCH_AIR_START.jetSpeed);
      } else this.spawn(data, spot, 0, 0);
      this.lastPad = spot;
      return;
    }
    const kind = kindOf(data), jetSpeed = isJet(data) ? airStartSpeed(data, 230) : 230;
    if (at.air) this.spawn(data, open, at.air + up, kind === 'jet' ? jetSpeed : 0);
    else if (kind === 'jet') {
      if (at.kind === 'runway') this.spawn(data, open);
      else this.spawn(data, open, 700 + up, jetSpeed);
    } else if (kind === 'ground') {
      const from = at.kind === 'garage' ? open : this.groundSpawn(open);
      this.spawn(data, from);
      if (data.squads) this.setSquadHome(from);
    }
    else {
      this.spawn(data, at, up);
      this.setSupplyHome(at);
    }
    this.lastPad = at;
  }

  /**
   * The Osprey's body has changed: everything that goes by the kind of vehicle follows, and the
   * view goes on looking the way it was. The model, the weapons and the flight carry on.
   */
  private reshape(): void {
    const S = this.sim.shape!, h = this.sim.body, rig = this.rig, was = rig.freeAim;
    this.swaps = S.swaps;
    this.aircraft = specFor(this.aircraft.id, S.bodyForm)!;
    this.env.groundVehicle = isGround(this.aircraft) || isFoot(this.aircraft);
    this.env.colliders.walkIn = isFoot(this.aircraft);
    this.combat.remount(S.bodyForm);
    this.supply.serve(S.bodyForm, this.match ? this.team : null);
    rig.freeAim = isGround(this.aircraft);
    rig.bodyChase = isJet(this.aircraft);
    if (rig.freeAim && !was) {
      rig.aimYaw = h.att.heading - rig.lookYaw;
      rig.aimPitch = THREE.MathUtils.clamp(rig.lookPitch, -0.6, 1.45);
    } else if (was && !rig.freeAim) {
      const d = h.att.heading - rig.aimYaw;
      rig.lookYaw = Math.atan2(Math.sin(d), Math.cos(d));
      rig.lookPitch = rig.aimPitch;
    }
    rig.sight = false;
    rig.handover(this.renderPos, this.stillMotion.matches);
    this.radarLock = false;
    this.onReshape?.();
  }

  /** Whether players of this team are on this player's side: the same team in a match; in a world others have joined, everyone, unless they may fight. */
  friend(team: Team): boolean {
    return this.match ? team === this.team : !!this.open && !this.open.pvp;
  }

  /** Play this match from now on. */
  startMatch(m: Match): void {
    this.match = m;
    if (SquadMatch.in(m)) {
      const s = (this.squadMatch = new SquadMatch(this.squads, this.squadFight, this.transport, m));
      this.transport.whole = true;
      this.transport.closed = (x, z) => s.closed(this.team, x, z);
    }
    // Start again now the match exists: at this team's base, the way this vehicle starts there.
    this.deploy(this.aircraft, this.findSpawn());
  }

  setBindings(b: Bindings): void {
    this.bindings = b;
    this.sim.actions.setBindings(b);
  }

  /** Flown in this match at least once: the vehicle's base has fixed the team. */
  flownInMatch = false;

  setMode(mode: GameMode): void {
    this.mode = mode;
    if (mode === 'fly' && this.match) this.flownInMatch = true;
    this.rig.mode = mode === 'menu' ? 'orbit' : isFoot(this.aircraft) ? 'cockpit' : 'chase';
    this.rig.sight = false;
    this.rig.reset();
    if (mode === 'menu') this.sim.actions.releaseAll();
  }

  start(): void {
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
      this.last = now;
      this.frame(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
  }

  /** One rendered frame: step the sim, move the camera, refresh the world, draw. */
  frame(dt: number): void {
    const t0 = performance.now();
    this.frameInner(dt);
    const ms = performance.now() - t0;
    this.cpuMs += (ms - this.cpuMs) * 0.05;
    this.cpuPeak = Math.max(this.cpuPeak, ms);
  }

  private frameInner(dt: number): void {
    let h = this.sim.body;
    const live = !this.paused && this.ready && this.mode === 'fly';
    // With other players here the squads carry on whatever this one is doing.
    const going = live || !!this.squadMatch || (this.ready && !!this.share && !!this.combat.company);
    this.craters.clock += dt;
    this.craterSweep -= dt;
    if (this.craterSweep <= 0) {
      this.craterSweep = 1;
      this.clearSpawnCraters(false);
    }
    if (live) {
      this.env.setAgl(h.tel.radarAlt);
      if (h instanceof Jet && h.autoland.engaged && !h.autoland.runway) this.findRunway(h);
      this.foot.before(dt);
      this.drones.before();
      this.sim.advance(dt);
      h = this.sim.body;
      const ask = this.sim.shapeAsk;
      if (ask) {
        this.sim.shapeAsk = null;
        this.onShapeAsk?.(ask.form, ask.refused);
      }
      if (this.sim.shape && this.sim.shape.swaps !== this.swaps) this.reshape();
      this.flightTime += dt;
      this.life += dt;
      for (const a of this.sim.takeGameActions()) this.handleAction(a);
      this.trackPad(dt);
      this.checkBounds(dt);
      this.supply.update(dt, h, this.combat);
      this.fieldRepair.update(dt, h, this.combat.perk);
      this.aid.update(dt, {
        me: h, spec: this.aircraft, team: this.team, riding: !!this.foot.riding, mates: this.friend(this.team) ? this.mates?.() ?? null : null,
        squads: this.squads.squads, revive: this.match ? null : (q) => (this.share ? this.share.raise(q) : this.squads.revive(q)), parked: this.foot.parked,
      });
      this.workshop.update(dt, { me: h, spec: this.aircraft, team: this.team, combat: this.combat, mates: this.friend(this.team) ? this.mates?.() ?? null : null, parked: this.foot.parked, served: this.supply.status.serving });
    } else {
      this.supply.update(0, h, this.combat);
      // Keys pressed while paused or in the menu still reach the shell (pause, controls…).
      for (const a of this.sim.actions.takePressed()) this.handleAction(a);
    }
    this.frames++;
    this.frameMs += (dt * 1000 - this.frameMs) * 0.05;
    if (!this.paused) this.engine.timeUniform.value += dt;

    // Aircraft pose for this frame: the sim state, wound back by the unsimulated remainder.
    const back = live ? (1 - this.sim.alpha) * FIXED_DT : 0;
    this.renderPos.copy(h.pos).addScaled(h.vel, -back);
    this.renderQ.copy(h.q).integrateBody(-h.omega.x, -h.omega.y, -h.omega.z, back);

    this.foot.camera(live ? dt : 0, this.renderPos.y);
    const e = this.engine, m = this.model;
    e.updateOrigin(this.renderPos.x, this.renderPos.z);
    e.toScene(this.renderPos.x, this.renderPos.y, this.renderPos.z, m.root.position);
    m.root.quaternion.set(this.renderQ.x, this.renderQ.y, this.renderQ.z, this.renderQ.w);
    this.animateModel(dt);
    this.updateWreck(live ? dt : 0);
    // Multiplayer: other aircraft are posed once the origin for this frame is set.
    this.onNet?.(dt);
    const inside = this.rig.inside, sight = this.rig.mode === 'cockpit' && !inside && !this.rig.drone;
    const eye = inside && m.crewEye ? m.crewEye : sight && this.rig.freeAim && m.sightEye ? m.sightEye : m.eye;
    const S = this.combat.bombSight;
    this.rig.bombDip = S.on && S.run && live && !h.destroyed
      ? Math.atan2(this.renderPos.y - S.y, Math.hypot(S.x - this.renderPos.x, S.z - this.renderPos.z))
      : null;
    this.rig.update(dt, this.renderPos, this.renderQ, h.att.heading, sizeOf(this.aircraft), eye, live ? h.tel.vibration : 0, e.timeUniform.value);
    if (this.debugCam) {
      // Tests and screenshots: a fixed camera looking at a world point.
      const c = this.debugCam, cam = e.camera, o = e.origin;
      cam.position.set(c.x - o.x, c.y, c.z - o.z);
      cam.lookAt(c.tx - o.x, c.ty, c.tz - o.z);
    }
    // The camera's matrices now, not at render: the HUD projects markers onto this frame's view, and
    // a frame-old view leaves them trailing their targets (and jumping when the origin moves).
    e.camera.updateMatrixWorld();
    // Inside, the parts that would block the view go; the gunner's sight hides only the hull, as before.
    this.showWhole(m);
    // (The landing light hangs on the root, not in here: a light that comes or goes makes every shader rebuild.)
    m.exterior.visible = !this.wreck && m.kind !== 'foot';
    if (inside) for (const o of m.hideInside ?? [m.shell]) o.visible = false;
    if (sight) for (const o of m.osprey ? m.hideInside! : [m.shell]) o.visible = false;
    // The gunship's sensor looks out from under the nose: none of the airframe is in its picture.
    m.root.visible = !this.rig.sensor;
    e.sensor.on = this.rig.sensor && this.mode === 'fly';
    m.cockpit.visible = inside;
    // A tank's or IFV's turret is a small closed space: screen-space occlusion only smears its walls.
    this.engine.aoAmount = inside && m.kind === 'ground' ? 0.15 : 1;
    if (inside) {
      m.updateCockpit({ tel: h.tel, x: h.pos.x, z: h.pos.z, engine: h.engine, stickPitch: h.cmd.wx, stickRoll: h.cmd.wz, daylight: this.sky.daylight, sun: this.sky.uniforms.uSunDir.value, rain: this.weather.cur.precip * (1 - this.weather.cur.snow), dt, veh: this.vehicleFeed() });
    }

    const w = this.rig.world;
    this.updateCombat(dt, live);
    // Online, the clock is the room's: pausing does not stop it.
    // Nor does a wait for the world to load stop a blast: the flash would hang there, white.
    const burning = this.onNet || (this.mode === 'fly' && !this.paused) ? dt : 0;
    this.updateNuke(burning);
    this.updateWeather(live || this.mode === 'menu' || this.onNet ? dt : 0, w.y);
    this.updateEffects(live ? dt : 0, dt);
    if (this.ready && !this.match && (!this.share || this.share.settled)) {
      this.placeHomeSquads(live ? dt : 0);
      this.garrisons.update(going ? dt : 0, this.renderPos.x, this.renderPos.z);
    }
    if (live) this.transport.update(dt, h, this.sim.actions.isHeld('troops'), this.combat.perk, this.supply.status.serving);
    if (going && this.ready && !this.match) {
      this.assault.update(dt);
      this.holds.man = live && this.foot.body && !this.foot.riding && !h.destroyed ? h.pos : null;
      this.holds.update(dt);
    }
    if (live && this.ready && !this.match) {
      this.rescues.update(dt, { x: h.pos.x, z: h.pos.z, can: this.kind === 'heli' && !!this.aircraft.squads, aboard: this.transport.aboard, served: this.supply.status.serving }, this.supply.all);
      this.markRescue(dt);
    }
    this.transportEvents = this.transport.takeEvents().concat(this.assault.takeEvents(), this.holds.takeEvents(), this.rescues.takeEvents());
    this.squads.update(going ? dt : 0);
    if (this.mode === 'fly') this.spotting.update(dt, this.player.x, this.player.y, this.player.z, this.player.alive);
    this.foot.after(dt, live);
    this.squadView.update(going ? dt : 0, w);
    this.squadView.people.length = 0;
    this.ropeView.update();
    this.terrain.update(w.x, w.y, w.z);
    const night = 1 - THREE.MathUtils.smoothstep(this.sky.daylight, 0.12, 0.5);
    this.props.update(w.x, w.y, w.z, night, this.sky.fog.density);
    this.cover.update(w.x, w.z, w.y - this.env.ground(w.x, w.z));
    if (!this.ready && this.terrain.settled && this.props.settled && this.terrain.stats.generated > 0) this.ready = true;
    this.focus.copy(m.root.position);
    this.sky.update(this.focus);
    this.nukeView.calm = this.stillMotion.matches;
    this.nukeView.update(burning, this.nukeEvents, w);
    if (this.nukeView.kick > 0) {
      if (this.mode === 'fly') this.rig.kick(this.nukeView.kick);
      this.nukeView.kick = 0;
    }
    this.fitShadows();
    this.water.update(this.sky.daylight);
    this.updateEnvironmentMap(dt);
    this.onFrame?.(dt);
    // The world keeps streaming in round the start point behind the menu, so flying starts at once.
    if (this.mode === 'menu') this.hangar.render(dt, this.sky.daylight);
    else e.render(dt, this.sky.daylight, live && this.rig.mode !== 'cockpit' && !this.rig.foot
      && !this.rig.drone && !this.rig.freeAim && this.rig.bombDip === null);
    if (this.frames % 6 === 0 && this.hud.classList.contains('on')) this.drawDebug();
  }

  private animateModel(dt: number): void {
    const h = this.sim.body, m = this.model;
    if (m.osprey) {
      this.animateOsprey(this.paused ? 0 : dt);
      return;
    }
    if (m.kind === 'foot') return;
    if (m.kind !== 'heli') {
      this.animateVehicle(dt);
      return;
    }
    const n = h.rotorN;
    m.blades.rotation.y = h.rotorAngle;
    m.tailBlades.rotation.x = h.rotorAngle * 4.7;
    spinDiscs(m.rotorBlur.material as THREE.MeshBasicMaterial, m.tailBlur.material as THREE.MeshBasicMaterial,
      n, h.rotorOk, h.tailRotorOk, this.engine.timeUniform.value);
    m.blades.visible = n < 0.9 && h.rotorOk;
    m.tailBlades.visible = n < 0.9 && h.tailRotorOk;
    // Blades droop at rest and cone up under load as centrifugal force takes over.
    const spin = THREE.MathUtils.smoothstep(n, 0.15, 0.75);
    const load = h.tel.mass > 0 ? Math.min(1.6, h.tel.thrust / (h.tel.mass * 9.81)) : 0;
    const cone = (0.02 + 0.04 * load) / Math.max(0.6, n * n);
    for (const tilt of m.bladeTilts) tilt.rotation.x = -m.droop * (1 - spin) + Math.min(0.12, cone) * spin;
    // The disc leads the fuselage: it tilts toward the commanded rate before the airframe follows.
    const lead = 0.11 * spin;
    const k = Math.min(1, dt * 14);
    this.discX += (THREE.MathUtils.clamp(h.cmd.wx * lead, -0.12, 0.12) - this.discX) * k;
    this.discZ += (THREE.MathUtils.clamp(h.cmd.wz * lead, -0.12, 0.12) - this.discZ) * k;
    m.rotor.rotation.set(this.discX, 0, this.discZ);
    this.lightAircraft(dt, h.engine !== 'off' || n > 0.05);
  }

  /** Whether the aircraft casts a shadow at this height, and its nav lights, beacon and landing light. */
  private lightAircraft(dt: number, powered: boolean): void {
    const h = this.sim.body, m = this.model, blurs: THREE.Object3D[] = m.osprey ? [...m.osprey.parts.blurs, ...m.osprey.parts.flames] : [m.rotorBlur, m.tailBlur];
    // The sun's half-degree disc blurs a small aircraft's shadow away a few hundred metres up.
    const casts = h.tel.radarAlt < 350;
    if (casts !== this.castsShadow) {
      this.castsShadow = casts;
      m.root.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.parent !== m.cockpit) o.castShadow = casts && !blurs.includes(o) && !blurs.includes(o.parent!);
      });
    }
    // Lights: steady nav lights and a flashing beacon whenever the aircraft has power.
    const t = this.engine.timeUniform.value;
    const level = powered ? 0.7 + 1.6 * (1 - this.sky.daylight) : 0.05;
    m.navLights.forEach((l, i) => l.color.setHex(NAV_COLORS[i]).multiplyScalar(level));
    m.beacon.color.setHex(0xff2010).multiplyScalar(powered && t % 1.1 < 0.12 ? 4 : 0.05);
    m.landingLight.intensity += ((this.landingLightOn && powered ? 900 : 0) - m.landingLight.intensity) * Math.min(1, dt * 8);
  }

  /** The Osprey, in any shape and between them: its joints, and what its body, guns and controls are doing. */
  private animateOsprey(dt: number): void {
    const b = this.sim.body, m = this.model, O = m.osprey!, S = this.sim.shape!, c = this.combat, g = c.loadout.gun;
    const jet = b instanceof Jet ? b : null, car = b instanceof GroundVehicle ? b : null;
    let yaw = 0, pitch = 0;
    if (car) {
      yaw = car.turretYaw;
      pitch = car.gunPitch;
    } else if (g && !b.destroyed) {
      // In flight the guns follow the sight as far as their mounts allow.
      const v = this.tmpV.set(c.aim.x - this.renderPos.x, c.aim.y - this.renderPos.y, c.aim.z - this.renderPos.z)
        .applyQuaternion(this.tmpQ.set(this.renderQ.x, this.renderQ.y, this.renderQ.z, this.renderQ.w).invert()).normalize();
      const { degToRad, clamp } = THREE.MathUtils;
      yaw = clamp(Math.atan2(v.x, -v.z), -degToRad(g.yawLimit), degToRad(g.yawLimit));
      pitch = clamp(Math.asin(clamp(v.y, -1, 1)), degToRad(g.pitchMin), degToRad(g.pitchMax));
    }
    // The sight can jump from the ground to the sky: the mounts take a moment to follow.
    const k = car ? 1 : 1 - Math.exp(-dt * 14);
    this.gunYaw += (yaw - this.gunYaw) * k;
    this.gunPitch += (pitch - this.gunPitch) * k;
    const run = b.engine === 'running', wheels = car?.wheels;
    if (wheels) for (let i = 0; i < 6; i++) {
      this.wheelTravel[i] = (wheels[i]?.compression ?? 0) - car!.data.running.stroke * 0.6;
      this.wheelSpin[i] = wheels[i]?.spin ?? 0;
    }
    const cmd = (x: number) => THREE.MathUtils.clamp(x, -1, 1);
    poseOsprey(O.parts, O.motion, {
      joints: S.joints, dt,
      gear: car ? 0 : jet ? (jet.gearDown ? 1 : 0) : 1,
      aimYaw: this.gunYaw, aimPitch: this.gunPitch,
      firing: this.combatInput.gun && c.gunAmmo > 0 && !b.destroyed && this.mode === 'fly',
      burn: jet && run ? (jet.afterburner ? 1 : Math.min(0.75, 0.2 + 0.55 * jet.spool)) : 0,
      lift: jet ? jet.vtol : 0,
      rotorOk: b.rotorOk,
      pitch: cmd(b.cmd.wx), yaw: cmd(b.cmd.wy),
      travel: wheels ? this.wheelTravel : undefined, spin: this.wheelSpin,
      steer: car ? car.steer * car.data.perf.turn * (Math.PI / 180) * 0.8 : 0,
    }, O.blur, O.flame);
    this.lightAircraft(dt, b.engine !== 'off');
  }
  private gunYaw = 0;
  private gunPitch = 0;
  private readonly wheelTravel = new Float32Array(6);
  private readonly wheelSpin = new Float32Array(6);

  /**
   * Destroyed: the airframe comes apart. Being shot down or blown up tears off most of what can
   * come off; a crash takes what the speed of it would, and every later knock may take more.
   */
  private updateWreck(dt: number): void {
    const h = this.sim.body, t = h.tel, speed = h.vel.len();
    // How much speed the last frame took off: by the time a crash is seen here, the body has already stopped.
    const lost = Math.max(0, this.pace - speed);
    this.pace = speed;
    if (!h.destroyed || h.kind === 'foot') return;
    const W = this.wreckSpin.set(h.omega.x, h.omega.y, h.omega.z).applyQuaternion(this.model.root.quaternion);
    let blow = 0;
    if (!this.wreck) {
      const d = this.aircraft;
      this.wreck = new Wreck(this.engine, this.effects, this.env, d, this.model);
      this.wreck.update(0, this.renderPos.x, this.renderPos.y, this.renderPos.z, this.model.root.quaternion, h.vel, W);
      const wet = /ditch|drown|water/i.test(h.destroyedReason);
      const crash = /crash|strike|struck|landing|wreck|damage/i.test(h.destroyedReason);
      const hard = wet ? 4 : crash ? 4 + Math.max(t.lastImpact, lost, speed * 0.5) : 25;
      this.wreck.shatter(hard, isHeli(d) ? d.rotor.tipSpeed * Math.max(0.3, h.rotorN) : 0);
      this.wreckImpacts = t.impactCount;
      if (crash) blow = Math.max(t.lastImpact, lost, speed * 0.6);
      // Nobody is left inside to look out.
      if (this.rig.mode === 'cockpit') this.rig.mode = 'chase';
      this.rig.gunship = false;
      this.rig.kick(1.2);
    } else if (t.impactCount !== this.wreckImpacts) {
      this.wreckImpacts = t.impactCount;
      blow = Math.max(t.lastImpact, lost);
      this.wreck.shatter(blow * 1.1);
      if (blow > 5) this.rig.kick(Math.min(1.2, blow / 20));
    }
    // Hitting the ground at speed: what fuel is left goes up, and the wreck digs itself a hole.
    if (blow > 14 && !this.wreckBlast && t.surfaceKind !== 1 && t.radarAlt < 12) {
      this.wreckBlast = true;
      const p = this.renderPos;
      this.injected.push({ type: 'explosion', x: p.x, y: Math.max(p.y - h.restHeight, this.env.ground(p.x, p.z)) + 0.3, z: p.z, size: Math.min(1.7, 0.45 + blow / 60) });
    }
    this.wreck.update(dt, this.renderPos.x, this.renderPos.y, this.renderPos.z, this.model.root.quaternion, h.vel, W);
  }
  private readonly wreckSpin = new THREE.Vector3();
  /** The body's speed when last looked at, m/s. */
  private pace = 0;

  /** Sun shadows around the aircraft, and an environment map of the sky for reflections. */
  private setupLighting(): void {
    const q = this.engine.quality;
    const sun = this.sky.sun;
    sun.castShadow = q.shadows;
    if (q.shadows) {
      sun.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
      // Extent and bias are fitted to the view each frame (fitShadows).
      this.shadowR = 0;
      sun.shadow.radius = q.shadowSoftness;
    }
    this.envScene.add(this.sky.envDome());
    this.pmrem = new THREE.PMREMGenerator(this.engine.renderer);
  }

  /**
   * Fit the sun's shadow map to the view: tight around the aircraft near the ground
   * (crisp contact shadows), wider and pushed ahead of the camera higher up so whole
   * streets and woods are shadowed from the air. The size moves in steps, and the
   * centre snaps to whole shadow texels, so the edges never crawl.
   */
  private fitShadows(): void {
    const q = this.engine.quality;
    const sun = this.sky.sun;
    if (!q.shadows || !sun.castShadow) return;
    const cam = this.engine.camera;
    const o = this.engine.origin;
    const agl = Math.max(0, cam.position.y - this.env.ground(cam.position.x + o.x, cam.position.z + o.z));
    const step = 1.3;
    const want = THREE.MathUtils.clamp(q.shadowNear + agl * 1.8, q.shadowNear, q.shadowFar);
    let r = q.shadowNear * step ** Math.round(Math.log(want / q.shadowNear) / Math.log(step));
    r = Math.min(r, q.shadowFar);
    const sc = sun.shadow.camera as THREE.OrthographicCamera;
    const reach = 400 + r;
    if (r !== this.shadowR) {
      this.shadowR = r;
      sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r;
      sc.near = 1;
      sc.far = reach * 2 + 200;
      sc.updateProjectionMatrix();
      const texel = (2 * r) / q.shadowMapSize;
      sun.shadow.normalBias = 0.03 + texel * 0.9;
      sun.shadow.bias = -0.0004 * (90 / Math.max(90, r)) ** 0.5;
    }
    // Centre: on the aircraft when tight, ahead along the view when wide.
    const t = this.shadowTmp;
    cam.getWorldDirection(t.fwd);
    t.fwd.y = 0;
    if (t.fwd.lengthSq() > 1e-6) t.fwd.normalize();
    const ahead = ((r - q.shadowNear) / r) * r * 0.55;
    t.c.copy(this.focus).addScaledVector(t.fwd, ahead);
    // Snap the centre to the texel grid of the light's view.
    const d = this.sky.uniforms.uSunDir.value;
    t.right.set(0, 1, 0).cross(d);
    if (t.right.lengthSq() < 1e-6) t.right.set(1, 0, 0);
    t.right.normalize();
    t.up.copy(d).cross(t.right).normalize();
    const texel = (2 * r) / q.shadowMapSize;
    const x = t.c.dot(t.right), y = t.c.dot(t.up), z = t.c.dot(d);
    t.c.copy(t.right).multiplyScalar(Math.round(x / texel) * texel)
      .addScaledVector(t.up, Math.round(y / texel) * texel)
      .addScaledVector(d, z);
    sun.target.position.copy(t.c);
    sun.position.copy(t.c).addScaledVector(d, reach);
    sun.target.updateMatrixWorld();
    sun.updateMatrixWorld();
  }

  /** Re-render the sky into the environment map once the light has changed enough to show (it costs a hitch). */
  private updateEnvironmentMap(dt: number): void {
    this.envTimer -= dt;
    if (this.envTimer > 0 && this.envTarget) return;
    this.envTimer = 2;
    const s = this.sky, key = s.timeOfDay * 6 + s.overcast * 12;
    if (this.envTarget && Math.abs(key - this.envKey) < 1) return;
    this.envKey = key;
    const rt = this.pmrem.fromScene(this.envScene, 0, 0.1, 100);
    this.envTarget?.dispose();
    this.envTarget = rt;
    this.engine.scene.environment = rt.texture;
    this.engine.scene.environmentIntensity = 0.8 + 0.3 * this.sky.daylight;
  }

  /** The gunship's reticle on screen (normalised device coordinates), outside the sensor's own view. */
  private readonly sensorNdc = { x: 0, y: 0 };

  /**
   * Lock the area under the gunship's sight: the aircraft flies a left-hand circle round it and
   * the sensor stares at it. Locking again moves the circle to the new point.
   */
  private lockArea(j: Jet): void {
    const a = this.combat.aim;
    if (a.dist <= 0) {
      this.lockEvent = { type: 'areaLock', on: false, none: true, x: j.pos.x, y: j.pos.y, z: j.pos.z };
      return;
    }
    if (!j.orbit.engage(j, a.x, a.y, a.z)) {
      this.lockEvent = { type: 'areaLock', on: false, none: true, x: a.x, y: a.y, z: a.z };
      return;
    }
    this.rig.stare = { x: a.x, y: a.y, z: a.z };
    this.lockEvent = { type: 'areaLock', on: true, x: a.x, y: a.y, z: a.z };
  }
  private lockEvent: CombatEvent | null = null;

  /** Fire a missile on the next frame (mouse or key). */
  fireMissile(): void {
    this.missileQueued = true;
  }

  /** Release a salvo of flares on the next frame. */
  releaseFlares(): void {
    this.flaresQueued = true;
  }

  /** The armour on the face of this vehicle that a shot from (x, z) meets. */
  private armorFrom(x: number, z: number): number {
    const s = this.aircraft, h = this.sim.body;
    return isGround(s) ? s.armor[armourFace(x, z, h.pos.x, h.pos.z, h.att.heading)] : 0;
  }

  /** The sight line, the shooting, and everything it sets alight. */
  private updateCombat(dt: number, live: boolean): void {
    const h = this.sim.body, p = this.player, c = this.combat, w = this.rig.world;
    p.x = this.renderPos.x; p.y = this.renderPos.y; p.z = this.renderPos.z;
    p.vx = h.vel.x; p.vy = h.vel.y; p.vz = h.vel.z;
    p.qx = this.renderQ.x; p.qy = this.renderQ.y; p.qz = this.renderQ.z; p.qw = this.renderQ.w;
    const spec = this.aircraft;
    const man = this.foot.body;
    p.foot = !!man;
    p.eyeY = man ? man.eye : undefined;
    p.kneel = man?.kneel ?? 0;
    p.radius = man ? 0.6 : isGround(spec) ? Math.max(2, spec.body.length * 0.42) : Math.max(2.4, spec.body.length * 0.28);
    p.agl = h.tel.radarAlt;
    // In someone else's vehicle there is only the vehicle to shoot at.
    p.alive = !h.destroyed && !this.foot.riding;
    p.fragility = man ? ON_FOOT.frail : spec.damage.fragility;
    p.armor = isGround(spec) ? spec.armor.side : 0;
    p.ground = isGround(spec);
    // From the camera through the reticle.
    const cam = this.engine.camera;
    cam.updateMatrixWorld();
    if (h instanceof Jet) {
      const f = this.tmpV.set(0, 0, -600).applyQuaternion(this.tmpQ.set(this.renderQ.x, this.renderQ.y, this.renderQ.z, this.renderQ.w));
      this.engine.toScene(this.renderPos.x + f.x, this.renderPos.y + f.y, this.renderPos.z + f.z, this.aimV);
      this.aimV.project(cam);
      this.boresightY = THREE.MathUtils.clamp(this.aimV.y, -0.8, 0.8);
      this.boresightX = THREE.MathUtils.clamp(this.aimV.x, -0.8, 0.8);
    }
    const ray = this.combatInput.ray!;
    const gunship = h instanceof Jet && !!h.data.gunship;
    if (gunship) {
      // The gunship's sight line is the sensor's, whatever the view.
      const sp = this.rig.sensorPos, sd = this.rig.sensorDir;
      ray.ox = sp.x; ray.oy = sp.y; ray.oz = sp.z;
      ray.dx = sd.x; ray.dy = sd.y; ray.dz = sd.z;
    } else {
      this.aimV.set(this.aimNdcX, this.aimNdcY, 0.5).unproject(cam).sub(cam.position).normalize();
      ray.ox = w.x; ray.oy = w.y; ray.oz = w.z;
      ray.dx = this.aimV.x; ray.dy = this.aimV.y; ray.dz = this.aimV.z;
      if (man) {
        // Over the shoulder, nothing between the camera and the soldier is a target.
        const s = Math.max(0, (p.x - w.x) * ray.dx + (p.eyeY! - w.y) * ray.dy + (p.z - w.z) * ray.dz);
        ray.ox += ray.dx * s; ray.oy += ray.dy * s; ray.oz += ray.dz * s;
      }
    }
    const inp = this.combatInput;
    const primary = live && (this.gunHeld || this.sim.actions.isHeld('fireGun'));
    const secondary = live && (this.missileHeld || this.sim.actions.isHeld('fireMissile'));
    const L = c.loadout;
    inp.arm = undefined;
    inp.reload = inp.frag = inp.smoke = false;
    if (man) {
      inp.cannon = inp.missile = inp.missileHeld = false;
      inp.gun = primary;
      this.foot.input(inp, live);
    } else if (L.artillery) {
      // Rocket artillery: either button opens the fire map (targets are picked there).
      inp.cannon = inp.gun = inp.missile = false;
      inp.missileHeld = false;
      const pressed = primary || secondary || this.missileQueued;
      if (pressed && !this.artyButton) this.onArtyMap?.(primary ? 'rocket' : 'heavy');
      this.artyButton = primary || secondary;
    } else if (L.cannon) {
      // Tanks: the main gun on the left button, the coaxial machine gun on the right.
      inp.cannon = primary;
      inp.gun = secondary;
      inp.missile = false;
      inp.missileHeld = false;
    } else if (L.battery) {
      // The gunship: the left button fires the selected gun, the right one locks the area under
      // the sight (or moves the lock there) and the aircraft flies the circle round it.
      inp.cannon = false;
      inp.gun = primary;
      inp.missile = false;
      inp.missileHeld = false;
      if (live && this.missileQueued && h instanceof Jet) this.lockArea(h);
    } else if (L.missile?.guidance === 'drone') {
      // The drone truck: the fire buttons launch one, then set it off (left) or give it up (right).
      inp.cannon = inp.gun = inp.missileHeld = false;
      inp.missile = this.drones.trigger(primary, secondary || this.missileQueued, live);
    } else if (!L.gun && L.missile) {
      // Launchers only: either button fires.
      inp.cannon = false;
      inp.gun = false;
      inp.missile = live && (this.missileQueued || primary);
      inp.missileHeld = false;
    } else {
      inp.cannon = false;
      inp.gun = primary;
      inp.missile = live && this.missileQueued;
      inp.missileHeld = secondary;
    }
    inp.flares = live && this.flaresQueued;
    inp.bomb = live && this.bombQueued;
    inp.switchAmmo = live && this.switchQueued;
    this.missileQueued = this.flaresQueued = this.bombQueued = this.switchQueued = false;
    // Ground vehicles: the turret chases the sight, and its guns fire along the barrel.
    if (h instanceof GroundVehicle) {
      h.barrel(this.bPos, this.bDir);
      const b = this.barrel;
      b.x = this.bPos.x; b.y = this.bPos.y; b.z = this.bPos.z;
      b.dx = this.bDir.x; b.dy = this.bDir.y; b.dz = this.bDir.z;
      inp.barrel = b;
      const uav = this.drones.at;
      if (L.missile?.guidance === 'drone') {
        // No gun: the mast's aerial keeps on the drone, or rests along the truck.
        this.barrelMark.on = this.radarLock = false;
        h.aimDir = uav ? this.aimDir.set(uav.x - b.x, uav.y - b.y, uav.z - b.z).normalize() : this.aimDir.set(Math.sin(h.att.heading), 0, -Math.cos(h.att.heading));
        inp.lead = null;
      } else if (L.artillery) {
        this.layLauncher(h, b, L.artillery.layTolerance);
      } else {
      // Point the gun at what is under the sight, raised for the shell's drop.
      const a = c.aim;
      const speed = L.cannon ? L.cannon.shells[c.shell].speed : L.gun?.speed ?? 900;
      let ax = a.x, ay = a.y, az = a.z;
      // The anti-aircraft truck's radar: an aircraft near the sight line is tracked and led.
      const air = isGround(spec) && spec.class === 'spaa' ? this.radarTrack(ray, b) : null;
      if (air) {
        // Rounds leave with the truck's own motion, so lead on the aircraft's motion relative to it.
        const rvx = air.vx - p.vx, rvy = air.vy - p.vy, rvz = air.vz - p.vz;
        let px = air.x, py = air.y, pz = air.z;
        for (let k = 0; k < 4; k++) {
          const t = Math.hypot(px - b.x, py - b.y, pz - b.z) / speed;
          px = air.x + rvx * t; py = air.y + rvy * t; pz = air.z + rvz * t;
        }
        ax = px; ay = py; az = pz;
      }
      this.radarLock = !!air;
      const dx = ax - b.x, dz = az - b.z;
      let dy = ay - b.y;
      const tof = Math.hypot(dx, dy, dz) / speed;
      dy += 0.5 * 9.81 * tof * tof;
      h.aimDir = this.aimDir.set(dx, dy, dz).normalize();
      inp.lead = air ? this.leadDir : null;
      if (air) {
        this.leadDir.dx = this.aimDir.x; this.leadDir.dy = this.aimDir.y; this.leadDir.dz = this.aimDir.z;
      }
      const reach = Math.max(30, Math.min(2500, Math.hypot(ax - b.x, ay - b.y, az - b.z)));
      const bm = this.barrelMark;
      bm.x = b.x + b.dx * reach; bm.y = b.y + b.dy * reach - 0.5 * 9.81 * tof * tof; bm.z = b.z + b.dz * reach;
      bm.on = true;
      }
    } else {
      inp.barrel = null;
      inp.lead = null;
      this.barrelMark.on = false;
    }
    if (live) c.update(dt, p, inp, true);
    else if ((this.mode === 'menu' || this.squadMatch || c.shared) && dt > 0) c.update(dt, p, inp, false);
    this.drones.update(dt, live);
    this.combatEvents = c.takeEvents();
    for (const e of this.combatEvents) {
      if (e.type === 'bombRelease') this.bayTimer = 4;
      else if (e.type === 'nukeRelease') this.nukes.drop(e);
      else if (e.type === 'compoundRespawned') this.garrisons.rebuilt(e.compound.site.id);
    }
    if (this.lockEvent) {
      this.combatEvents.push(this.lockEvent);
      this.lockEvent = null;
    }
    if (gunship) {
      // The orbit was broken (the pilot took the controls back): the sensor lets go of the point.
      if (this.rig.stare && !(h as Jet).orbit.engaged) {
        this.rig.stare = null;
        this.combatEvents.push({ type: 'areaLock', on: false, x: p.x, y: p.y, z: p.z });
      }
      // Where the reticle goes on screen in the outside views: on what the sensor is looking at.
      const a = c.aim, sp = this.rig.sensorPos, sd = this.rig.sensorDir;
      if (a.dist > 0) this.aimV.copy(this.engine.toScene(a.x, a.y, a.z, this.aimV));
      else this.engine.toScene(sp.x + sd.x * 3000, sp.y + sd.y * 3000, sp.z + sd.z * 3000, this.aimV);
      this.aimV.project(cam);
      const front = this.aimV.z < 1;
      this.sensorNdc.x = front ? THREE.MathUtils.clamp(this.aimV.x, -0.95, 0.95) : 0;
      this.sensorNdc.y = front ? THREE.MathUtils.clamp(this.aimV.y, -0.95, 0.95) : -0.95;
    }
    if (this.injected.length) {
      this.combatEvents.push(...this.injected);
      this.injected.length = 0;
    }
    if (this.wreck) for (const e of this.combatEvents) if (e.type === 'explosion' && !e.show) this.wreck.blast(e.x, e.y, e.z, e.size);
    // Paused, only other pilots' blasts still change the ground, so this client keeps the same
    // world as everyone else.
    this.dig(this.paused ? this.combatEvents.filter((e) => 'remote' in e && e.remote) : this.combatEvents);
    const bev = this.buildings.takeEvents();
    this.enterable(bev);
    for (const e of bev) if (e.type === 'collapsed' && !e.remote) this.collapsedHere.push(e.b.id);
    this.buildingEvents = bev;
    if (this.collapsedHere.length > 50) this.collapsedHere.splice(0, this.collapsedHere.length - 50);
    this.buildingView.update(this.paused ? 0 : dt, bev);
    this.updateTrees(h);
    this.supplyEvents = this.supply.takeEvents();
    this.supplyView.update(this.paused ? 0 : dt, w.x, w.z);
    this.airfieldView.update(dt, w.x, w.z);
    this.combatView.ownDrone = !this.drones.on;
    this.combatView.firstPerson = !!this.foot.body && this.rig.shoulder < 0.1;
    this.combatView.update(this.paused ? 0 : dt, this.combatEvents, w.x, w.y, w.z);
    if (this.combatView.kick > 0) {
      this.rig.kick(this.combatView.kick);
      this.combatView.kick = 0;
    }
    // Missiles leave their rails as they are fired.
    const m = this.model.missiles;
    const fired = m.length - c.missilesLeft;
    for (let i = 0; i < m.length; i++) m[i].visible = i >= fired && !c.railEmpty(i);
  }

  private craterSweep = 1;
  private gatlingSpin = 0;
  /** Bomb bay doors: wanted open, how far open (0–1), and seconds left open after a release. */
  private bayOpen = false;
  private bayDoors = 0;
  private bayTimer = 0;
  private propSpin = 0;

  /**
   * In a match, craters inside a team's base or airfield (where vehicles start) fill back in
   * after a while, so a new spawn is never thrown off broken ground. `all`: every one there, now.
   */
  private clearSpawnCraters(all: boolean): void {
    const A = this.match?.arena;
    if (!A) return;
    const now = this.craters.clock, life = MATCH_RULES.spawnCraterLife;
    this.craters.removeWhere((c) => (all || now - (c.born ?? 0) > life) && A.inSpawnZone(c.x, c.z));
  }

  /** Rounds dent the ground and blasts at or near it dig craters, with earth thrown up round them. */
  private dig(events: CombatEvent[]): void {
    for (const e of events) {
      if (e.type === 'impact') {
        if (e.water || e.hit || e.wall || e.soft) continue;
        const cal = e.cal ?? 8;
        this.craters.dent(e.x, e.z, 0.2 + cal * 0.016, 0.02 + cal * 0.003);
        if (cal >= 10 || Math.random() < 0.5) this.combatView.groundHit(e.x, e.y, e.z, this.earthAt(e.x, e.z));
      } else if (e.type === 'explosion') {
        if (e.show) continue;
        // What another player's blast did to buildings comes from their game (Multiplayer), exact.
        if (!e.remote && this.nukes.left(e.x, e.z) === 1) this.buildings.blast(e.x, e.y, e.z, 1100 * e.size, 5 + 4.5 * e.size);
        if (this.nukes.left(e.x, e.z) === 1) this.trees.blast(e.x, e.y, e.z, 500 * e.size, 4 + 5 * e.size);
        const g = this.combat.surface(e.x, e.z, 0);
        if (g <= 0.05 || e.y - g > 1.5 + 2.5 * e.size) continue;
        const s = e.size;
        // Closer to the ground digs deeper; an airburst a few metres up only scorches and scoops.
        const near = 1 - Math.max(0, e.y - g) / (1.5 + 2.5 * s);
        this.craters.blast(e.x, e.z, 1.5 + 2.6 * s, (0.6 + 1.35 * s) * (0.35 + 0.65 * near), 0.95);
        this.cover.clear(e.x, e.z, 2.4 + 3.9 * s);
        this.combatView.groundBlast(e.x, g, e.z, s, this.rockAt(e.x, e.z), this.earthAt(e.x, e.z));
      }
    }
  }

  /** Felled trees: drawn down, with their dust and smoke; this game's own are passed on and kept. */
  private updateTrees(h: { pos: { x: number; z: number }; vel: { x: number; z: number }; destroyed: boolean }): void {
    // A tank or an IFV at speed pushes over the trees in front of it.
    const spec = this.aircraft;
    if (isGround(spec) && (spec.tracked || spec.admin) && !h.destroyed && this.mode === 'fly' && !this.paused) {
      const v = Math.hypot(h.vel.x, h.vel.z);
      if (v > 2.5 && this.nukes.left(h.pos.x, h.pos.z) === 1) this.trees.ram(h.pos.x, h.pos.z, h.vel.x / v, h.vel.z / v, spec.body.length / 2 + 1.2, spec.body.width / 2 + 0.3);
    }
    for (const e of this.trees.takeEvents()) {
      const t = e.tree;
      this.props.fellTree(t.key, t.x, t.z, e.dx, e.dz, true);
      if (Math.hypot(t.x - this.renderPos.x, t.z - this.renderPos.z) < 4000) this.combatView.treeDown(t.x, t.y, t.z, t.scale, t.conifer, e.dx, e.dz, e.blast);
    }
    const fresh = this.trees.fresh.splice(0);
    if (!fresh.length) return;
    // Online: to everyone else, as collapse ids. Offline: saved, so they stay down next time too.
    if (this.online) this.collapsedHere.push(...packIds(fresh));
    else this.saveFelledSoon();
  }

  /** Multiplayer is running: felled trees go to the others (set by multiplayer). */
  online = false;
  private feltKey: string | null;
  private feltTimer: ReturnType<typeof setTimeout> | null = null;

  private loadFelled(): void {
    if (!this.feltKey) return;
    try {
      const list = JSON.parse(localStorage.getItem(this.feltKey) ?? '[]');
      if (Array.isArray(list)) this.trees.restore(list.filter((k): k is string => typeof k === 'string'));
    } catch {
      // A broken save: start with every tree standing.
    }
  }

  private saveFelledSoon(): void {
    if (!this.feltKey || this.feltTimer) return;
    this.feltTimer = setTimeout(() => {
      this.feltTimer = null;
      try {
        // The most recent 40 000 are kept.
        localStorage.setItem(this.feltKey!, JSON.stringify([...this.trees.felled].slice(-40000)));
      } catch {
        // Storage full or blocked: they stay down for this visit only.
      }
    }, 3000);
  }

  private readonly earth = new THREE.Color();
  /** The colour of the earth under a point: its soil, darker and browner. */
  private earthAt(x: number, z: number): THREE.Color {
    const s = this.world.surfaceAt(x, z);
    return this.earth.setRGB(s.r, s.g, s.b).lerp(new THREE.Color(0.3, 0.23, 0.16), 0.65).multiplyScalar(0.85);
  }

  /** How stony the ground is: mountains and high ground throw rock, lowland soil throws clods. */
  private rockAt(x: number, z: number): number {
    const h = this.world.height(x, z);
    return THREE.MathUtils.smoothstep(h, 120, 500);
  }

  /** Clock, weather and wind: drive the sky, clouds, water and the flight model's air. */
  private updateWeather(dt: number, camY: number): void {
    const W = this.weather, h = this.sim.body, sky = this.sky;
    W.update(dt, this.world, h.pos.x, h.pos.z, h.tel.radarAlt);
    const cur = W.cur;
    this.env.wind_.x = W.windX;
    this.env.wind_.z = W.windZ;
    this.env.wind_.gust = cur.gust;
    this.env.turbulence = W.areaTurbulence;
    const cu = this.clouds.uniforms;
    cu.uCover.value = cur.cover;
    cu.uCloudBase.value = cur.cloudBase;
    cu.uCloudTop.value = cur.cloudBase + 380 + 900 * cur.cover;
    // The cloud field drifts with the wind (faster aloft).
    this.cloudDrift.x -= W.windX * 1.6 * dt;
    this.cloudDrift.y -= W.windZ * 1.6 * dt;
    cu.uCloudWind.value.copy(this.cloudDrift);
    sky.overcast = cur.overcast;
    sky.haze = cur.haze * (1 + 28 * this.clouds.inside(camY));
    sky.setTime(W.hour);
    sky.hemi.intensity += W.flash * 2.2;
    sky.sun.intensity *= 1 - 0.35 * cur.cover * (1 - cur.overcast);
    this.nukeView.shine(this.rig.world, dt);
    this.terrain.cloudShadow.value = this.nukeView.lit ? 0 : (1 - cur.overcast) * Math.min(1, cur.cover * 2.5);
    this.clouds.update(sky.daylight, sky.fog.density, cur.lightning > 0 ? cur.precip : 0, W.flash);
    this.water.setWind(W.windX, W.windZ, cur.chop * (0.7 + W.windSpeed / 14));
  }

  /** Jets: gear travel, afterburner, control surfaces. Ground: turret, gun, wheels. */
  private animateVehicle(dt: number): void {
    const b = this.sim.body, m = this.model;
    if (b instanceof Jet) {
      if (m.gear) {
        m.gear.visible = b.gearPos > 0.02;
        m.gear.scale.y = Math.max(0.05, b.gearPos);
      }
      const t = this.engine.timeUniform.value;
      for (const f of m.flames ?? []) {
        const on = b.afterburner ? 1 : Math.max(0, b.spool - 0.75) * 1.2;
        (f.material as THREE.MeshBasicMaterial).opacity = (b.afterburner ? 0.85 : 0.35) * on * (0.85 + 0.15 * Math.sin(t * 60));
        f.scale.set(1, 1, 0.5 + on * (b.afterburner ? 1.1 : 0.5));
      }
      for (const r of m.rudders ?? []) r.rotation.y = THREE.MathUtils.clamp(-b.cmd.wy, -0.3, 0.3);
      // Stabilators and flaperons follow the flight computer's pitch and roll demands.
      const pitchCmd = THREE.MathUtils.clamp(b.cmd.wx * 1.2, -0.35, 0.35), rollCmd = THREE.MathUtils.clamp(b.cmd.wz * 0.25, -0.35, 0.35);
      for (const e of m.elevons ?? []) {
        const u = e.userData as { side: number; roll: number; pitch: number };
        const want = -pitchCmd * u.pitch + rollCmd * u.side * u.roll;
        e.rotation.x += (want - e.rotation.x) * Math.min(1, dt * 12);
      }
      const mis = m.missiles, fired = mis.length - this.combat.missilesLeft;
      for (let i = 0; i < mis.length; i++) mis[i].visible = i >= fired;
      // Each bomb on its rack until its turn to go: `userData.kind` and `userData.n`, its place in that kind's release order.
      const stock = this.combat.bombStock, types = this.combat.loadout.bombs ?? [];
      (m.bombs ?? []).forEach((o, i) => {
        const u = o.userData as { kind?: string; n?: number };
        // A kind not aboard (what the nuclear bomb took the place of, or the bomb itself) hangs nowhere.
        const t = types.findIndex((b) => b.kind === u.kind), k = u.n ?? i;
        o.visible = t >= 0 && k >= types[t].count - (stock[t] ?? 0);
      });
      // Bomb bay doors: open on a bomb run and for a few seconds after a release.
      if (this.bayTimer > 0) this.bayTimer -= dt;
      const S = this.combat.bombSight;
      this.bayOpen = (S.on && S.run) || this.bayTimer > 0;
      this.bayDoors += ((this.bayOpen ? 1 : 0) - this.bayDoors) * Math.min(1, dt * 1.6);
      for (const d of m.bayDoors ?? []) d.rotation.z = (d.userData.side as number) * this.bayDoors * 1.45;
      // Propellers: the blades turn with the engines; at speed they fade into a disc.
      if (m.props) {
        const P = b.data.engine.prop;
        const spin = b.engine === 'running' ? 0.73 + 0.27 * b.spool : Math.max(0, b.spool) * 0.73;
        this.propSpin += (spin - this.propSpin) * Math.min(1, dt * 0.8);
        // Shown turning a little under 3 turns a second at full speed: faster only strobes on screen.
        const w = this.propSpin * 2 * Math.PI * Math.min(2.8, (P?.rpm ?? 1000) / 60);
        for (const p of m.props) {
          p.blades.rotation.z -= w * dt;
          (p.blur.material as THREE.MeshBasicMaterial).opacity = THREE.MathUtils.smoothstep(this.propSpin, 0.3, 0.9) * 0.32;
        }
      }
      // Rotary guns spin while their trigger is held (the gunship's: the one selected).
      if (m.gatlings?.length) {
        const c = this.combat, side = !!c.loadout.battery;
        const firing = this.combatInput.gun && !b.destroyed && (side ? c.battery.bears && (c.batteryAmmo[c.gunSel] ?? 0) > 0 : c.gunAmmo > 0);
        this.gatlingSpin += ((firing ? 60 : 0) - this.gatlingSpin) * Math.min(1, dt * (firing ? 8 : 1.5));
        for (const g of m.gatlings) if (!side || g.userData.gun === c.gunSel) g.rotation.z += this.gatlingSpin * dt;
      }
    } else if (b instanceof GroundVehicle) {
      if (m.turret) m.turret.rotation.y = -b.turretYaw;
      // The crew's eye turns with the turret.
      if (m.crewEye && m.crewLocal && m.turret) m.crewEye.copy(m.crewLocal).applyAxisAngle(UP, -b.turretYaw).add(m.turret.position);
      if (m.gun) m.gun.rotation.x = b.gunPitch;
      const run = b.data.running;
      m.wheels?.forEach((w, i) => {
        const s = b.wheels[i];
        if (!s) return;
        w.obj.position.y = w.y + (s.compression - run.stroke * 0.6);
        w.obj.rotation.x = -s.spin;
        if (w.steers) w.obj.rotation.y = -b.steer * w.steers * b.data.perf.turn * (Math.PI / 180) * 0.8;
      });
      if (b.afloat && b.engine === 'running') for (const s of m.screws ?? []) s.rotation.z -= dt * (b.throttle < 0 ? -1 : 1) * (3 + 20 * Math.abs(b.throttle));
      // Search radars turn while there is power.
      if (b.engine === 'running' && !b.destroyed) for (const s of m.spinners ?? []) s.rotation.y += dt * 2.6;
      // Rotary guns spin up while firing and run down after.
      if (m.gatlings?.length) {
        const firing = this.combatInput.gun && this.combat.gunAmmo > 0 && !b.destroyed;
        this.gatlingSpin += ((firing ? 60 : 0) - this.gatlingSpin) * Math.min(1, dt * (firing ? 8 : 1.5));
        for (const g of m.gatlings) g.rotation.z += this.gatlingSpin * dt;
      }
    }
  }

  /** Downwash, smoke, fire and precipitation, positioned from this frame's pose. */
  private updateEffects(simDt: number, dt: number): void {
    const h = this.sim.body, t = h.tel, m = this.model, d = this.aircraft;
    const q = this.tmpQ.set(this.renderQ.x, this.renderQ.y, this.renderQ.z, this.renderQ.w);
    const p = this.renderPos;
    const heli = isHeli(d) ? d : null;
    const hub = this.tmpV.set(0, heli ? heli.rotor.hubHeight : 0, 0).applyQuaternion(q);
    const hubX = p.x + hub.x, hubY = p.y + hub.y, hubZ = p.z + hub.z;
    const ex = this.tmpV.copy(m.exhaust).applyQuaternion(q);
    const exX = p.x + ex.x, exY = p.y + ex.y, exZ = p.z + ex.z;
    const gearY = heli ? Math.min(...heli.gear.points.map((g) => g[1])) : -h.restHeight;
    const groundY = t.surfaceKind === 1 ? 0 : p.y + gearY - t.radarAlt;
    this.dustTimer -= dt;
    if (this.dustTimer <= 0) {
      this.dustTimer = 0.5;
      const s = this.world.surfaceAt(p.x, p.z);
      this.dust.setRGB(s.r * 1.1, s.g * 1.0, s.b * 0.95).lerp(new THREE.Color(0.62, 0.55, 0.43), 0.45);
      if (this.weather.snowing) this.dust.lerp(new THREE.Color(0.95, 0.96, 1), 0.8);
    }
    const w = this.rig.world;
    if (dt > 0) {
      const k = Math.min(1, dt * 10);
      this.camVel.x += ((w.x - this.camPrev.x) / dt - this.camVel.x) * k;
      this.camVel.y += ((w.y - this.camPrev.y) / dt - this.camVel.y) * k;
      this.camVel.z += ((w.z - this.camPrev.z) / dt - this.camVel.z) * k;
    }
    this.camPrev.x = w.x; this.camPrev.y = w.y; this.camPrev.z = w.z;
    const W = this.weather;
    if (h instanceof GroundVehicle && h.wet > 0.12 && simDt > 0) this.effects.wake(this.foam, p.x, p.z, Math.sin(h.att.heading), -Math.cos(h.att.heading), h.vel.x, h.vel.z, [h.data.body.length / 2, h.data.body.width / 2], simDt);
    if (simDt > 0) this.effects.weld(this.workshop.weld, simDt);
    this.effects.update({
      dt: simDt,
      hubX, hubY, hubZ,
      rotorRadius: heli ? heli.rotor.diameter / 2 : h instanceof Jet && h.vtol > 0 ? 7 : 4,
      groundY,
      surface: t.surfaceKind,
      wash: heli && h.rotorOk ? Math.min(1.3, t.thrust / (t.mass * 9.81)) * Math.min(1, h.rotorN) : h instanceof Jet ? h.vtol : 0,
      dust: this.dust,
      exX, exY, exZ,
      velX: h.vel.x, velY: h.vel.y, velZ: h.vel.z,
      // A person leaves no smoke and does not blow up.
      health: this.foot.body ? 1 : h.health,
      destroyed: h.destroyed && !this.foot.body,
      windX: W.windX, windZ: W.windZ,
      precip: W.cur.precip,
      snow: W.snowing,
      camVX: Math.abs(this.camVel.x) > 400 ? 0 : this.camVel.x,
      camVY: Math.abs(this.camVel.y) > 400 ? 0 : this.camVel.y,
      camVZ: Math.abs(this.camVel.z) > 400 ? 0 : this.camVel.z,
      daylight: this.sky.daylight,
    });
  }

  /** The visual definition of the current aircraft (for audio). */
  get visual() {
    return AIRCRAFT_VISUAL[this.aircraft.id] ?? AIRCRAFT_VISUAL.medium;
  }

  /** Where the reticle sits on screen (normalised device y) for this vehicle and camera. */
  get aimNdcY(): number {
    if (this.rig.gunship) return this.rig.sensor ? 0 : this.sensorNdc.y;
    if (this.rig.foot || this.rig.drone) return 0;
    if (this.rig.freeAim) return this.rig.mode === 'cockpit' ? 0 : AIM_NDC_GROUND;
    // Jets: the guns are fixed, so the reticle sits where the nose points (from the cockpit too).
    if (this.rig.bodyChase && this.rig.mode !== 'orbit') return this.boresightY;
    return AIM_NDC_Y[this.rig.mode];
  }

  /** Where the reticle sits across the screen: the nose's line for a jet (the chase camera does not roll with it), else the centre. */
  get aimNdcX(): number {
    if (this.rig.gunship) return this.rig.sensor ? 0 : this.sensorNdc.x;
    return this.rig.bodyChase && this.rig.mode !== 'orbit' && !this.rig.freeAim ? this.boresightX : 0;
  }

  /** Autoland: the nearest runway or strip (the team's own in a match), or give up if there is none in reach. */
  private findRunway(j: Jet): void {
    let list = this.world.airfieldsNear(j.pos.x, j.pos.z, 60000);
    if (this.match) list = list.filter((a) => a.team === undefined || a.team === this.team);
    let best = null as (typeof list)[number] | null, bestD = Infinity;
    for (const a of list) {
      // Distance to the runway itself, end to end, not to its middle.
      const [u, v] = toLocal(a.x, a.z, a.heading, j.pos.x, j.pos.z);
      const d = Math.hypot(Math.max(0, Math.abs(u) - a.length / 2), v);
      if (d < bestD) {
        bestD = d;
        best = a;
      }
    }
    if (best) j.autoland.runway = best;
    else j.autoland.disengage();
  }

  /** The anti-aircraft truck's radar has an aircraft. */
  radarLock = false;

  /** Rocket artillery: open the fire map (the fire buttons do this). */
  onArtyMap: ((kind: 'rocket' | 'heavy') => void) | null = null;
  private artyButton = false;
  /** Rocket artillery: the launcher is on the target's bearing and raised (rounds may leave). */
  artyLaid = false;

  /**
   * Rocket artillery: swing the launcher onto the picked point's bearing and raise it
   * (higher for the farther shots), or bring it down to rest over the cab with nothing picked.
   */
  private layLauncher(h: GroundVehicle, b: { x: number; z: number; dx: number; dy: number; dz: number }, tolDeg: number): void {
    const c = this.combat, aim = c.artyAim;
    this.barrelMark.on = false;
    this.radarLock = false;
    if (!aim || h.destroyed) {
      // Stowed: along the hull, flat.
      h.aimDir = this.aimDir.set(Math.sin(h.att.heading), 0, -Math.cos(h.att.heading));
      this.combatInput.artyLaid = this.artyLaid = false;
      return;
    }
    const dx = aim.x - h.pos.x, dz = aim.z - h.pos.z, dist = Math.hypot(dx, dz) || 1;
    // Raised to the angle the round climbs at, a few degrees over, so it leaves along its arc.
    const A = c.loadout.artillery!;
    const elev = Math.atan((aim.heavy ? A.heavy : A.rocket).loft) + 4 * (Math.PI / 180) * (1 - 0.5 * Math.min(1, dist / A.rocket.maxRange));
    h.aimDir = this.aimDir.set((dx / dist) * Math.cos(elev), Math.sin(elev), (dz / dist) * Math.cos(elev));
    const dot = b.dx * this.aimDir.x + b.dy * this.aimDir.y + b.dz * this.aimDir.z;
    this.combatInput.artyLaid = this.artyLaid = dot > Math.cos((tolDeg * Math.PI) / 180);
  }

  /** What the jet and ground-vehicle interiors show: controls, weapons, locks, radar contacts. */
  private vehicleFeed(): VehicleFeed | undefined {
    const b = this.sim.body, c = this.combat, L = c.loadout;
    const common = {
      missiles: c.missilesLeft, missilesMax: L.missile?.rails.length ?? 0,
      lock: c.lock.locked || this.radarLock, locking: c.lock.locked ? 1 : c.lock.progress, threat: c.incoming > 0 || c.samLocking,
    };
    if (b instanceof Jet && L.battery) {
      // The gunship: its battery, the sight line in body axes, the orbit and the countermeasures.
      const q = this.tmpQ.set(this.renderQ.x, this.renderQ.y, this.renderQ.z, this.renderQ.w).invert();
      const sd = this.tmpV.copy(this.rig.sensorDir).applyQuaternion(q);
      const o = b.orbit;
      return {
        ...common, throttle: b.throttle, gearPos: b.gearPos, gearDown: b.gearDown, yaw: b.cmd.wy, aoa: b.alpha, mach: b.mach,
        guns: L.battery.map((g, i) => ({ name: g.name, short: g.short, rounds: c.batteryAmmo[i] ?? 0, max: g.ammo })),
        gunSel: c.gunSel, bears: c.battery.bears, tof: c.battery.tof, range: c.aim.dist,
        sightAz: Math.atan2(-sd.z, -sd.x), sightEl: Math.atan2(sd.y, Math.hypot(sd.x, sd.z)),
        orbit: o.phase, orbitR: o.radius, orbitDx: b.pos.x - o.cx, orbitDz: b.pos.z - o.cz, orbitText: o.engaged ? o.status : undefined,
        flares: c.flaresLeft, flaresMax: L.flares, chaff: c.chaffLeft, chaffMax: L.chaff ?? 0, autoSalvos: c.autoSalvos,
        props: b.engine === 'running' ? 0.73 + 0.27 * b.spool : b.spool * 0.73, power: b.spool * (0.25 + 0.75 * b.throttle),
      };
    }
    if (b instanceof Jet) {
      return {
        ...common, throttle: b.throttle, afterburner: b.afterburner, gearPos: b.gearPos, gearDown: b.gearDown, airbrake: b.airbrakeOut,
        yaw: b.cmd.wy, aoa: b.alpha, mach: b.mach, bombs: c.bombsTotal, bombsMax: bombCount(L), rounds: c.gunAmmo,
        bombStock: c.bombStock, bombTypes: L.bombs, bombType: c.bombType, bombRun: c.bombSight.on && c.bombSight.run, bayOpen: this.bayOpen, flares: c.flaresLeft,
      };
    }
    if (b instanceof GroundVehicle) {
      const C = L.cannon;
      const contacts: { x: number; y: number; z: number }[] = [];
      for (const q of c.pilots) if (q.alive && q.air) contacts.push({ x: q.x, y: q.y, z: q.z });
      return {
        ...common, throttle: b.throttle, turretYaw: b.turretYaw, gunPitch: b.gunPitch, steer: b.steer,
        ammo: C ? C.shells[c.shell].name : L.gun?.name ?? L.missile?.name ?? '',
        rounds: C ? c.shellsLeft[c.shell] : L.gun ? c.gunAmmo : c.missilesLeft,
        reload: C ? c.reloading / C.reload : 0,
        contacts,
      };
    }
    return undefined;
  }

  /** An aircraft within 6° of the sight line and 4 km, nearest the line first. */
  /** The radar's lead for the gun this frame (see CombatInput.lead). */
  private readonly leadDir = { dx: 0, dy: 0, dz: -1 };

  /** The anti-aircraft radar: the aircraft nearest the sight line, within 10° of it and 3 km. */
  private radarTrack(ray: { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }, b: { x: number; y: number; z: number }) {
    let best: { x: number; y: number; z: number; vx: number; vy: number; vz: number } | null = null, bestDot = Math.cos((10 * Math.PI) / 180);
    // Aircraft, and other players' drones.
    const uavs = this.combat.missiles.filter((m) => m.alive && m.theirs?.foe).map((m) => ({ x: m.x, y: m.y, z: m.z, vx: m.dx * m.speed, vy: m.dy * m.speed, vz: m.dz * m.speed }));
    for (const q of [...this.combat.pilots.filter((o) => o.alive && o.air), ...uavs]) {
      const dx = q.x - ray.ox, dy = q.y - ray.oy, dz = q.z - ray.oz, d = Math.hypot(dx, dy, dz);
      if (d < 20 || Math.hypot(q.x - b.x, q.y - b.y, q.z - b.z) > 3000) continue;
      const dot = (dx * ray.dx + dy * ray.dy + dz * ray.dz) / d;
      if (dot > bestDot) {
        bestDot = dot;
        best = q;
      }
    }
    return best;
  }

  /** Jets: the nose's line on screen, this frame. */
  private boresightY = 0.3;
  private boresightX = 0;
  /** Ground vehicles: where the gun actually points (world), for the marker beside the reticle. */
  readonly barrelMark = { x: 0, y: 0, z: 0, on: false };

  /** What kind of vehicle is in use. */
  get kind() {
    return kindOf(this.aircraft);
  }

  /** The battlefield has an edge: ten seconds outside it and the vehicle is lost. */
  private checkBounds(dt: number): void {
    const A = this.world.arena, h = this.sim.body;
    if (!A || h.destroyed || this.foot.riding) {
      this.outside = 0;
      this.ran = false;
      return;
    }
    const lim = isGround(this.aircraft) || isFoot(this.aircraft) ? A.half + 300 : isHeavyAircraft(this.aircraft) ? A.heavyAirHalf : A.airHalf;
    const out = Math.max(Math.abs(h.pos.x), Math.abs(h.pos.z)) > lim;
    // Running from a nuclear bomb, an aircraft may go as far as it likes.
    const run = this.fleeing && !h.tel.onGround && !isGround(this.aircraft) && !isFoot(this.aircraft);
    this.ran = out && (run || this.ran);
    const back = this.ran && h.vel.x * h.pos.x + h.vel.z * h.pos.z < 0;
    this.outside = !out || run ? 0 : back ? this.outside : this.outside + dt;
    if (this.outside > this.outLimit) h.takeHit(10, 'Left the battlefield');
  }

  /** It left the battlefield to get away from a nuclear bomb, and is not back yet. */
  private ran = false;
  /** Seconds outside before it is lost. */
  get outLimit(): number {
    return this.ran ? BACK_IN : OUT_OF_BOUNDS;
  }

  // ---- The nuclear bomb ----------------------------------------------------------------

  /** One is on its way down, or its shock is still running out toward this aircraft. */
  get fleeing(): boolean {
    return !!this.nukes.bomb || this.nukes.blasts.some((b) => !b.met && b.t < 100);
  }

  /** Close to where a team starts: no crater is dug there. */
  private nearStart(x: number, z: number): boolean {
    const A = this.world.arena, R = NUKE.crater.r * NUKE.crater.edge;
    if (!A) return false;
    for (let k = 0; k < 12; k++) if (A.inSpawnZone(x + Math.sin(k * 0.5236) * R, z + Math.cos(k * 0.5236) * R) || A.inSpawnZone(x + Math.sin(k * 0.5236) * R * 0.5, z + Math.cos(k * 0.5236) * R * 0.5)) return true;
    return A.inSpawnZone(x, z);
  }

  private roundOver = false;

  private updateNuke(dt: number): void {
    const N = this.nukes, over = !!this.match?.state.ended;
    N.match = !!this.match;
    // A new round is fought over a whole country again.
    if (this.roundOver && !over) N.clear();
    this.roundOver = over;
    N.update(dt, this.rig.world);
    this.nukeEvents = N.takeEvents();
  }

  /** The shock has crossed the ground between `from` and `to` metres from the burst: nothing standing there lives. */
  private nukeSweep(b: NukeBlast, from: number, to: number): void {
    const at = (x: number, y: number, z: number) => Math.hypot(x - b.x, y - b.y, z - b.z);
    const hit = (d: number) => d <= to && (d > from || from <= NUKE.fireball) && d <= NUKE.kill;
    const h = this.sim.body;
    if (!b.met) {
      const r = at(h.pos.x, h.pos.y, h.pos.z);
      if (this.life < b.t || r > NUKE.reach) b.met = r > NUKE.reach ? b.shock > r : true;
      else if (r <= to && this.mode === 'fly' && !h.destroyed) {
        b.met = true;
        this.rig.kick(r < NUKE.kill ? 1.6 : 1.2);
        if (this.spared(b)) return this.nukeRuin(b, from, hit, at);
        const s = shockAt(r);
        // Thrown outward and tumbled, hard enough that it has to be flown out of.
        const k = s.push / Math.max(1, r);
        h.vel.x += (h.pos.x - b.x) * k;
        h.vel.z += (h.pos.z - b.z) * k;
        h.vel.y += s.push * 0.35;
        if (!h.tel.onGround) {
          h.omega.x += (Math.random() - 0.5) * s.push * 0.02;
          h.omega.z += (Math.random() - 0.5) * s.push * 0.03;
        }
        this.onNukeHit?.(b, s.harm);
        if (s.harm > 0 && !this.foot.riding) h.takeHit(s.harm, r < NUKE.fireball ? 'Vaporised by a nuclear blast' : 'Killed by a nuclear blast', s.harm > 1 ? 1 : 0);
      }
    }
    this.nukeRuin(b, from, hit, at);
  }

  /** Where players cannot hurt each other, somebody else's nuclear bomb shakes this one and no more. */
  spared(b: { mine: boolean }): boolean {
    return !b.mine && !!this.open && !this.open.pvp;
  }

  /** What the shock does to everything else that lives or stands there. */
  private nukeRuin(b: NukeBlast, from: number, hit: (d: number) => boolean, at: (x: number, y: number, z: number) => number): void {
    if (from >= NUKE.kill) return;
    for (const q of [...this.squads.squads]) for (let k = 0; k < q.soldiers.length; k++) {
      const m = q.soldiers[k];
      if (hit(at(m.x, m.y, m.z))) this.squads.kill(q, k, b.x, b.z, 3);
    }
    // In a match, what stands at the compounds is everyone's: each game brings its own down.
    for (const c of this.combat.compounds.values()) if (!c.destroyed && hit(at(c.site.x, c.site.y, c.site.z))) this.combat.destroyCompound(c, this.online || !b.mine);
    if (!this.spared(b)) for (const p of this.foot.parked) if (!p.sim.body.destroyed && hit(at(p.sim.body.pos.x, p.sim.body.pos.y, p.sim.body.pos.z))) p.sim.body.takeHit(3, 'Killed by a nuclear blast', 1);
  }

  /** The shock of a burst reached this player (set by Multiplayer: whose bomb it was decides who gets the credit). */
  onNukeHit: ((b: NukeBlast, harm: number) => void) | null = null;

  /** Remember the helipad the aircraft is resting on, for respawning. */
  private trackPad(dt: number): void {
    const h = this.sim.body;
    if (this.kind !== 'heli') return;
    if (h.tel.onGround && h.tel.surfaceKind === 3 && h.vel.len() < 0.3 && !h.destroyed) {
      this.padTimer += dt;
      if (this.padTimer > 1.5) {
        this.lastPad = { x: h.pos.x, z: h.pos.z, y: h.pos.y - h.restHeight, heading: h.att.heading, name: 'Last helipad', kind: 'pad' };
        this.padTimer = -1e9; // once per landing
      }
    } else if (!h.tel.onGround) this.padTimer = 0;
  }

  private handleAction(a: Action): void {
    if (this.mode === 'fly' && !this.paused && this.foot.key(a)) return;
    if (a === 'cameraNext' && this.mode === 'fly') {
      if (this.rig.drone) return;
      if (this.sim.body.destroyed && this.rig.foot) return;
      this.rig.next();
      if (this.rig.freeAim && !this.rig.foot) this.rig.reset();
    }
    else if (a === 'landingLight') this.landingLightOn = !this.landingLightOn;
    else if (a === 'nightVision' && this.rig.sensor) this.engine.sensor.cycle();
    else if (a === 'nightVision') this.engine.nightVision.toggle();
    else if (a === 'respawn' && this.mode === 'fly') this.respawn();
    else if (a === 'fireMissile') this.fireMissile();
    else if (a === 'flares') this.releaseFlares();
    else if (a === 'dropBomb') this.bombQueued = true;
    else if (a === 'switchAmmo') this.switchQueued = true;
    else if (a === 'troops' && (!this.match || this.squadMatch) && this.mode === 'fly' && !this.paused) this.transport.press();
    else if (a === 'zoom' && this.rig.gunship && this.mode === 'fly') {
      // From outside or the flight deck, zoom goes to the sensor; there it steps the field of view.
      if (this.rig.sensor) this.rig.zoomSensor(1);
      else {
        this.rig.mode = 'cockpit';
        this.rig.sight = true;
        this.rig.reset();
      }
    } else if (a === 'zoom' && this.rig.freeAim) {
      // From the crew station, zoom goes to the sight; in the sight it changes magnification.
      if (this.rig.inside) this.rig.sight = true;
      else this.rig.sightFov = this.rig.sightFov > 12 ? 8 : 22;
    }
    this.onAction?.(a);
  }

  private drawDebug(): void {
    const t = this.sim.body.tel, h = this.sim.body, r = this.engine.renderer.info.render;
    this.hud.textContent = [
      `SEED ${seedToString(this.world.seed)}  ${this.ready ? '' : 'GENERATING…'}`,
      `${this.aircraft.name}  ENG ${h.engine}  NR ${(t.rotorRpm * 100).toFixed(0)}%  TQ ${(t.torque * 100).toFixed(0)}%  mass ${t.mass.toFixed(0)}`,
      `IAS ${(t.airspeed / KTS).toFixed(0)} kt  ALT ${t.baroAlt.toFixed(0)}  RAD ${t.radarAlt.toFixed(1)}  VS ${t.verticalSpeed.toFixed(1)}  HDG ${(t.heading * RAD).toFixed(0)}`,
      `${(1000 / this.frameMs).toFixed(0)} fps  cpu ${this.cpuMs.toFixed(1)} ms  nodes ${this.terrain.stats.shown}  tris ${(r.triangles / 1000).toFixed(0)}k  calls ${r.calls}  cells ${this.props.stats.structureCells}/${this.props.stats.forestCells}`,
    ].join('\n');
  }

  /** Points of interest near the aircraft, for tests and screenshots. */
  debugTargets(): { city?: { x: number; z: number; r: number }; town?: { x: number; z: number; r: number }; bridge?: { x: number; z: number; y: number; heading: number; span: number } } {
    const p = this.sim.body.pos;
    const near = this.world.settlements.within(p.x, p.z, 40000).sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z));
    const pick = (kind: number) => {
      const s = near.find((q) => q.kind === kind);
      return s ? { x: s.x, z: s.z, r: s.radius } : undefined;
    };
    let bridge: { x: number; z: number; y: number; heading: number; span: number } | undefined;
    for (const road of this.world.roads.inRect(p.x - 20000, p.z - 20000, p.x + 20000, p.z + 20000)) {
      for (const [a, b] of road.bridges) {
        const span = road.points[b].s - road.points[a].s;
        if (!bridge || span > bridge.span) {
          const m = road.points[Math.floor((a + b) / 2)];
          bridge = { x: m.x, z: m.z, y: m.y, heading: (Math.atan2(-m.nz, m.nx) * 180) / Math.PI, span };
        }
      }
    }
    return { city: pick(3), town: pick(2), bridge };
  }

  /** The nearest compound still standing, for tests and screenshots. */
  debugCompound(): { x: number; y: number; z: number; half: number; name: string } | undefined {
    const p = this.sim.body.pos;
    const live = [...this.combat.compounds.values()].filter((c) => !c.destroyed);
    live.sort((a, b) => Math.hypot(a.site.x - p.x, a.site.z - p.z) - Math.hypot(b.site.x - p.x, b.site.z - p.z));
    const s = live[0]?.site;
    return s && { x: s.x, y: s.y, z: s.z, half: s.half, name: s.name };
  }

  /** Teleport for tests and screenshots: hover at a world position and altitude above ground. */
  setPose(x: number, z: number, altitude: number, headingDeg = 0, speed = 0): void {
    this.spawn(this.aircraft, { x, z, heading: headingDeg / RAD }, altitude, speed);
  }
}

/** A length scale for camera distances: rotor radius for helicopters, half the length otherwise. */
export function sizeOf(spec: VehicleSpec): number {
  return isFoot(spec) ? 0.6 : isHeli(spec) ? spec.rotor.diameter / 2 : isJet(spec) ? spec.body.length * 0.55 : spec.body.length * 0.6;
}
