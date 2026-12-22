import * as THREE from 'three';
import { isHeli, VEHICLES } from '../data/vehicles';
import type { Environment } from '../sim/types';
import type { Effects } from './effects';
import type { Engine } from './engine';
import { buildVehicleModel, type VehicleModel } from './vehicleModels';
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
}

const NAV_COLORS = [0xff2a1a, 0x1aff4a, 0xffffff];

/**
 * Another pilot's aircraft: the same procedural model as your own, posed from
 * the network, with spinning rotors, nav lights and a beacon. Its landing
 * light is left out, because every extra light in the scene makes every
 * material recompile and costs fill rate.
 */
export class RemoteAircraft {
  model: VehicleModel;
  aircraftId: string;
  private angle = 0;
  wreck: Wreck | null = null;
  private last = new THREE.Vector3();
  private spin = new THREE.Vector3();
  private lastQ = new THREE.Quaternion();
  private dq = new THREE.Quaternion();

  constructor(private engine: Engine, private fx: Effects, private env: Environment, aircraftId: string) {
    // The id comes from the network: own keys only, so "toString" cannot reach buildHeliModel.
    this.aircraftId = Object.hasOwn(VEHICLES, aircraftId) ? aircraftId : 'medium';
    this.model = this.build(this.aircraftId);
  }

  private build(id: string): VehicleModel {
    const m = buildVehicleModel(VEHICLES[id]);
    m.landingLight.target?.removeFromParent();
    m.landingLight.removeFromParent();
    m.cockpit.visible = false;
    this.engine.scene.add(m.root);
    return m;
  }

  /** Swap the model when the pilot changes aircraft. */
  setAircraft(id: string): void {
    if (id === this.aircraftId || !Object.hasOwn(VEHICLES, id)) return;
    this.dispose();
    this.aircraftId = id;
    this.model = this.build(id);
  }

  update(dt: number, p: RemotePose, daylight: number, time: number): void {
    // Back from a wreck (they respawned): a fresh, unburnt airframe.
    if (this.wreck && !p.destroyed) {
      this.dispose();
      this.model = this.build(this.aircraftId);
    }
    const m = this.model, d = VEHICLES[this.aircraftId];
    this.engine.toScene(p.x, p.y, p.z, m.root.position);
    m.root.quaternion.set(p.qx, p.qy, p.qz, p.qw);
    if (!isHeli(d)) {
      if (m.turret) m.turret.rotation.y = -p.turretYaw;
      if (m.gun) m.gun.rotation.x = p.gunPitch;
      if (m.gear) m.gear.visible = p.gearDown;
      for (const f of m.flames ?? []) (f.material as THREE.MeshBasicMaterial).opacity = p.afterburner ? 0.8 : 0;
      this.fall(dt, p);
      return;
    }
    const n = p.rotorN;
    this.angle = (this.angle + n * (d.rotor.tipSpeed / (d.rotor.diameter / 2)) * dt) % (Math.PI * 2);
    m.blades.rotation.y = this.angle;
    m.tailBlades.rotation.x = this.angle * 4.7;
    const blur = THREE.MathUtils.smoothstep(n, 0.3, 0.8);
    (m.rotorBlur.material as THREE.MeshBasicMaterial).opacity = (p.rotorOk ? 0.42 : 0) * blur;
    (m.tailBlur.material as THREE.MeshBasicMaterial).opacity = (p.tailRotorOk ? 0.2 : 0) * blur;
    m.blades.visible = n < 0.9 && p.rotorOk;
    m.tailBlades.visible = n < 0.9 && p.tailRotorOk;
    const spin = THREE.MathUtils.smoothstep(n, 0.15, 0.75);
    for (const tilt of m.bladeTilts) tilt.rotation.x = -m.droop * (1 - spin) + 0.04 * spin;
    const level = p.powered ? 0.7 + 1.6 * (1 - daylight) : 0.05;
    m.navLights.forEach((l, i) => l.color.setHex(NAV_COLORS[i]).multiplyScalar(level));
    m.beacon.color.setHex(0xff2010).multiplyScalar(p.powered && time % 1.1 < 0.12 ? 4 : 0.05);
    this.fall(dt, p);
  }

  /** Shot down or crashed: the airframe breaks up here too, and again where it lands. */
  private fall(dt: number, p: RemotePose): void {
    const m = this.model;
    if (!p.destroyed) return;
    const fresh = !this.wreck;
    if (!this.wreck) {
      const d = VEHICLES[this.aircraftId];
      this.wreck = new Wreck(this.engine, this.fx, this.env, d, m);
      m.exterior.visible = false;
      this.last.set(p.vx, p.vy, p.vz);
      this.lastQ.copy(m.root.quaternion);
    }
    // How it turns, from one frame's pose to the next.
    if (dt > 0) {
      this.dq.copy(m.root.quaternion).multiply(this.lastQ.invert());
      this.spin.set(this.dq.x, this.dq.y, this.dq.z).multiplyScalar((2 * Math.sign(this.dq.w || 1)) / dt).clampLength(0, 12);
    }
    this.lastQ.copy(m.root.quaternion);
    this.wreck.update(fresh ? 0 : dt, p.x, p.y, p.z, m.root.quaternion, { x: p.vx, y: p.vy, z: p.vz }, this.spin);
    if (fresh) this.wreck.shatter(24, 90);
    else {
      const knock = Math.hypot(p.vx - this.last.x, p.vy - this.last.y, p.vz - this.last.z);
      if (knock > 5) this.wreck.shatter(knock * 1.1);
    }
    this.last.set(p.vx, p.vy, p.vz);
  }

  set visible(v: boolean) {
    this.model.root.visible = v;
    if (this.wreck) this.wreck.visible = v;
  }

  dispose(): void {
    this.wreck?.dispose();
    this.wreck = null;
    this.engine.scene.remove(this.model.root);
    this.model.dispose();
  }
}
