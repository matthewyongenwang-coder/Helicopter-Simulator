import * as THREE from 'three';
import type { Quat, Vec3 } from '../sim/math';
import type { Engine } from './engine';

export type CameraMode = 'chase' | 'cockpit' | 'orbit';

/** What the camera needs to know about a soldier. */
export interface FootView {
  /** Height of the eyes (world), and how the steps move the head. */
  eyeY: number;
  swayX: number;
  swayY: number;
  /** Sights up, 0 to 1, and the field of view through them. */
  aim: number;
  fov: number;
  /** Sprinting, 0 to 1. */
  rush: number;
  /** They have fallen: the view stands off. */
  down: boolean;
  /** Riding in someone else's vehicle: its centre and size; the view swings round it. */
  ride: { x: number; y: number; z: number; size: number } | null;
  /** How far of a move (0 to 1) can be made from a point before something is in the way. */
  clear: (x: number, y: number, z: number, dx: number, dy: number, dz: number) => number;
}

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
  /**
   * Gunships: the camera key steps chase → flight deck → sensor. The sensor is a stabilised
   * turret under the nose: until the area is locked it is slaved to the guns out of the left
   * side; in its own view the mouse slews it; once locked it stares at a point on the ground,
   * which the mouse moves across the ground, so the view stays on the target as the aircraft circles.
   */
  gunship = false;
  /** The sensor turret, in body axes. */
  readonly sensorAt = new THREE.Vector3();
  /** The sensor's position (world) and line of sight (unit), this frame. */
  readonly sensorPos = { x: 0, y: 0, z: 0 };
  readonly sensorDir = new THREE.Vector3(0, -1, 0);
  /** The ground point the sensor stares at (an area lock), or null. */
  stare: { x: number; y: number; z: number } | null = null;
  /** Sensor field of view, degrees: wide, medium, narrow. */
  static readonly SENSOR_FOV = [44, 16, 5.5];
  sensorFov = 16;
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

  /**
   * On foot: free aim, from the soldier's own eyes or over the shoulder. With the sights up the
   * view always goes to the eyes. The game fills this in before each update; null in a vehicle.
   */
  foot: FootView | null = null;
  /** Vertical turn the recoil has added and is easing back out of the aim. */
  private climb = 0;
  /** How far the view is out over the shoulder (0 at the eyes, 1 behind). */
  private out = 0;
  get shoulder(): number {
    return this.foot ? this.out : 0;
  }

  /** Flying a drone: the view is from its camera, wide and tipping with it. The game fills this in each frame; null otherwise. */
  drone: { x: number; y: number; z: number; roll: number; shake: number } | null = null;

  /** The muzzle threw the view: `up` and `side` in radians; part of it comes back by itself. */
  recoil(up: number, side: number): void {
    this.aimPitch = Math.min(1.45, this.aimPitch + up);
    this.aimYaw += side;
    this.climb += up * 0.7;
  }

  /** Turn the aim by this much, radians: a soldier's breathing. */
  nudge(x: number, y: number): void {
    this.aimYaw += x;
    this.aimPitch = Math.max(-1.45, Math.min(1.45, this.aimPitch + y));
  }

  /** The interior is in view: a cockpit, or a ground vehicle's crew station (not its sight). */
  get inside(): boolean {
    return !this.foot && !this.drone && this.mode === 'cockpit' && !((this.freeAim || this.gunship) && this.sight);
  }

  /** The gunship's sensor view is up. */
  get sensor(): boolean {
    return this.gunship && this.mode === 'cockpit' && this.sight;
  }

  /** Step the sensor's zoom (+1 narrower, −1 wider), round the three fields of view. */
  zoomSensor(step: number): void {
    const F = CameraRig.SENSOR_FOV;
    let i = F.findIndex((f) => f <= this.sensorFov + 0.01);
    if (i < 0) i = F.length - 1;
    i = step > 0 ? (i + 1) % F.length : (i + F.length - 1) % F.length;
    this.sensorFov = F[i];
  }

  /** The view as last shown, taken from the vehicle, while it eases over to another way of following (1 → 0). */
  private readonly from = { x: 0, y: 0, z: 0, q: new THREE.Quaternion(), fov: 62 };
  private carry = 0;

  /** The vehicle changed shape: ease from what is on screen now to how the new shape is followed. */
  handover(pos: Vec3, still: boolean): void {
    const cam = this.engine.camera, w = this.world, f = this.from;
    f.x = w.x - pos.x; f.y = w.y - pos.y; f.z = w.z - pos.z;
    f.q.copy(cam.quaternion);
    f.fov = cam.fov;
    this.snap = true;
    this.carry = still ? 0 : 1;
  }

  /** Jump straight to the target on the next update (after a spawn or a mode change). */
  /** Go straight to where the view should be, without swinging there. */
  snapTo(): void {
    this.snap = true;
  }

  reset(): void {
    this.snap = true;
    this.carry = 0;
    this.lookYaw = this.lookPitch = this.vYaw = this.vPitch = 0;
  }

  next(): CameraMode {
    if (this.foot) {
      this.mode = this.mode === 'cockpit' ? 'chase' : 'cockpit';
      return this.mode;
    }
    if (!this.foot && (this.freeAim || this.gunship) && this.mode === 'cockpit' && !this.sight) this.sight = true;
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
    if (this.drone) {
      this.aimYaw += dx * 0.0034;
      this.aimPitch = THREE.MathUtils.clamp(this.aimPitch - dy * 0.0034, -1.45, 1.1);
      return;
    }
    if (this.sensor) {
      this.slew(dx, dy);
      return;
    }
    if (this.foot) {
      const k = 0.0032 * (this.engine.camera.fov / 68);
      this.aimYaw += dx * k;
      this.aimPitch = THREE.MathUtils.clamp(this.aimPitch - dy * k, -1.45, 1.45);
      // Pulling the muzzle back down by hand: that much less to give back.
      if (dy > 0) this.climb = Math.max(0, this.climb - dy * k);
      return;
    }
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
    this.place(dt, pos, q, heading, rotorRadius, eye, vibration, time);
    if (this.carry <= 0) return;
    this.carry = Math.max(0, this.carry - dt / 0.9);
    const k = THREE.MathUtils.smootherstep(this.carry, 0, 1), cam = this.engine.camera, w = this.world, f = this.from;
    w.x += (pos.x + f.x - w.x) * k;
    w.y += (pos.y + f.y - w.y) * k;
    w.z += (pos.z + f.z - w.z) * k;
    this.engine.toScene(w.x, w.y, w.z, cam.position);
    cam.quaternion.slerp(f.q, k);
    cam.fov += (f.fov - cam.fov) * k;
    cam.updateProjectionMatrix();
  }

  private place(dt: number, pos: Vec3, q: Quat, heading: number, rotorRadius: number, eye: THREE.Vector3, vibration: number, time: number): void {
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
    const near = this.inside || this.foot || this.drone ? this.insideNear : this.baseNear;
    if (cam.near !== near) {
      cam.near = near;
      cam.updateProjectionMatrix();
    }

    if (this.drone) {
      this.droneView(this.drone, time);
      return;
    }
    if (this.foot) {
      this.onFoot(dt, pos, this.foot, sx, sy);
      return;
    }
    if (this.gunship) this.aimSensor(dt, pos, q, heading);
    if (this.sensor) {
      this.sensorView();
      return;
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
    if (this.snap || this.carry > 0 || this.mode === 'orbit') {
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

  /**
   * Slew the sensor by a mouse movement: the line of sight turns (slower when zoomed in). Locked,
   * the stare point moves to where the turned line meets the ground plane under it.
   */
  private slew(dx: number, dy: number): void {
    const k = 0.0042 * (this.sensorFov / 62);
    const d = this.sensorDir;
    let yaw = Math.atan2(d.x, -d.z), pitch = Math.asin(THREE.MathUtils.clamp(d.y, -1, 1));
    yaw += dx * k;
    pitch = THREE.MathUtils.clamp(pitch - dy * k, -1.55, 0.35);
    const st = this.stare;
    if (st) {
      const p = this.sensorPos;
      const fx = Math.sin(yaw) * Math.cos(pitch), fy = Math.sin(pitch), fz = -Math.cos(yaw) * Math.cos(pitch);
      // Below a shallow depression the line runs off to the horizon: keep the point within 12 km.
      const t = fy < -0.02 ? Math.min(12000, (p.y - st.y) / -fy) : 12000;
      st.x = p.x + fx * t;
      st.z = p.z + fz * t;
      st.y = Math.max(0, this.ground(st.x, st.z));
      return;
    }
    this.aimYaw = yaw;
    this.aimPitch = pitch;
  }

  /**
   * Where the sensor is and what it looks at. Locked, at the stare point; in its own view, along
   * the world angles the mouse sets; otherwise slaved to the guns' line out of the left side.
   */
  private aimSensor(dt: number, pos: Vec3, q: Quat, heading: number): void {
    this.q.set(q.x, q.y, q.z, q.w);
    this.v.copy(this.sensorAt).applyQuaternion(this.q);
    const p = this.sensorPos;
    p.x = pos.x + this.v.x;
    p.y = pos.y + this.v.y;
    p.z = pos.z + this.v.z;
    const d = this.sensorDir, st = this.stare;
    if (st) {
      d.set(st.x - p.x, st.y - p.y, st.z - p.z).normalize();
      this.aimYaw = Math.atan2(d.x, -d.z);
      this.aimPitch = Math.asin(THREE.MathUtils.clamp(d.y, -1, 1));
      return;
    }
    if (!this.sensor) {
      // Slaved: abeam to the left and well down, the way the guns point.
      const wantYaw = heading - Math.PI / 2, wantPitch = -0.5;
      const k = 1 - Math.exp(-dt * 4);
      this.aimYaw += Math.atan2(Math.sin(wantYaw - this.aimYaw), Math.cos(wantYaw - this.aimYaw)) * k;
      this.aimPitch += (wantPitch - this.aimPitch) * k;
    }
    const y = this.aimYaw, pt = this.aimPitch;
    d.set(Math.sin(y) * Math.cos(pt), Math.sin(pt), -Math.cos(y) * Math.cos(pt));
  }

  /** The sensor's own picture: from the turret, along its line of sight, the horizon level. */
  private sensorView(): void {
    const cam = this.engine.camera, p = this.sensorPos, d = this.sensorDir;
    const w = this.world;
    w.x = p.x; w.y = p.y; w.z = p.z;
    this.engine.toScene(p.x, p.y, p.z, cam.position);
    this.engine.toScene(p.x + d.x * 100, p.y + d.y * 100, p.z + d.z * 100, this.v);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.v);
    if (cam.fov !== this.sensorFov) {
      cam.fov = this.sensorFov;
      cam.updateProjectionMatrix();
    }
    this.snap = false;
  }

  /** The drone's own picture: a wide lens that tips with the airframe and trembles with its motors. */
  private droneView(d: NonNullable<CameraRig['drone']>, time: number): void {
    const cam = this.engine.camera, w = this.world, cp = Math.cos(this.aimPitch);
    w.x = d.x; w.y = d.y; w.z = d.z;
    this.engine.toScene(d.x, d.y, d.z, cam.position);
    this.engine.toScene(d.x + Math.sin(this.aimYaw) * cp * 100, d.y + Math.sin(this.aimPitch) * 100, d.z - Math.cos(this.aimYaw) * cp * 100, this.v);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.v);
    cam.rotateZ(-d.roll + Math.sin(time * 71) * d.shake);
    cam.rotateX(Math.sin(time * 83 + 2) * d.shake);
    if (cam.fov !== 84) {
      cam.fov = 84;
      cam.updateProjectionMatrix();
    }
    this.snap = true;
  }

  /** From a soldier's eyes, or over the right shoulder and clear of whatever is behind them. */
  private onFoot(dt: number, pos: Vec3, f: FootView, sx: number, sy: number): void {
    const cam = this.engine.camera, w = this.world;
    if (this.climb > 0) {
      const d = this.climb * Math.min(1, dt * 5.5);
      this.climb -= d;
      this.aimPitch = Math.max(-1.45, this.aimPitch - d);
    }
    const yaw = this.aimYaw, pitch = this.aimPitch, cp = Math.cos(pitch);
    const fx = Math.sin(yaw) * cp, fy = Math.sin(pitch), fz = -Math.cos(yaw) * cp;
    if (f.ride) {
      const R = f.ride, back = 6 + R.size * 1.5;
      w.x = R.x - fx * back;
      w.z = R.z - fz * back;
      w.y = Math.max(R.y + 1.5 + R.size * 0.2 - fy * back, Math.max(0, this.ground(w.x, w.z)) + 0.8);
      this.out = 1;
      this.snap = false;
      this.engine.toScene(w.x + sx, w.y + sy, w.z, cam.position);
      this.engine.toScene(w.x + fx * 100, w.y + fy * 100, w.z + fz * 100, this.v);
      cam.up.set(0, 1, 0);
      cam.lookAt(this.v);
      if (cam.fov !== 68) {
        cam.fov = 68;
        cam.updateProjectionMatrix();
      }
      return;
    }
    const rx = Math.cos(yaw), rz = Math.sin(yaw);
    const back = this.mode === 'cockpit' ? 0 : (1 - f.aim) * (f.down ? 1.7 : 1);
    this.out = this.snap ? back : this.out + (back - this.out) * Math.min(1, dt * 14);
    const o = this.out < 0.004 ? 0 : this.out;
    w.x = pos.x; w.y = f.eyeY; w.z = pos.z;
    if (o > 0) {
      // Out to the side first, then back: neither may go into a wall.
      const step = (dx: number, dy: number, dz: number) => {
        const k = f.clear(w.x, w.y, w.z, dx, dy, dz);
        w.x += dx * k; w.y += dy * k; w.z += dz * k;
      };
      step(rx * 0.5 * o, 0.12 * o, rz * 0.5 * o);
      step(-fx * 2.5 * o, -fy * 2.5 * o + 0.1 * o, -fz * 2.5 * o);
      const floor = Math.max(0, this.ground(w.x, w.z)) + 0.3;
      if (w.y < floor) w.y = floor;
    } else {
      w.x += rx * f.swayX; w.z += rz * f.swayX;
      w.y += f.swayY;
    }
    this.snap = false;
    this.engine.toScene(w.x + sx * 0.5, w.y + sy * 0.5, w.z, cam.position);
    this.engine.toScene(w.x + fx * 100, w.y + fy * 100, w.z + fz * 100, this.v);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.v);
    const fov = 68 + (f.fov - 68) * f.aim + 5 * f.rush;
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = fov;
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
    if (this.snap || this.carry > 0) {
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
