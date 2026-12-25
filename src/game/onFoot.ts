import { AimKey } from './aimKey';
import * as THREE from 'three';
import { isGround, isHeli, kindOf, VEHICLES, type FormKind, type VehicleSpec } from '../data/vehicles';
import type { FootView } from '../render/cameras';
import { HandsView } from '../render/handsView';
import type { VehicleModel } from '../render/vehicleModels';
import type { Simulation } from '../sim/simulation';
import { Soldier } from '../sim/soldier';
import { inYard } from './holds';
import type { SphereContact } from '../sim/types';
import { newSolidHit } from './colliders';
import type { Game, SpawnPoint } from './game';
import type { Hands } from './hands';
import type { Squad } from './squads';
import { roleOf } from '../render/soldierModel';

/** Getting in and out of vehicles, m and s. */
export const SEATS = {
  /** From the side of a hull to someone who can climb in. */
  reach: 2.6,
  /** On a pad, by a motor pool or on an apron: a vehicle can be asked for this far from it. */
  depot: 34,
  /** The vehicle must be slower than this to step out of. */
  slow: 2.5,
  /** How many empty vehicles stay where they were left. */
  most: 3,
  /** An empty vehicle is worked out this long after it is left, then stands still. */
  settle: 25,
  /** Near a team mate's vehicle: climbing in from this far beyond its hull. */
  ride: 3.4,
};

/** What the vehicle someone falls back on is, by kind. */
const USUAL: Record<FormKind, string> = { heli: 'medium', jet: 'f16', ground: 'humvee' };

/** A vehicle left empty (outside matches): it waits as it was. */
export interface Parked {
  data: VehicleSpec;
  sim: Simulation;
  model: VehicleModel;
  /** Weapons, and the soldiers still sitting in it. */
  arms: unknown;
  aboard: Squad[];
  age: number;
}

/** Someone else's vehicle that can be ridden in: one on this player's side. */
export interface Lift {
  id: number;
  name: string;
  vehicle: string;
}

export type Offer = { kind: 'parked'; at: Parked; text: string } | { kind: 'depot'; data: VehicleSpec; at: SpawnPoint; text: string } | { kind: 'ride'; lift: Lift; text: string };

/**
 * The player as a soldier: the view from the eyes with a weapon in it, what the keys mean on
 * foot, getting in and out of vehicles, and the empty ones left standing about.
 */
export class OnFoot {
  readonly view: HandsView;
  /** Sights up, 0 to 1. */
  aim = 0;
  /** What the get-in key does now, or null. */
  offer: Offer | null = null;
  readonly parked: Parked[] = [];
  /** Riding in a team mate's vehicle (its player's id), or 0. */
  riding = 0;
  /** Vehicles others can carry this player in, right now (set by Multiplayer). */
  lift: (() => Lift | null) | null = null;
  board: ((l: Lift) => void) | null = null;
  leave: (() => string | null) | null = null;
  /** Something to tell the player. */
  say: ((text: string, tone: 'info' | 'warn') => void) | null = null;
  /** The vehicle last used of each kind, and the one this soldier got out of. */
  readonly last: Partial<Record<FormKind, string>> = {};
  /** The soldier last played: who gets out of a vehicle. */
  as = 'rifleman';
  from: { data: VehicleSpec; pad: SpawnPoint } | null = null;
  private kit: { hands: Hands | null; health: number } | null = null;
  private readonly aimKey = new AimKey();
  private reload = false;
  private frag = false;
  private smoke = false;
  private arm: number | undefined;
  private trigger = false;
  private look = 0;
  private offerIn = 0;
  private restIn = 0;
  private deadFor = -1;
  private breath = 0;
  private driftX = 0;
  private driftY = 0;
  private lastYaw = 0;
  private lastPitch = 0;
  private readonly hit = newSolidHit();
  private readonly touch: SphereContact = { depth: 0, nx: 0, ny: 1, nz: 0 };
  private readonly cam: FootView;

  constructor(private g: Game) {
    this.view = new HandsView(g.engine);
    this.cam = { eyeY: 0, swayX: 0, swayY: 0, aim: 0, fov: 40, rush: 0, down: false, ride: null, clear: (x, y, z, dx, dy, dz) => this.clear(x, y, z, dx, dy, dz) };
  }

  /** The soldier being played, or null in a vehicle. */
  get body(): Soldier | null {
    // The first flight is still being made when a new game starts.
    const b = (this.g.sim as Simulation | undefined)?.body;
    return b instanceof Soldier ? b : null;
  }

  /** How much of a move from a point can be made before a wall, with a hand's breadth to spare. */
  private clear(x: number, y: number, z: number, dx: number, dy: number, dz: number): number {
    const l = Math.hypot(dx, dy, dz);
    if (l < 1e-4) return 1;
    const k = (l + 0.22) / l;
    let t = 1;
    if (this.g.env.colliders.segment(x, y, z, x + dx * k, y + dy * k, z + dz * k, this.hit)) t = Math.max(0, (Math.hypot(this.hit.x - x, this.hit.y - y, this.hit.z - z) - 0.22) / l);
    // Hulls are not in that test (rounds have their own): feel along the way for one.
    for (let s = 0.12; s < t * l; s += 0.12) {
      const u = s / l;
      if (this.g.env.colliders.sphere(x + dx * u, y + dy * u, z + dz * u, 0.14, this.touch)) return Math.max(0, (s - 0.12) / l);
    }
    return t;
  }

  /** A fresh start: nothing carried over from before. */
  forget(): void {
    this.from = null;
    this.kit = null;
    this.stay();
  }

  /** In player `id`'s vehicle from now on: `aboard` keeps the place. */
  ride(id: number): void {
    this.riding = id;
    this.aim = 0;
    this.aimKey.clear();
    this.offer = null;
  }

  /** Where that vehicle is this frame, and how big. */
  aboard(at: { x: number; y: number; z: number; vx: number; vy: number; vz: number }, size: number): void {
    const b = this.body;
    if (!b) return;
    b.carried = { x: at.x, y: at.y, z: at.z, vx: at.vx, vy: at.vy, vz: at.vz };
    this.cam.ride = { x: at.x, y: at.y, z: at.z, size };
  }

  /** No longer riding: they are where they are. */
  stay(): void {
    this.riding = 0;
    this.cam.ride = null;
    if (this.body) this.body.carried = null;
  }

  /** Out of someone else's vehicle, on to the ground beside it or on to a rope under it. */
  alight(at: { x: number; y: number; z: number; heading?: number }, roped: boolean): void {
    const b = this.body;
    this.stay();
    if (!b) return;
    b.pos.set(at.x, at.y + b.restHeight, at.z);
    b.vel.set(0, 0, 0);
    b.roped = roped;
    this.g.rig.snapTo();
  }

  /** The vehicle in use has changed. */
  changed(): void {
    this.aim = 0;
    this.aimKey.clear();
    this.offer = null;
    this.offerIn = 0;
    this.deadFor = -1;
    this.reload = this.trigger = this.frag = this.smoke = false;
    this.arm = undefined;
    this.g.rig.foot = this.body ? this.cam : null;
    if (!this.body) this.view.hide();
    else this.look = Math.random();
    const d = this.g.aircraft, k = kindOf(d);
    if (k !== 'foot') this.last[k] = d.id;
    else this.as = d.id;
  }

  /** A key that means something else on foot. True when it has been dealt with. */
  key(a: string): boolean {
    const b = this.body;
    if (a === 'getInOut') {
      this.use();
      return true;
    }
    if (!b) return false;
    // Shift, to run, puts the sights down.
    if (a === 'collectiveDown') this.aimKey.drop();
    if (a === 'yawLeft') this.aimKey.press();
    else if (a === 'respawn' && !b.destroyed) this.reload = true;
    else if (a === 'formHeli') this.arm = 0;
    else if (a === 'formJet') this.arm = 1;
    else if (a === 'formGround') this.arm = 2;
    else if (a === 'switchAmmo') this.arm = -1;
    else if (a === 'fireMissile') this.frag = true;
    else if (a === 'flares') this.smoke = true;
    else if (a === 'landingLight' || a === 'zoom' || a === 'dropBomb' || a === 'troops') return true;
    else return false;
    return true;
  }

  /** Before the body moves: where it looks and whether the sights are up. */
  before(dt: number): void {
    const b = this.body, g = this.g;
    if (!b) return;
    if (b.destroyed) this.aimKey.clear();
    // Another hand on the right button takes over from the key.
    if (g.missileHeld) this.aimKey.drop();
    const H = g.combat.hands, up = this.aimKey.update(dt, g.sim.actions.isHeld('yawLeft')) || g.missileHeld;
    b.lookYaw = g.rig.aimYaw;
    b.lookPitch = g.rig.aimPitch;
    const busy = !H || H.reloading > 0 || H.drawing > 0.12;
    b.aiming = (up || g.gunHeld || g.sim.actions.isHeld('fireGun')) && !b.destroyed;
    const want = up && !busy && !b.destroyed && !b.roped && !b.swimming && !this.riding ? 1 : 0;
    // A machine gun takes twice as long to get to the shoulder as a pistol to the eye.
    const raise = H?.arm.raise ?? 0.17;
    this.aim += Math.max(-dt / (raise * 0.75), Math.min(dt / raise, want - this.aim));
    this.drift(dt, b, H);
  }

  /** Sights up, the aim wanders with the soldier's breathing: less on one knee, more out of breath. */
  private drift(dt: number, b: Soldier, H: Hands | null): void {
    this.breath += dt * (1 + 0.8 * (1 - b.stamina));
    const t = this.breath, k = this.g.reducedMotion || b.destroyed ? 0 : (H?.arm.wander ?? 0) * this.aim * (1 - 0.65 * b.kneel) * (1 + 1.6 * (1 - b.stamina));
    const x = k * (Math.sin(t * 0.83) * 0.7 + Math.sin(t * 1.91 + 1) * 0.3), y = k * (Math.sin(t * 1.57) * 0.8 + Math.sin(t * 0.61 + 2) * 0.35);
    this.g.rig.nudge(x - this.driftX, y - this.driftY);
    this.driftX = x;
    this.driftY = y;
  }

  /** For the camera, once the body has moved. */
  camera(dt: number, y: number): void {
    const b = this.body, c = this.cam, H = this.g.combat.hands;
    if (!b) return;
    // The body's height as drawn (between steps), with the feet at rest: bobbing goes on the eyes.
    const speed = Math.hypot(b.vel.x, b.vel.z), still = this.g.reducedMotion;
    const walk = still || !b.tel.onGround ? 0 : Math.min(1, speed / 3.6) * (1 - 0.8 * this.aim);
    c.eyeY = b.destroyed ? y - 0.35 : y - b.restHeight + (b.eye - b.feet);
    c.swayX = Math.sin(b.gait) * 0.022 * walk;
    c.swayY = -Math.abs(Math.cos(b.gait)) * 0.026 * walk;
    c.aim = this.aim * this.aim * (3 - 2 * this.aim);
    c.fov = H?.arm.fov ?? 40;
    c.rush += ((b.sprinting && !still ? 1 : 0) - c.rush) * Math.min(1, dt * 6);
    c.down = b.destroyed;
    if (b.destroyed) {
      if (this.deadFor < 0) {
        this.deadFor = 0;
        this.g.rig.mode = 'chase';
      }
      this.deadFor += dt;
    }
  }

  /** What the hands are told to do this frame, for combat. */
  input(i: { gun: boolean; pull?: boolean; aimed?: boolean; reload?: boolean; arm?: number; frag?: boolean; smoke?: boolean }, live: boolean): void {
    const b = this.body!, down = i.gun && !b.roped && !b.swimming && !this.riding;
    i.gun = down;
    i.pull = down && !this.trigger;
    this.trigger = down;
    i.aimed = this.aim > 0.6;
    i.reload = live && this.reload;
    i.arm = live ? this.arm : undefined;
    const free = live && !b.roped && !b.swimming && !this.riding;
    i.frag = free && this.frag;
    i.smoke = free && this.smoke;
    if (live) {
      this.reload = this.frag = this.smoke = false;
      this.arm = undefined;
    }
  }

  /** After the shooting: the weapon in view, the figure others see, and what stands nearby. */
  after(dt: number, live: boolean): void {
    const g = this.g, b = this.body, H = g.combat.hands, r = g.rig;
    this.standing(live ? dt : 0);
    if (!b || !H) return;
    if (H.kickUp > 0) {
      r.recoil(H.kickUp * (b.kneel > 0.5 ? 0.7 : 1), H.kickSide);
      H.kickUp = H.kickSide = 0;
    }
    const eyes = r.shoulder < 0.1 && !b.destroyed && g.mode === 'fly' && !this.riding;
    const w = r.world, yaw = r.aimYaw, cp = Math.cos(r.aimPitch);
    const clear = this.clear(w.x, w.y, w.z, Math.sin(yaw) * cp, Math.sin(r.aimPitch), -Math.cos(yaw) * cp);
    this.view.update({
      dt: live ? dt : 0, hands: H, show: eyes, aim: this.aim, speed: b.tel.onGround ? Math.hypot(b.vel.x, b.vel.z) : 0, gait: b.gait, loose: !b.tel.onGround,
      sprinting: b.sprinting, turnX: yaw - this.lastYaw, turnY: r.aimPitch - this.lastPitch, clear, still: g.reducedMotion,
    });
    this.lastYaw = yaw;
    this.lastPitch = r.aimPitch;
    if (g.mode === 'fly' && !this.riding && r.shoulder > 0.3) {
      g.squadView.people.push({
        x: g.renderPos.x, y: g.renderPos.y - b.restHeight, z: g.renderPos.z, heading: yaw, pitch: r.aimPitch, phase: b.gait, speed: b.tel.onGround ? Math.hypot(b.vel.x, b.vel.z) : 0,
        kneel: b.kneel, aim: b.sprinting ? 0 : 1, roped: b.roped, dead: this.deadFor, team: g.team, look: this.look, arm: H.arm.look, role: roleOf(g.aircraft.id),
      });
    }
    if (!live || b.destroyed || this.riding) return;
    // Fresh magazines wherever this side holds the ground.
    this.restIn -= dt;
    if (!H.full && Math.hypot(b.vel.x, b.vel.z) < 1 && this.restIn <= 0) {
      this.restIn = 0.25;
      if (this.held(b.pos.x, b.pos.z)) g.combat.rearm(0.25, 1, 1, 1);
    }
    this.offerIn -= dt;
    if (this.offerIn <= 0) {
      this.offerIn = 0.15;
      this.offer = this.find(b);
    }
  }

  /** Ground this side has taken: a held compound, or a zone in a match. */
  held(x: number, z: number): boolean {
    const g = this.g, m = g.match;
    if (m) return m.zoneList().some((q, i) => m.state.owners[i] === g.team && Math.hypot(q.x - x, q.z - z) < q.r);
    for (const c of g.combat.compounds.values()) if (c.held && inYard(c, x, z)) return true;
    return false;
  }

  /** From a hull's side to a point. */
  private gap(p: Parked, x: number, z: number): number {
    const b = p.sim.body, s = p.data.body, h = b.att.heading, dx = x - b.pos.x, dz = z - b.pos.z;
    const lx = dx * Math.cos(h) + dz * Math.sin(h), lz = -dx * Math.sin(h) + dz * Math.cos(h);
    return Math.hypot(Math.max(0, Math.abs(lx) - s.width / 2), Math.max(0, Math.abs(lz) - s.length / 2));
  }

  /** What there is to get into here. */
  private find(b: Soldier): Offer | null {
    const g = this.g, x = b.pos.x, z = b.pos.z;
    let best: Parked | null = null, d = SEATS.reach;
    for (const p of this.parked) {
      const e = Math.abs(p.sim.body.pos.y - b.pos.y) < 5 && !p.sim.body.destroyed ? this.gap(p, x, z) : Infinity;
      if (e < d) {
        best = p;
        d = e;
      }
    }
    if (best) return { kind: 'parked', at: best, text: `Get in the ${best.data.name}` };
    const lift = this.lift?.();
    if (lift) return { kind: 'ride', lift, text: `Ride with ${lift.name}` };
    // A pad, motor pool or apron of ours has a vehicle to give.
    if (!b.tel.onGround) return null;
    for (const s of g.supply.all) {
      if (Math.hypot(s.x - x, s.z - z) > SEATS.depot || Math.abs(s.y - b.feet) > 6) continue;
      if (s.team !== undefined && s.team !== g.team) continue;
      const kind = s.serves as FormKind;
      if (!g.match && (kind === 'jet' ? !s.spawn : false)) continue;
      const data = VEHICLES[this.last[kind] ?? USUAL[kind]] ?? VEHICLES[USUAL[kind]];
      // Something of that kind already stands there: take that one.
      if (this.parked.some((p) => kindOf(p.data) === kind && Math.hypot(p.sim.body.pos.x - s.x, p.sim.body.pos.z - s.z) < SEATS.depot)) continue;
      const at: SpawnPoint = { x: s.x, z: s.z, y: s.y, heading: s.heading, name: s.name, kind: kind === 'heli' ? 'pad' : kind === 'jet' ? 'runway' : 'garage' };
      return { kind: 'depot', data, at, text: `Take a ${data.name}` };
    }
    return null;
  }

  /** The get-in key: into what is offered, or out of what one is in. */
  use(): void {
    const g = this.g, h = g.sim.body;
    if (g.mode !== 'fly' || g.paused || h.destroyed) return;
    if (this.riding) {
      const no = this.leave?.();
      if (no) this.say?.(no, 'warn');
      return;
    }
    const b = this.body;
    if (!b) {
      const no = this.out();
      if (no) this.say?.(no, 'warn');
      return;
    }
    const o = (this.offer = this.find(b));
    if (!o) {
      this.say?.('Nothing to get into here', 'info');
      return;
    }
    this.kit = { hands: g.combat.hands, health: b.health };
    if (o.kind === 'parked') this.take(o.at);
    else if (o.kind === 'ride') this.board?.(o.lift);
    else {
      this.from = null;
      g.deploy(o.data, o.at);
    }
  }

  /** Would the get-in key let the player out of the vehicle now? (For the prompt.) */
  get canLeave(): boolean {
    const g = this.g;
    return !this.body && !this.riding && g.mode === 'fly' && !g.sim.body.destroyed && !this.stuck();
  }

  /** What keeps the player in the vehicle, or null. */
  private stuck(): string | null {
    const g = this.g, h = g.sim.body;
    if (!h.tel.onGround) return isGround(g.aircraft) ? 'Wait until the wheels are down' : 'Land first to get out';
    if (h.vel.len() > SEATS.slow) return 'Stop first to get out';
    if (g.transport.status.moving) return 'Soldiers are still at the door';
    return null;
  }

  /** Step out beside the vehicle. Returns why not, or null. */
  private out(): string | null {
    const g = this.g, h = g.sim.body, data = g.aircraft, no = this.stuck();
    if (no) return no;
    const at = this.beside(h.pos, h.att.heading, h.pos.y - h.restHeight, data);
    if (!at) return 'No room to get out here';
    if (!this.from) this.from = { data, pad: g.lastPad };
    const pad = g.lastPad, kit = this.kit;
    g.stepOut(at, !g.match);
    g.lastPad = pad;
    if (kit?.hands && g.combat.hands) {
      g.combat.giveHands(kit.hands);
      g.sim.body.health = Math.max(0.2, kit.health);
    }
    this.kit = null;
    return null;
  }

  /** Clear ground by the doors: the left first, then round the vehicle. */
  beside(o: { x: number; z: number }, H: number, y0: number, data: VehicleSpec): SpawnPoint | null {
    const g = this.g;
    const W = data.body.width / 2 + 0.75, L = data.body.length / 2 + 0.9;
    const spots: [number, number][] = [[-W, -L * 0.35], [W, -L * 0.35], [-W, 0], [W, 0], [-W, L * 0.4], [W, L * 0.4], [0, -L], [0, L], [-W - 1.6, 0], [W + 1.6, 0]];
    const c = { depth: 0, nx: 0, ny: 1, nz: 0 }, s = { height: 0, nx: 0, ny: 1, nz: 0, kind: 0 };
    for (const [a, b] of spots) {
      const x = o.x + a * Math.cos(H) - b * Math.sin(H), z = o.z + a * Math.sin(H) + b * Math.cos(H);
      g.env.surface(x, z, y0 + 0.9, s);
      if (Math.abs(s.height - y0) > 1.8 || s.ny < 0.7 || (s.kind === 1 && g.env.ground(x, z) < -1)) continue;
      if (g.env.collide(x, s.height + 0.8, z, 0.32, c) || g.env.collide(x, s.height + 1.45, z, 0.32, c)) continue;
      // Face away from the hull, the way a door faces.
      const away = Math.abs(a) > 0.1 ? H + (a < 0 ? -1 : 1) * 0.9 : H;
      return { x, z, y: s.height, heading: away, name: g.lastPad.name, kind: 'road' };
    }
    return null;
  }

  /** Leave the vehicle in use where it stands, for later. */
  park(): void {
    const g = this.g;
    g.sim.actions.releaseAll();
    this.start(g.sim, false);
    // Left from the pilot's seat, it would stand there without the parts that hid the view.
    g.showWhole(g.model);
    this.parked.push({ data: g.aircraft, sim: g.sim, model: g.model, arms: g.combat.stow(), aboard: [...g.transport.aboard], age: 0 });
    while (this.parked.length > SEATS.most) this.scrap(this.parked[0]);
  }

  /** The engine on or off, at once: a tapped key can be lost if the window loses focus first. */
  private start(sim: Simulation, on: boolean): void {
    const e = sim.body.engine;
    if (on ? e !== 'off' : e !== 'running' && e !== 'starting') return;
    sim.press('engineToggle');
    sim.tick();
  }

  private scrap(p: Parked): void {
    this.parked.splice(this.parked.indexOf(p), 1);
    this.g.engine.scene.remove(p.model.root);
    p.model.dispose();
  }

  /** Empty vehicles in the way of a fresh start go; all of them, with no place given. */
  clearParked(at: { x: number; z: number } | null): void {
    const n = this.parked.length;
    for (const p of [...this.parked]) if (!at || Math.hypot(p.sim.body.pos.x - at.x, p.sim.body.pos.z - at.z) < 60) this.scrap(p);
    // Nothing is left for the next vehicle to start inside of.
    if (this.parked.length < n) this.standing(0, true);
  }

  private take(p: Parked): void {
    this.parked.splice(this.parked.indexOf(p), 1);
    // Its empty hull is solid no longer, or it would be thrown out of itself.
    this.standing(0, true);
    const g = this.g, pad = this.from?.pad;
    g.takeSeat(p.data, p.sim, p.model);
    g.combat.unstow(p.arms);
    g.transport.aboard.push(...p.aboard);
    // Keys left over from before belong to nobody now.
    g.sim.actions.releaseAll();
    this.start(g.sim, true);
    if (pad) g.lastPad = pad;
    this.from = null;
  }

  /** Empty vehicles: rotors run down and springs settle, then nothing more is worked out. Solid to whoever walks by. */
  private standing(dt: number, anew = false): void {
    const g = this.g, c = g.env.colliders;
    // Online, other players' hulls are in that set too, laid out afresh each frame (Multiplayer.solidPeers).
    if (!g.online || anew) c.clearMoving();
    for (const p of [...this.parked]) {
      const b = p.sim.body;
      if (Math.hypot(b.pos.x - g.renderPos.x, b.pos.z - g.renderPos.z) > 9000) {
        this.scrap(p);
        continue;
      }
      if (dt > 0 && p.age < SEATS.settle) {
        p.age += dt;
        p.sim.advance(dt);
        g.animateParked(p, dt);
      }
      g.engine.toScene(b.pos.x, b.pos.y, b.pos.z, p.model.root.position);
      p.model.root.quaternion.set(b.q.x, b.q.y, b.q.z, b.q.w);
    }
    for (const p of this.parked) {
      const b = p.sim.body, s = p.data.body;
      const h = isHeli(p.data) ? s.height * 0.72 : s.height;
      c.addMoving(b.pos.x, b.pos.y - b.restHeight + h / 2 + 0.05, b.pos.z, s.width / 2, h / 2, s.length / 2, b.att.heading);
    }
  }

  /** Where the round leaves from, as drawn, for its flash: null when it is not in view. */
  muzzle(out: THREE.Vector3): THREE.Vector3 | null {
    return this.body && this.g.rig.shoulder < 0.1 ? this.view.muzzleAt(out) : null;
  }
}
