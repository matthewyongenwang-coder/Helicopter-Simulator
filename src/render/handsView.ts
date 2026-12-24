import * as THREE from 'three';
import { isTube, type ArmLook, type HandArm } from '../data/arms';
import type { Hands } from '../game/hands';
import { armGeometry, armModel } from './armModels';
import type { Engine } from './engine';
import { clothe } from './soldierModel';

export interface HandsFrame {
  dt: number;
  hands: Hands;
  /** In first person, alive, and not looking at a map: the weapon is drawn. */
  show: boolean;
  /** How far the sights are up, 0 to 1. */
  aim: number;
  /** Walking speed over the ground, stride phase, and off the ground or swimming. */
  speed: number;
  gait: number;
  loose: boolean;
  sprinting: boolean;
  /** The view's turn this frame, radians (right and up positive). */
  turnX: number;
  turnY: number;
  /** Clear air ahead of the eye, m: close to a wall the weapon is held back. */
  clear: number;
  still: boolean;
}

/** A value on a spring: smooth, takes a push, never jumps. */
class Spring {
  x = 0;
  v = 0;
  constructor(private k: number, private z: number) {}
  step(dt: number, to: number): number {
    // Small fixed steps: a slow frame must not make it ring.
    for (let t = dt; t > 0; t -= 1 / 120) {
      const h = Math.min(t, 1 / 120);
      this.v += (this.k * (to - this.x) - 2 * this.z * Math.sqrt(this.k) * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

/** Spent cases drawn at once. */
const CASES = 14;

const smooth = (a: number, b: number, x: number): number => THREE.MathUtils.smoothstep(x, a, b);

/** The weapon and gloves in front of a soldier's eyes: held to the camera, swaying, kicking and reloading. */
export class HandsView {
  private readonly root = new THREE.Group();
  private readonly gun = new THREE.Group();
  private readonly right: THREE.Mesh;
  private readonly left: THREE.Mesh;
  private readonly bodies = new Map<ArmLook, { body: THREE.Mesh; mag: THREE.Mesh | null; bolt: THREE.Mesh | null; lens: THREE.Group | null }>();
  private readonly metal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.28, side: THREE.DoubleSide });
  private readonly cloth = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  /** Spent cases in the air beside the weapon. */
  private readonly brass: THREE.InstancedMesh;
  private readonly cases = Array.from({ length: CASES }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), turn: new THREE.Euler(), spin: 0, size: 0, long: 1, left: 0 }));
  private nextCase = 0;
  /** A pump gun throws its case out when the fore-end comes back, not when it fires. */
  private owed = 0;
  /** How far down for loading shells, eased: it stays there from one to the next. */
  private low = 0;
  private readonly dot = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 0.25, 0.12), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  private readonly black = new THREE.MeshBasicMaterial({ color: 0x0b0c0d, side: THREE.DoubleSide });
  private readonly flash: THREE.Mesh;
  private flashT = 0;
  private shown: HandArm | null = null;
  private fired = 0;
  private readonly back = new Spring(420, 0.55);
  private readonly up = new Spring(300, 0.5);
  private readonly roll = new Spring(260, 0.5);
  private readonly lagX = new Spring(150, 0.85);
  private readonly lagY = new Spring(150, 0.85);
  private readonly run = new Spring(90, 1);
  private readonly wall = new Spring(140, 1);
  private readonly air = new Spring(120, 0.8);
  private clock = 0;
  /** Seconds since the last shot. */
  private since = 9;
  /** Where the muzzle is in the scene, once drawn. */
  readonly muzzle = new THREE.Vector3();

  constructor(engine: Engine) {
    this.cloth.onBeforeCompile = (sh) => clothe(sh, '0.2');
    this.right = new THREE.Mesh(armGeometry(1), this.cloth);
    this.left = new THREE.Mesh(armGeometry(-1), this.cloth);
    // The flash: three crossed blades of light, turned a little differently for every shot.
    const g = new THREE.BufferGeometry(), v: number[] = [];
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), w = 0.012;
      v.push(-s * w, c * w, 0, s * w, -c * w, 0, c * 0.085, s * 0.085, -0.03);
      v.push(-s * w, c * w, 0.01, s * w, -c * w, 0.01, c * 0.03, s * 0.03, -0.17);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    this.flash = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 5.2, 2), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
    this.flash.visible = false;
    this.gun.add(this.right, this.left, this.flash);
    this.brass = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 8).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.55 }), CASES);
    for (let i = 0; i < CASES; i++) this.brass.setColorAt(i, this.tint);
    this.brass.count = 0;
    this.root.add(this.gun, this.brass);
    this.root.visible = false;
    engine.camera.add(this.root);
    this.root.traverse((o) => (o.frustumCulled = false));
  }

  private body(look: ArmLook) {
    let b = this.bodies.get(look);
    if (!b) {
      const m = armModel(look);
      const body = new THREE.Mesh(m.body, this.metal), mag = m.mag && new THREE.Mesh(m.mag, this.metal), bolt = m.bolt ? new THREE.Mesh(m.bolt.part, this.metal) : null;
      let lens: THREE.Group | null = null;
      if (m.lens) {
        lens = new THREE.Group();
        const glass = new THREE.Mesh(new THREE.CircleGeometry(m.lens.r, 24), new THREE.MeshBasicMaterial({ color: 0x5f86a0, transparent: true, opacity: 0.09, depthWrite: false }));
        const dot = new THREE.Mesh(new THREE.CircleGeometry(0.00052, 14), this.dot);
        dot.position.z = 0.001;
        // Matt black inside and round the eyepiece: painted metal would shine white seen this flat.
        // (Inside the tube's flat sides, or its corners would show through.)
        const R = m.lens.r - 0.0008, sleeve = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.053, 28, 1, true).rotateX(Math.PI / 2), this.black);
        const rim = new THREE.Mesh(new THREE.RingGeometry(R - 0.0001, R + 0.0054, 28), this.black);
        sleeve.position.z = 0.008;
        rim.position.z = 0.0348;
        lens.add(glass, dot, sleeve, rim);
        lens.position.set(...m.lens.at);
      }
      b = { body, mag, bolt, lens };
      for (const o of [body, mag, bolt, lens]) if (o) {
        o.traverse((x) => (x.frustumCulled = false));
        this.gun.add(o);
      }
      this.bodies.set(look, b);
    }
    return b;
  }

  update(f: HandsFrame): void {
    const h = f.hands, a = h.arm, dt = f.dt, first = this.shown === null;
    this.clock += dt;
    if (a !== this.shown) {
      this.shown = a;
      for (const [look, b] of this.bodies) for (const o of [b.body, b.mag, b.bolt, b.lens]) if (o) o.visible = look === a.look;
      const b = this.body(a.look);
      for (const o of [b.body, b.mag, b.bolt, b.lens]) if (o) o.visible = true;
      this.fired = h.fired;
    }
    // Through a telescopic sight there is only the picture in it.
    this.root.visible = f.show && !(a.scope && f.aim > 0.72);
    this.since += dt;
    if (h.fired < this.fired) this.fired = h.fired;
    if (h.fired > this.fired) {
      const heavy = armModel(a.look).jump, burst = armModel(a.look).flash;
      this.since = 0;
      this.back.v += 1.5 * heavy * (1 - 0.35 * f.aim);
      this.up.v += Math.min(5, 1.7 * heavy) * (1 - 0.55 * f.aim);
      this.roll.v += (Math.random() - 0.5) * 3.4 * heavy * (1 - 0.5 * f.aim);
      this.fired = h.fired;
      this.flashT = burst > 0 ? 0.045 : 0;
      this.flash.rotation.z = Math.random() * Math.PI;
      this.flash.scale.setScalar(burst * (0.75 + Math.random() * 0.5));
      this.owed = armModel(a.look).pump ? 0.27 : 0.012;
    }
    if (this.owed > 0 && (this.owed -= dt) <= 0) this.eject(a);
    this.fall(dt);
    const back = this.back.step(dt, 0), up = this.up.step(dt, 0), roll = this.roll.step(dt, 0);
    if (!f.show || first) {
      if (!f.show) return;
    }
    const M = armModel(a.look), hip = M.hip, k = f.aim * f.aim * (3 - 2 * f.aim), free = 1 - k;
    // The weapon trails the turn of the view a little, and swings with the steps.
    const rate = dt > 0 ? 1 / Math.max(dt, 1 / 120) : 0;
    const lx = this.lagX.step(dt, THREE.MathUtils.clamp(f.turnX * rate * 0.011, -0.055, 0.055)), ly = this.lagY.step(dt, THREE.MathUtils.clamp(f.turnY * rate * 0.011, -0.04, 0.04));
    const run = this.run.step(dt, f.sprinting ? 1 : 0), air = this.air.step(dt, f.loose ? 1 : 0);
    const wall = this.wall.step(dt, THREE.MathUtils.clamp((0.95 - f.clear) / 0.6, 0, 1));
    const walk = f.still ? 0 : Math.min(1, f.speed / 3.6) * (1 - 0.86 * k), t = this.clock;
    const breathe = f.still ? 0 : 1 - 0.75 * k;
    const bx = Math.sin(f.gait) * 0.0085 * walk * (1 + run), by = -Math.abs(Math.cos(f.gait)) * 0.0095 * walk * (1 + 0.7 * run) + Math.sin(t * 1.5) * 0.0014 * breathe;
    // Up from below when drawn; down and tilted while reloading.
    const down = 1 - smooth(0, 1, Math.max(0, 1 - h.drawing / a.draw));
    const on = h.reloading > 0, all = on ? 1 - h.reloading / h.reloadTime : 1;
    // Of an empty weapon the last part is working the bolt; before that it goes like any other.
    const spent = on ? h.reloadTime - h.reloading : 0, r = on ? Math.min(1, spent / a.reload) : 1;
    const rack = on && h.dry && a.rack > 0 && !a.shells ? THREE.MathUtils.clamp((spent - a.reload * 0.92) / (a.rack * 0.9), 0, 1) : 0;
    this.low += ((on && a.shells ? 1 : 0) - this.low) * Math.min(1, dt * 10);
    const work = a.shells ? this.low : on ? smooth(0, 0.16, all) * (1 - smooth(0.84, 1, all)) : 0;
    const swap = isTube(a.look) && h.reloading > 0 ? Math.sin(Math.PI * THREE.MathUtils.clamp((r - 0.1) / 0.75, 0, 1)) : 0;
    const G = this.gun;
    G.position.set(
      THREE.MathUtils.lerp(hip.at[0], -M.sight[0], k) + bx - lx * 0.35 * free - 0.02 * work - 0.05 * run,
      THREE.MathUtils.lerp(hip.at[1], -M.sight[1], k) + by - ly * 0.3 * free - 0.42 * down - 0.025 * work - 0.5 * swap - 0.03 * run - 0.05 * wall + 0.02 * air,
      THREE.MathUtils.lerp(hip.at[2], -M.relief - M.sight[2], k) + Math.min(0.09, back * 0.55) + 0.16 * wall + 0.05 * run,
    );
    G.rotation.set(
      hip.turn[0] * free + up * 0.4 * (1 - 0.7 * k) - 0.9 * down + ly * 0.8 * free + 0.18 * work + 0.55 * wall + 0.1 * air - 0.12 * run + Math.sin(t * 0.9) * 0.0022 * breathe,
      hip.turn[1] * free + lx * 0.8 * free + 0.62 * run + 0.22 * work + Math.cos(t * 0.7) * 0.0022 * breathe,
      hip.turn[2] * free + roll * 0.05 + bx * 1.6 + 0.36 * work - 0.1 * run,
      'YXZ',
    );
    this.right.position.set(...M.right);
    this.right.rotation.set(-0.12, 0, 0);
    const mag = this.body(a.look).mag;
    this.left.position.set(...M.left);
    this.left.rotation.set(...M.hold);
    if (mag && M.pump) {
      // The fore-end back and home again after a shot; shells pushed in one after another.
      const s = this.since, home = on && h.dry ? Math.sin(Math.PI * smooth(0.82, 1, all)) : 0;
      const slide = on ? home : smooth(0.16, 0.3, s) * (1 - smooth(0.36, 0.52, s));
      const busy = this.low * (1 - home), push = 0.5 + 0.5 * Math.cos(r * Math.PI * 2);
      mag.position.set(0, 0, 0.085 * slide);
      this.left.position.z += 0.085 * slide;
      this.left.position.lerp(this.tmp.set(M.magAt![0], M.magAt![1] - 0.09 * push, M.magAt![2] + 0.05 * push), busy);
      G.rotation.z += 0.25 * busy;
      G.position.z += 0.02 * slide;
    } else if (mag) {
      // Off the handguard to the magazine, out and away with it, back with a full one, slapped home.
      const reach = smooth(0.05, 0.2, r) * (1 - smooth(0.8, 0.97, r)) * (h.reloading > 0 ? 1 : 0);
      const out = h.reloading > 0 ? smooth(0.2, 0.42, r) * (1 - smooth(0.5, 0.74, r)) : 0;
      const slap = h.reloading > 0 ? Math.max(0, 1 - Math.abs(r - 0.76) / 0.045) : 0;
      mag.position.set(-0.05 * out, -0.36 * out + 0.004 * slap, 0.12 * out);
      mag.rotation.set(-0.5 * out, 0, 0.3 * out);
      this.left.position.lerp(this.tmp.set(M.magAt![0] - 0.05 * out, M.magAt![1] - 0.36 * out, M.magAt![2] + 0.12 * out), reach);
      this.left.rotation.x += 0.35 * reach;
      this.left.rotation.z += 0.3 * reach;
      G.position.y += 0.006 * slap;
      G.rotation.x += 0.03 * slap;
    }
    const bolt = this.body(a.look).bolt;
    if (bolt && M.bolt) {
      // Back and home again within a shot; back and held on an empty magazine until it is let go; pulled by hand if it was not.
      const shot = Math.max(0, 1 - Math.abs(this.since - 0.026) / 0.03), empty = M.bolt.locks && h.mags[h.i] <= 0 && this.since > 0.026 && (!on || h.dry);
      const pull = Math.sin(Math.PI * Math.min(1, rack * 1.25));
      bolt.position.z = M.bolt.back * (empty ? 1 - smooth(0.55, 0.7, rack) : Math.max(shot, M.bolt.locks ? 0 : pull));
      if (rack > 0) {
        // The hand goes to it and the weapon rolls over to meet the hand.
        const reach = Math.sin(Math.PI * Math.min(1, rack));
        this.left.position.lerp(this.tmp.set(-0.03, 0.035, 0.06 + 0.05 * pull), reach);
        G.rotation.z -= 0.22 * reach;
        G.position.z += 0.012 * smooth(0.55, 0.62, rack) * (1 - smooth(0.62, 0.8, rack));
      }
    }
    this.dot.opacity = smooth(0.75, 1, f.aim);
    this.flashT -= dt;
    this.flash.visible = this.flashT > 0;
    this.flash.position.set(...M.muzzle);
    this.flash.rotation.x = 0;
  }
  private readonly tmp = new THREE.Vector3();
  private readonly tint = new THREE.Color(0xc79a4a);
  private readonly turn = new THREE.Quaternion();
  private readonly mat = new THREE.Matrix4();

  /** A spent case out of the port: to the right, up and forward, turning over. */
  private eject(a: HandArm): void {
    const port = armModel(a.look).port;
    if (!port || !this.root.visible) return;
    const i = this.nextCase, c = this.cases[i], R = Math.random;
    this.nextCase = (i + 1) % CASES;
    this.gun.updateMatrix();
    c.p.set(...port).applyMatrix4(this.gun.matrix);
    c.v.set(1.7 + R() * 0.7, 0.8 + R() * 0.5, -0.9 - R() * 0.5);
    c.turn.set(R() * 0.5, R() * 0.5, 0);
    c.spin = 14 + R() * 16;
    const shell = !!a.shells;
    // A little under life size: this close to the eye they would fill the view.
    c.size = shell ? 0.007 : a.caliber > 7 && a.caliber < 8 ? 0.0042 : 0.0032;
    c.long = shell ? 0.044 : a.look === 'pistol' ? 0.013 : a.look === 'smg' ? 0.02 : 0.031;
    c.left = 0.7;
    this.brass.setColorAt(i, this.tint.setHex(shell ? 0x9c2c20 : 0xc79a4a));
    if (this.brass.instanceColor) this.brass.instanceColor.needsUpdate = true;
  }

  private fall(dt: number): void {
    let any = false;
    this.cases.forEach((c, i) => {
      if (c.left > 0) {
        any = true;
        c.left -= dt;
        c.v.y -= 9.81 * dt;
        c.p.addScaledVector(c.v, dt);
        c.turn.y += c.spin * dt;
        c.turn.x += c.spin * 0.6 * dt;
      }
      const s = c.left > 0 ? 1 : 0;
      this.brass.setMatrixAt(i, this.mat.compose(c.p, this.turn.setFromEuler(c.turn), this.tmp.set(c.size * s, c.size * s, c.long * s)));
    });
    this.brass.count = any ? CASES : 0;
    if (any) this.brass.instanceMatrix.needsUpdate = true;
  }

  hide(): void {
    this.root.visible = false;
    this.shown = null;
  }

  /** The muzzle in the scene as drawn (first person only). */
  muzzleAt(out: THREE.Vector3): THREE.Vector3 {
    const M = this.shown ? armModel(this.shown.look) : null;
    this.gun.updateWorldMatrix(true, false);
    return this.gun.localToWorld(out.set(...(M?.muzzle ?? [0, 0, -0.5])));
  }
}
