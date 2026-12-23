import * as THREE from 'three';
import { isFoot, VEHICLES } from '../data/vehicles';
import { FORM_RULES, OSPREY_GROUND, type OspreyForm } from '../data/osprey';
import { OspreyJoints } from '../sim/ospreyJoints';
import { SurfaceKind, type Environment, type SurfaceHit } from '../sim/types';
import type { Effects } from './effects';
import type { Engine } from './engine';
import { buildFleetType, copyFleetModel, disposeFleetCopy, type FleetModel, type FleetType } from './fleetModels';
import { newMotion, poseOsprey, type OspreyParts } from './ospreyModel';
import { Wreck } from './wreck';

/** What the renderer needs to draw another pilot's aircraft this frame. */
export interface RemotePose {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  /** Rotor speed as a fraction of 100 %. */
  rotorN: number;
  powered: boolean;
  destroyed: boolean;
  rotorOk: boolean;
  tailRotorOk: boolean;
  /** Ground vehicles: turret angle off the hull and gun elevation, rad. Jets: gear and afterburner. */
  turretYaw: number;
  gunPitch: number;
  gearDown: boolean;
  afterburner: boolean;
  /** The Osprey: the shape it is heading for, on its road wheels, resting on the ground, firing its guns. */
  form: OspreyForm;
  onWheels: boolean;
  onGround: boolean;
  firing: boolean;
}

const NAV_COLORS = [0xff2a1a, 0x1aff4a, 0xffffff];
/** A vehicle longer than this on screen gets the full model, px; it goes back to the coarse one a little below. */
const FULL_PX = 46;
const BACK = 0.82;
/** A vehicle shot down breaks into pieces when it is at least this long on screen, px; further off it only turns black. */
const WRECK_PX = 8;
/** Most full models at once: the largest on screen come first. */
const MOST_FULL = { low: 8, medium: 12, high: 20 } as const;
/** Vehicles the coarse mesh has room for, and points and triangle corners for all types together. */
const ROOM = 64;
const FAR_VERTS = 90000, FAR_INDEX = 500000;
/** Seconds between building types once the player is flying (one a frame before that). */
const BUILD_EVERY = 0.4;
/** Far lights grow to this many pixels at night, so an aircraft can still be seen by them. */
const LAMP_PX = 1.7;

/**
 * Another pilot's vehicle: the same procedural model as your own, posed from the
 * network, with spinning rotors, nav lights and a beacon. Its landing light is left
 * out, because every extra light in the scene makes every material recompile and
 * costs fill rate. The fleet decides each frame how much of it to draw.
 */
export class RemoteAircraft {
  aircraftId: string;
  visible = false;
  readonly pose: RemotePose = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, rotorN: 0, powered: false, destroyed: false, rotorOk: true, tailRotorOk: true, turretYaw: 0, gunPitch: 0, gearDown: false, afterburner: false, form: 'heli', onWheels: false, onGround: false, firing: false };
  /** The full model, once it has been near enough to need one, and whether that is what shows. */
  model: FleetModel | null = null;
  full = false;
  /** Length on screen this frame, px. */
  px = 0;
  /** The pieces, once it has been shot down near enough to see. */
  wreck: Wreck | null = null;
  private angle = 0;
  private last = new THREE.Vector3();
  private spin = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private lastQ = new THREE.Quaternion();
  private dq = new THREE.Quaternion();

  /** The Osprey's joints here: they work out every stage of a change from nothing but the shape it is heading for. */
  private joints: OspreyJoints | null = null;
  private motion = newMotion();
  private roll = 0;
  private under: SurfaceHit = { height: 0, nx: 0, ny: 1, nz: 0, kind: SurfaceKind.Terrain };

  constructor(private fleet: Fleet, private fx: Effects, private env: Environment, aircraftId: string) {
    // The id comes from the network: own keys only, so "toString" cannot reach the model builders.
    this.aircraftId = Object.hasOwn(VEHICLES, aircraftId) ? aircraftId : 'medium';
    fleet.add(this);
  }

  /** Swap the model when the pilot changes aircraft. */
  setAircraft(id: string): void {
    if (id === this.aircraftId || !Object.hasOwn(VEHICLES, id)) return;
    this.drop();
    this.joints = null;
    this.aircraftId = id;
  }

  update(p: RemotePose): void {
    Object.assign(this.pose, p);
  }

  /** Show the full model, making it if there is none, and pose it. */
  drawFull(engine: Engine, type: FleetType, dt: number, daylight: number, time: number): void {
    const p = this.pose;
    if (!this.model) {
      this.model = copyFleetModel(type);
      engine.scene.add(this.model.root);
    }
    this.full = true;
    const m = this.model;
    m.root.visible = true;
    engine.toScene(p.x, p.y, p.z, m.root.position);
    m.root.quaternion.set(p.qx, p.qy, p.qz, p.qw);
    if (m.osprey) {
      this.shape(m.osprey.parts, dt, m.osprey.blur, m.osprey.flame);
      this.lights(m, daylight, time);
      return;
    }
    if (type.kind !== 'heli') {
      if (m.turret) m.turret.rotation.y = -p.turretYaw;
      if (m.gun) m.gun.rotation.x = p.gunPitch;
      if (m.gear) m.gear.visible = p.gearDown;
      for (const f of m.flames) f.opacity = p.afterburner ? 0.8 : 0;
      return;
    }
    const d = VEHICLES[this.aircraftId], n = p.rotorN;
    if ('rotor' in d) this.angle = (this.angle + n * (d.rotor.tipSpeed / (d.rotor.diameter / 2)) * dt) % (Math.PI * 2);
    m.blades!.rotation.y = this.angle;
    m.tailBlades!.rotation.x = this.angle * 4.7;
    const blur = THREE.MathUtils.smoothstep(n, 0.3, 0.8);
    m.rotorBlur!.opacity = (p.rotorOk ? 0.42 : 0) * blur;
    m.tailBlur!.opacity = (p.tailRotorOk ? 0.2 : 0) * blur;
    m.blades!.visible = n < 0.9 && p.rotorOk;
    m.tailBlades!.visible = n < 0.9 && p.tailRotorOk;
    const spin = THREE.MathUtils.smoothstep(n, 0.15, 0.75);
    for (const tilt of m.bladeTilts) tilt.rotation.x = -m.droop * (1 - spin) + 0.04 * spin;
    this.lights(m, daylight, time);
  }

  private lights(m: FleetModel, daylight: number, time: number): void {
    const p = this.pose;
    const level = p.powered ? 0.7 + 1.6 * (1 - daylight) : 0.05;
    m.navLights.forEach((l, i) => l.color.setHex(NAV_COLORS[i]).multiplyScalar(level));
    m.beacon!.color.setHex(0xff2010).multiplyScalar(p.powered && time % 1.1 < 0.12 ? 4 : 0.05);
  }

  /** The Osprey's parts for this frame. Seen again after a while out of sight, they start where they should be. */
  private shape(parts: OspreyParts, dt: number, blur?: THREE.MeshBasicMaterial, flame?: THREE.MeshBasicMaterial): void {
    const p = this.pose, speed = Math.hypot(p.vx, p.vy, p.vz);
    let J = this.joints;
    if (!J) {
      J = this.joints = new OspreyJoints(p.form);
      this.motion = newMotion(p.form === 'heli' || p.gearDown ? 1 : 0);
    }
    if (dt > 0) {
      this.env.surface(p.x, p.z, p.y, this.under);
      J.update(dt, p.form, { speed, low: p.y - this.under.height < 11, onWheels: p.onWheels });
    }
    // Forward speed: the velocity along the nose.
    const fx = -2 * (p.qx * p.qz + p.qw * p.qy), fz = 2 * (p.qx * p.qx + p.qy * p.qy) - 1;
    this.roll += ((p.vx * fx + p.vz * fz) / OSPREY_GROUND.running.radius) * dt;
    const jet = p.form === 'jet';
    poseOsprey(parts, this.motion, {
      joints: J, dt, gear: p.onWheels ? 0 : p.form === 'heli' || p.gearDown ? 1 : 0,
      aimYaw: p.onWheels ? p.turretYaw : 0, aimPitch: p.onWheels ? p.gunPitch : 0, firing: p.firing && !p.destroyed,
      burn: !p.powered ? 0 : jet && p.afterburner ? 1 : 0.5,
      lift: p.onGround || p.onWheels ? 0 : 1 - THREE.MathUtils.smoothstep(speed, FORM_RULES.liftFade[0], FORM_RULES.liftFade[1]),
      rotorOk: p.rotorOk, pitch: 0, yaw: 0, spin: new Array<number>(6).fill(this.roll), steer: 0,
    }, blur, flame);
  }

  hideFull(): void {
    if (!this.pose.destroyed) this.joints = null;
    this.full = false;
    if (this.model) this.model.root.visible = false;
  }

  /** Shot down or crashed: it breaks up here too, and again where it lands. */
  drawWreck(engine: Engine, type: FleetType, dt: number): void {
    const p = this.pose, fresh = !this.wreck;
    this.hideFull();
    this.q.set(p.qx, p.qy, p.qz, p.qw);
    if (!this.wreck) {
      const src = type.source;
      if (src.osprey) this.shape(src.osprey.parts, 0);
      else if (type.kind !== 'heli') {
        if (src.turret) src.turret.rotation.y = -p.turretYaw;
        if (src.gun) src.gun.rotation.x = p.gunPitch;
        if (src.gear) src.gear.visible = p.gearDown;
      }
      this.wreck = new Wreck(engine, this.fx, this.env, VEHICLES[this.aircraftId], src);
      this.last.set(p.vx, p.vy, p.vz);
      this.lastQ.copy(this.q);
    }
    this.wreck.visible = true;
    // How it turns, from one frame's pose to the next.
    if (dt > 0) {
      this.dq.copy(this.q).multiply(this.lastQ.invert());
      this.spin.set(this.dq.x, this.dq.y, this.dq.z).multiplyScalar((2 * Math.sign(this.dq.w || 1)) / dt).clampLength(0, 12);
    }
    this.lastQ.copy(this.q);
    this.wreck.update(fresh ? 0 : dt, p.x, p.y, p.z, this.q, { x: p.vx, y: p.vy, z: p.vz }, this.spin);
    if (fresh) this.wreck.shatter(24, 90);
    else {
      const knock = Math.hypot(p.vx - this.last.x, p.vy - this.last.y, p.vz - this.last.z);
      if (knock > 5) this.wreck.shatter(knock * 1.1);
    }
    this.last.set(p.vx, p.vy, p.vz);
  }

  /** They respawned: the pieces go. */
  clearWreck(): void {
    this.wreck?.dispose();
    this.wreck = null;
  }

  private drop(): void {
    this.clearWreck();
    if (this.model) {
      this.model.root.removeFromParent();
      disposeFleetCopy(this.model);
    }
    this.model = null;
    this.full = false;
  }

  dispose(): void {
    this.drop();
    this.fleet.remove(this);
  }
}

/**
 * Everyone else's vehicles. The nearest few are full models; all the rest are one draw
 * call of coarse meshes, one of rotor discs and one of lights, so a full match costs
 * little more to draw than a small one. Each type of vehicle is built once, one at a
 * time and ahead of need, so nobody's arrival stops the game.
 */
export class Fleet {
  private views = new Set<RemoteAircraft>();
  private types = new Map<string, FleetType>();
  private geoIds = new Map<string, number>();
  /** Types still to build. People on foot are drawn with the squads instead. */
  private queue = Object.keys(VEHICLES).filter((id) => !isFoot(VEHICLES[id]));
  private wait = 0;
  private far: THREE.BatchedMesh;
  private farIds: number[] = [];
  private box: number;
  private discs: THREE.InstancedMesh;
  private lamps: THREE.InstancedMesh;
  private m = new THREE.Matrix4();
  private m2 = new THREE.Matrix4();
  private p = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  private none = new THREE.Quaternion();
  private col = new THREE.Color();

  private static made = new WeakMap<Engine, Fleet>();

  /** The one fleet of an engine: its types are kept from one match to the next. */
  static of(engine: Engine): Fleet {
    let f = Fleet.made.get(engine);
    if (!f) Fleet.made.set(engine, (f = new Fleet(engine)));
    return f;
  }

  private constructor(private engine: Engine) {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide, roughness: 0.8, metalness: 0.1 });
    this.far = new THREE.BatchedMesh(ROOM, FAR_VERTS, FAR_INDEX, mat);
    this.far.sortObjects = false;
    this.far.frustumCulled = false;
    this.far.castShadow = this.far.receiveShadow = true;
    // A type not built yet shows as a plain hull of its size for the moment it takes.
    const hull = new THREE.BoxGeometry(1, 1, 1);
    hull.deleteAttribute('uv');
    hull.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(hull.attributes.position.count * 3).fill(0.08), 3));
    this.box = this.far.addGeometry(hull);
    this.discs = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x15171a, transparent: true, opacity: 0.24, depthWrite: false, side: THREE.DoubleSide }), ROOM * 2);
    this.lamps = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial(), ROOM * 4);
    this.lamps.setColorAt(0, this.col.set(1, 1, 1));
    for (const i of [this.discs, this.lamps]) {
      i.count = 0;
      i.visible = false;
      i.frustumCulled = false;
    }
    // Something in each, so their shaders are ready before the first player is.
    this.farIds.push(this.far.addInstance(this.box));
    this.far.setColorAt(this.farIds[0], this.col.set(1, 1, 1));
    engine.scene.add(this.far, this.discs, this.lamps);
    for (const o of [this.far, this.discs, this.lamps]) void engine.prepare(o);
    this.far.visible = false;
  }

  add(v: RemoteAircraft): void {
    this.views.add(v);
  }

  remove(v: RemoteAircraft): void {
    this.views.delete(v);
  }

  /** Every type is built. */
  get ready(): boolean {
    return !this.queue.length;
  }

  /** How many are drawn as full models and as coarse ones now. */
  get counts(): { full: number; far: number } {
    let full = 0, all = 0;
    for (const v of this.views) if (v.visible) { all++; if (v.full) full++; }
    return { full, far: all - full };
  }

  /** Once a frame, after every view has its pose. `calm`: the player is not flying, so a hitch goes unseen. */
  update(dt: number, daylight: number, time: number, calm: boolean): void {
    this.build(dt, calm);
    const e = this.engine, cam = e.camera;
    // Pixels a metre covers one metre away.
    const scale = (cam.projectionMatrix.elements[5] * e.renderer.domElement.height) / 2;
    const list: RemoteAircraft[] = [];
    for (const v of this.views) {
      if (v.wreck && !v.pose.destroyed) v.clearWreck();
      if (!v.visible) {
        v.hideFull();
        if (v.wreck) v.wreck.visible = false;
        continue;
      }
      e.toScene(v.pose.x, v.pose.y, v.pose.z, this.p);
      v.px = (VEHICLES[v.aircraftId].body.length * scale) / Math.max(1, this.p.distanceTo(cam.position)) * (v.full ? 1 / BACK : 1);
      list.push(v);
    }
    list.sort((a, b) => b.px - a.px);
    let full = MOST_FULL[e.qualityName], wrecks = full, n = 0, d = 0, l = 0, made = 0, broke = 0;
    for (const v of list) {
      const p = v.pose, type = this.types.get(v.aircraftId);
      // Pieces stay until they respawn. Cutting a vehicle up takes a few milliseconds: one a frame.
      if (type && p.destroyed && (v.wreck || (wrecks > 0 && v.px >= WRECK_PX && broke++ < 1))) {
        wrecks--;
        v.drawWreck(e, type, dt);
        continue;
      }
      // A new copy uploads and may compile: one a frame.
      if (type && full > 0 && v.px >= FULL_PX && (v.model || made++ < 1)) {
        full--;
        v.drawFull(e, type, dt, daylight, time);
        continue;
      }
      v.hideFull();
      if (n >= ROOM) continue;
      if (n >= this.farIds.length) this.farIds.push(this.far.addInstance(this.box));
      const id = this.farIds[n++];
      e.toScene(p.x, p.y, p.z, this.p);
      this.q.set(p.qx, p.qy, p.qz, p.qw);
      if (type) this.s.setScalar(1);
      else {
        const b = VEHICLES[v.aircraftId].body;
        this.s.set(b.width * 0.6, b.height * 0.6, b.length * 0.8);
      }
      this.m.compose(this.p, this.q, this.s);
      this.far.setGeometryIdAt(id, type ? this.geoIds.get(`${type.id}:${p.form}`) ?? this.geoIds.get(type.id)! : this.box);
      this.far.setMatrixAt(id, this.m);
      this.far.setColorAt(id, this.col.setScalar(p.destroyed ? 0.16 : 1));
      this.far.setVisibleAt(id, true);
      if (!type) continue;
      if (type.rotorR && p.rotorOk && p.rotorN > 0.3 && !p.onWheels && p.form !== 'jet') for (const hub of type.hubs) {
        this.m2.compose(hub, this.none, this.s.setScalar(type.rotorR * Math.min(1, p.rotorN)));
        this.discs.setMatrixAt(d++, this.m2.premultiply(this.m));
      }
      if (type.kind !== 'heli' || !p.powered || p.destroyed) continue;
      const flash = time % 1.1 < 0.12;
      const night = 1 - daylight, dist = this.p.distanceTo(cam.position);
      const r = Math.max(0.08, (LAMP_PX * night * dist) / scale / 2);
      for (let k = 0; k < 4; k++) {
        if (k === 3 && !flash) continue;
        this.v.copy(type.lamps[k]).applyMatrix4(this.m);
        this.lamps.setMatrixAt(l, this.m2.compose(this.v, this.none, this.s.setScalar(r)));
        this.lamps.setColorAt(l++, k === 3 ? this.col.setHex(0xff2010).multiplyScalar(4) : this.col.setHex(NAV_COLORS[k]).multiplyScalar(0.7 + 1.6 * night));
      }
    }
    for (let i = n; i < this.farIds.length; i++) this.far.setVisibleAt(this.farIds[i], false);
    this.far.visible = n > 0;
    for (const [mesh, count] of [[this.discs, d], [this.lamps, l]] as const) {
      mesh.count = count;
      mesh.visible = count > 0;
      if (count) mesh.instanceMatrix.needsUpdate = true;
    }
    if (l) this.lamps.instanceColor!.needsUpdate = true;
  }

  /** Build the next type: one somebody is in first. */
  private build(dt: number, calm: boolean): void {
    this.wait -= dt;
    if (!this.queue.length || (!calm && this.wait > 0)) return;
    this.wait = BUILD_EVERY;
    let next = -1, px = -1;
    for (const v of this.views) {
      const i = v.visible ? this.queue.indexOf(v.aircraftId) : -1;
      if (i >= 0 && v.px > px) [next, px] = [i, v.px];
    }
    const id = this.queue.splice(Math.max(0, next), 1)[0];
    const type = buildFleetType(VEHICLES[id]);
    // Shaders are prepared in the background; until they are, it shows as a plain hull.
    const sample = copyFleetModel(type);
    this.samples.push(sample);
    const g = this.far.addGeometry(type.far);
    this.geoIds.set(id, g);
    for (const [form, geo] of Object.entries(type.farForms ?? {})) this.geoIds.set(`${id}:${form}`, this.far.addGeometry(geo));
    void this.engine.prepare(sample.root).then(() => this.types.set(id, type));
  }

  /** One copy of each type is kept, unseen, so its shaders stay ready when nobody near is in one. */
  private samples: FleetModel[] = [];

  /** The match is over: nothing drawn. The types stay built for the next one. */
  hide(): void {
    this.far.visible = this.discs.visible = this.lamps.visible = false;
  }
}
