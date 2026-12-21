import * as THREE from 'three';
import type { Quat, Vec3 } from '../sim/math';
import type { Engine } from './engine';

export type CameraMode = 'chase' | 'cockpit' | 'orbit';

/** Bomb run chase view: clearance of the strike point above the jet, and the steepest the boom goes (radians). */
const BOMB_VIEW_CLEAR = 0.16;
const BOMB_VIEW_MAX = 0.8;

/**
 * The three views. Free look turns the view on top of any of them and springs
 * back when released; the spring starts from wherever the view is, so grabbing
 * it again mid-return never jumps.
 */
export class CameraRig {
  mode: CameraMode = 'chase';
  /** Camera position in world coordinates (doubles). */
  readonly world = { x: 0, y: 0, z: 0 };
  /** Free-look offset and its velocity, radians. */
  lookYaw = 0;
  lookPitch = 0;
  private vYaw = 0;
  private vPitch = 0;
  /** True while the player is steering the view (mouse captured, or a drag). The view then stays where it is put. */
  looking = false;
  /** Easing back to straight ahead after the centre-view key. */
  private recentering = false;
  /**
   * Ground vehicles: the mouse aims, not just looks. The view's direction is held in
   * world axes (yaw clockwise from north, pitch up), so turning the hull does not swing
   * it, and the turret chases it. The cockpit camera becomes the gunner's sight.
   */
  freeAim = false;
  aimYaw = 0;
  aimPitch = 0;
  /** Gunner's sight magnification (field of view, degrees). */
  sightFov = 22;
  /**
   * Ground vehicles: the cockpit camera is the crew station's interior until this is set,
   * then the gunner's magnified sight. The camera key steps chase → interior → sight → chase.
   */
  sight = false;
  /** The near plane the engine chose, and the closer one used inside a cockpit or crew station. */
  private readonly baseNear: number;
  private readonly insideNear: number;
  /**
   * Jets: the chase camera sits behind the jet like the helicopters' one, with the horizon
   * kept level, and swings round only as the jet turns (not as it rolls or loops).
   */
  bodyChase = false;
  /** The direction the jet chase camera looks along (game heading), smoothed. */
  private chaseYaw = 0;
  /**
   * Jets on a bomb run: how far below the horizon (radians, seen from the jet) the bombs would
   * strike, or null. The chase camera then climbs above that line, so the strike point shows
   * ahead of the nose instead of hidden behind the tail.
   */
  bombDip: number | null = null;
  /** Extra boom elevation for a bomb run, eased in and out. */
  private bombLift = 0;
  private readonly v2 = new THREE.Vector3();
  private readonly fwdV = new THREE.Vector3();
  private readonly upV = new THREE.Vector3();
  private orbit = 0;
  private snap = true;
  private shake = 0;
  /** Extra shake from blasts nearby; decays on its own. */
  private jolt = 0;
  private readonly q = new THREE.Quaternion();
  private readonly qLook = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly v = new THREE.Vector3();

  constructor(private engine: Engine, private ground: (x: number, z: number) => number) {
    this.baseNear = engine.camera.near;
    // With a reversed depth buffer the near plane can come right up to the eye without costing far precision.
    this.insideNear = this.baseNear < 1 ? 0.06 : this.baseNear;
  }

  /** The interior is in view: a cockpit, or a ground vehicle's crew station (not its sight). */
  get inside(): boolean {
    return this.mode === 'cockpit' && !(this.freeAim && this.sight);
  }

  /** Jump straight to the target on the next update (after a spawn or a mode change). */
  reset(): void {
    this.snap = true;
    this.lookYaw = this.lookPitch = this.vYaw = this.vPitch = 0;
  }

  next(): CameraMode {
    if (this.freeAim && this.mode === 'cockpit' && !this.sight) this.sight = true;
    else {
      this.mode = this.mode === 'chase' ? 'cockpit' : 'chase';
      this.sight = false;
    }
    this.reset();
    return this.mode;
  }

  /** Shake the view (a blast nearby). */
  kick(amount: number): void {
    this.jolt = Math.max(this.jolt, Math.min(3, amount));
  }

  /** Ease the view back to straight ahead (it stays there until the mouse moves again). */
  recenter(): void {
    this.recentering = true;
  }

  /**
   * Turn the view by a mouse movement, in pixels. Mouse right turns the view right
   * and mouse up looks up, in every camera. Positive `lookYaw` is a turn to the left.
   */
  lookBy(dx: number, dy: number): void {
    if (this.freeAim) {
      // Slower in the magnified sight, as if through the optics.
      const k = this.mode === 'cockpit' && this.sight ? 0.0042 * (this.sightFov / 62) : 0.0042;
      this.aimYaw += dx * k;
      this.aimPitch = THREE.MathUtils.clamp(this.aimPitch - dy * k, -0.6, 1.45);
      return;
    }
    this.recentering = false;
    this.lookYaw -= dx * 0.0042;
    this.lookPitch = THREE.MathUtils.clamp(this.lookPitch - dy * 0.0042, -1.5, 1.5);
    this.vYaw = this.vPitch = 0;
  }

  update(dt: number, pos: Vec3, q: Quat, heading: number, rotorRadius: number, eye: THREE.Vector3, vibration: number, time: number): void {
    // Free look returns to centre on a critically damped spring once released.
    if (!this.looking || this.recentering) {
      const k = 60, c = 2 * Math.sqrt(k);
      this.vYaw += (-k * this.lookYaw - c * this.vYaw) * dt;
      this.vPitch += (-k * this.lookPitch - c * this.vPitch) * dt;
      this.lookYaw += this.vYaw * dt;
      this.lookPitch += this.vPitch * dt;
    }
    const cam = this.engine.camera;
    const w = this.world;
    this.shake += (vibration - this.shake) * Math.min(1, dt * 6);
    this.jolt *= Math.exp(-dt * 3.5);
    const sh = this.shake * 0.035 + this.jolt * 0.12;
    const sx = Math.sin(time * 61) * sh, sy = Math.sin(time * 47 + 1.3) * sh;
    const near = this.inside ? this.insideNear : this.baseNear;
    if (cam.near !== near) {
      cam.near = near;
      cam.updateProjectionMatrix();
    }

    if (this.freeAim) {
      this.aimed(dt, pos, q, rotorRadius, eye, sx, sy);
      return;
    }
    if (this.bodyChase && this.mode === 'chase') {
      this.jetChase(dt, pos, q, rotorRadius, sx, sy);
      return;
    }
    if (this.mode === 'cockpit') {
      // Eye point in body axes, turned by the airframe, then by the pilot's head.
      this.q.set(q.x, q.y, q.z, q.w);
      this.v.copy(eye).applyQuaternion(this.q);
      w.x = pos.x + this.v.x;
      w.y = pos.y + this.v.y + sy;
      w.z = pos.z + this.v.z;
      // Eyes rest a little below the horizon so the instruments are in view.
      this.qLook.setFromEuler(this.e.set(this.lookPitch - 0.1, this.lookYaw, 0));
      cam.quaternion.copy(this.q).multiply(this.qLook);
      this.engine.toScene(w.x + sx, w.y, w.z, cam.position);
      if (cam.fov !== 72) {
        cam.fov = 72;
        cam.updateProjectionMatrix();
      }
      this.snap = false;
      return;
    }

    let dist: number, height: number, yaw: number, pitchUp = 0;
    if (this.mode === 'orbit') {
      this.orbit += dt * 0.11;
      dist = 7.5 + rotorRadius * 2.5;
      height = 2.2 + rotorRadius * 0.55;
      yaw = heading + 2.5 + this.orbit - this.lookYaw;
    } else {
      dist = 9 + rotorRadius * 1.7;
      height = 3 + rotorRadius * 0.45;
      // Behind the tail. Turning the view left swings the camera round to the right of the aircraft.
      yaw = heading + Math.PI - this.lookYaw;
      pitchUp = this.lookPitch;
    }
    // Swing the boom up or down with free-look pitch, keeping the same reach.
    const reach = Math.hypot(dist, height);
    const elev = THREE.MathUtils.clamp(Math.atan2(height, dist) - pitchUp, -1.25, 1.5);
    const horiz = Math.cos(elev) * reach;
    const tx = pos.x + Math.sin(yaw) * horiz;
    const tz = pos.z - Math.cos(yaw) * horiz;
    let ty = pos.y + Math.sin(elev) * reach;
    const floor = Math.max(0, this.ground(tx, tz)) + 1.2;
    if (ty < floor) ty = floor;
    if (this.snap || this.mode === 'orbit') {
      w.x = tx; w.y = ty; w.z = tz;
      this.snap = false;
    } else {
      const k = 1 - Math.exp(-dt * (this.looking ? 14 : 6));
      w.x += (tx - w.x) * k;
      w.y += (ty - w.y) * k;
      w.z += (tz - w.z) * k;
    }
    this.engine.toScene(w.x + sx, w.y + sy, w.z, cam.position);
    this.engine.toScene(pos.x, pos.y + 1.2, pos.z, this.v);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.v);
    if (cam.fov !== 62) {
      cam.fov = 62;
      cam.updateProjectionMatrix();
    }
  }

  /** Free-aim views for ground vehicles: a camera over the vehicle facing the aim, or the gunner's sight. */
  private aimed(dt: number, pos: Vec3, q: Quat, size: number, eye: THREE.Vector3, sx: number, sy: number): void {
    const cam = this.engine.camera, w = this.world;
    const yaw = this.aimYaw, pitch = this.aimPitch;
    const fx = Math.sin(yaw) * Math.cos(pitch), fy = Math.sin(pitch), fz = -Math.cos(yaw) * Math.cos(pitch);
    if (this.mode === 'cockpit') {
      // The sight, or the crew station: at the eye, looking where the gunner aims. Inside, the
      // head leans with the hull, so the compartment stays level in view.
      this.q.set(q.x, q.y, q.z, q.w);
      this.v.copy(eye).applyQuaternion(this.q);
      w.x = pos.x + this.v.x;
      w.y = pos.y + this.v.y;
      w.z = pos.z + this.v.z;
      this.engine.toScene(w.x + (this.sight ? 0 : sx * 0.4), w.y + (this.sight ? 0 : sy * 0.4), w.z, cam.position);
      this.engine.toScene(w.x + fx * 100, w.y + fy * 100, w.z + fz * 100, this.v);
      if (this.sight) cam.up.set(0, 1, 0);
      else cam.up.set(0, 1, 0).applyQuaternion(this.q);
      cam.lookAt(this.v);
      const fov = this.sight ? this.sightFov : 74;
      if (cam.fov !== fov) {
        cam.fov = fov;
        cam.updateProjectionMatrix();
      }
      this.snap = false;
      return;
    }
    // Over the vehicle and behind the aim, low enough to see over the hull.
    const dist = 8 + size * 1.5, rise = 3 + size * 0.35;
    const tx = pos.x - Math.sin(yaw) * dist, tz = pos.z + Math.cos(yaw) * dist;
    let ty = pos.y + rise - Math.sin(pitch) * dist * 0.6;
    const floor = Math.max(0, this.ground(tx, tz)) + 1.0;
    if (ty < floor) ty = floor;
    if (this.snap) {
      w.x = tx; w.y = ty; w.z = tz;
      this.snap = false;
    } else {
      const k = 1 - Math.exp(-dt * 16);
      w.x += (tx - w.x) * k;
      w.y += (ty - w.y) * k;
      w.z += (tz - w.z) * k;
    }
    this.engine.toScene(w.x + sx, w.y + sy, w.z, cam.position);
    // Look past the vehicle along the aim, so it sits low in the frame with the field ahead above it.
    const ahead = 12;
    this.engine.toScene(pos.x + fx * ahead, pos.y + 2.2 + fy * ahead, pos.z + fz * ahead, this.v);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.v);
    if (cam.fov !== 62) {
      cam.fov = 62;
      cam.updateProjectionMatrix();
    }
  }

  /**
   * Behind and a little above the jet, the horizon level as in the helicopters. The camera
   * follows the jet's heading, not its attitude: rolling leaves it where it is, and in a loop
   * it holds the heading the loop began on (over the top the nose points back, but the jet
   * has not turned), so the view never tumbles. Free look orbits it.
   */
  private jetChase(dt: number, pos: Vec3, q: Quat, size: number, sx: number, sy: number): void {
    const cam = this.engine.camera, w = this.world;
    const snapped = this.snap;
    this.q.set(q.x, q.y, q.z, q.w);
    const f = this.fwdV.set(0, 0, -1).applyQuaternion(this.q);
    const u = this.upV.set(0, 1, 0).applyQuaternion(this.q);
    const horiz = Math.hypot(f.x, f.z);
    let target = Math.atan2(f.x, -f.z);
    if (this.snap) {
      this.chaseYaw = target;
      this.snap = false;
    } else {
      let err = Math.atan2(Math.sin(target - this.chaseYaw), Math.cos(target - this.chaseYaw));
      // Upside down with the nose pointing back the way it came: over the top of a loop. Keep the heading.
      if (u.y < 0.1 && Math.abs(err) > Math.PI * 0.55) {
        target += Math.PI;
        err = Math.atan2(Math.sin(target - this.chaseYaw), Math.cos(target - this.chaseYaw));
      }
      // Follow briskly when the nose is near level, hardly at all when it points straight up or down.
      const rate = THREE.MathUtils.clamp(err * 3.2 * horiz * horiz, -2.2, 2.2);
      this.chaseYaw += rate * dt;
    }
    const dist = 13 + size * 1.7, height = 3 + size * 0.36;
    // Free look swings the boom round and up or down, keeping its reach.
    const yaw = this.chaseYaw + Math.PI - this.lookYaw;
    const reach = Math.hypot(dist, height);
    const base = Math.atan2(height, dist);
    // Bomb run: rise until the strike point sits a clear 9° above the jet on screen, no steeper than about 45°.
    const lift = this.bombDip === null ? 0 : Math.max(0, Math.min(BOMB_VIEW_MAX, this.bombDip + BOMB_VIEW_CLEAR) - base);
    this.bombLift = snapped ? lift : this.bombLift + (lift - this.bombLift) * (1 - Math.exp(-dt * 2.2));
    const elev = THREE.MathUtils.clamp(base + this.bombLift - this.lookPitch, -1.25, 1.5);
    const hr = Math.cos(elev) * reach;
    w.x = pos.x + Math.sin(yaw) * hr;
    w.z = pos.z - Math.cos(yaw) * hr;
    w.y = pos.y + Math.sin(elev) * reach;
    const floor = Math.max(0, this.ground(w.x, w.z)) + 1.5;
    if (w.y < floor) w.y = floor;
    this.engine.toScene(w.x + sx, w.y + sy, w.z, cam.position);
    this.engine.toScene(pos.x, pos.y + height * 0.3, pos.z, this.v2);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.v2);
    if (cam.fov !== 64) {
      cam.fov = 64;
      cam.updateProjectionMatrix();
    }
  }
}
