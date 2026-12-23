import * as THREE from 'three';
import type { ArmLook, HandArm } from '../data/arms';
import type { Hands } from '../game/hands';
import { armGeometry, armModel } from './armModels';
import type { Engine } from './engine';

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

/** From the hip: where the grip sits in view, and how the weapon is turned (pitch, yaw, roll). */
const HIP: Record<ArmLook, { at: [number, number, number]; turn: [number, number, number] }> = {
  rifle: { at: [0.13, -0.135, -0.33], turn: [0.012, 0.035, 0.03] },
  launcher: { at: [0.17, -0.09, -0.34], turn: [0.02, 0.03, 0] },
  seeker: { at: [0.17, -0.07, -0.36], turn: [0.02, 0.03, 0] },
};
/** How far ahead of the eye the sight sits when aiming. */
const RELIEF: Record<ArmLook, number> = { rifle: 0.17, launcher: 0.36, seeker: 0.4 };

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

const smooth = (a: number, b: number, x: number): number => THREE.MathUtils.smoothstep(x, a, b);

/** The weapon and gloves in front of a soldier's eyes: held to the camera, swaying, kicking and reloading. */
export class HandsView {
  private readonly root = new THREE.Group();
  private readonly gun = new THREE.Group();
  private readonly right: THREE.Mesh;
  private readonly left: THREE.Mesh;
  private readonly bodies = new Map<ArmLook, { body: THREE.Mesh; mag: THREE.Mesh | null; lens: THREE.Group | null }>();
  private readonly metal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.28, side: THREE.DoubleSide });
  private readonly cloth = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  private readonly dot = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 0.25, 0.12), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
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
  /** Where the muzzle is in the scene, once drawn. */
  readonly muzzle = new THREE.Vector3();

  constructor(engine: Engine) {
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
    this.root.add(this.gun);
    this.root.visible = false;
    engine.camera.add(this.root);
    this.root.traverse((o) => (o.frustumCulled = false));
  }

  private body(look: ArmLook) {
    let b = this.bodies.get(look);
    if (!b) {
      const m = armModel(look);
      const body = new THREE.Mesh(m.body, this.metal), mag = m.mag && new THREE.Mesh(m.mag, this.metal);
      let lens: THREE.Group | null = null;
      if (m.lens) {
        lens = new THREE.Group();
        const glass = new THREE.Mesh(new THREE.CircleGeometry(m.lens.r, 24), new THREE.MeshBasicMaterial({ color: 0x5f86a0, transparent: true, opacity: 0.09, depthWrite: false }));
        const dot = new THREE.Mesh(new THREE.CircleGeometry(0.00052, 14), this.dot);
        dot.position.z = 0.001;
        lens.add(glass, dot);
        lens.position.set(...m.lens.at);
      }
      b = { body, mag, lens };
      for (const o of [body, mag, lens]) if (o) {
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
      for (const [look, b] of this.bodies) for (const o of [b.body, b.mag, b.lens]) if (o) o.visible = look === a.look;
      const b = this.body(a.look);
      for (const o of [b.body, b.mag, b.lens]) if (o) o.visible = true;
      this.fired = h.fired;
    }
    this.root.visible = f.show;
    if (h.fired < this.fired) this.fired = h.fired;
    if (h.fired > this.fired) {
      const heavy = a.look === 'rifle' ? 1 : 4;
      this.back.v += 1.5 * heavy * (1 - 0.35 * f.aim);
      this.up.v += (a.look === 'rifle' ? 1.7 : 5) * (1 - 0.55 * f.aim);
      this.roll.v += (Math.random() - 0.5) * 3.4 * heavy * (1 - 0.5 * f.aim);
      this.fired = h.fired;
      this.flashT = a.look === 'seeker' ? 0 : 0.045;
      this.flash.rotation.z = Math.random() * Math.PI;
      this.flash.scale.setScalar(a.look === 'rifle' ? 0.75 + Math.random() * 0.5 : 2.6);
    }
    const back = this.back.step(dt, 0), up = this.up.step(dt, 0), roll = this.roll.step(dt, 0);
    if (!f.show || first) {
      if (!f.show) return;
    }
    const M = armModel(a.look), hip = HIP[a.look], k = f.aim * f.aim * (3 - 2 * f.aim), free = 1 - k;
    // The weapon trails the turn of the view a little, and swings with the steps.
    const rate = dt > 0 ? 1 / Math.max(dt, 1 / 120) : 0;
    const lx = this.lagX.step(dt, THREE.MathUtils.clamp(f.turnX * rate * 0.011, -0.055, 0.055)), ly = this.lagY.step(dt, THREE.MathUtils.clamp(f.turnY * rate * 0.011, -0.04, 0.04));
    const run = this.run.step(dt, f.sprinting ? 1 : 0), air = this.air.step(dt, f.loose ? 1 : 0);
    const wall = this.wall.step(dt, THREE.MathUtils.clamp((0.95 - f.clear) / 0.6, 0, 1));
    const walk = f.still ? 0 : Math.min(1, f.speed / 3.6) * (1 - 0.86 * k), t = this.clock;
    const breathe = f.still ? 0 : 1 - 0.75 * k;
    const bx = Math.sin(f.gait) * 0.0085 * walk * (1 + run), by = -Math.abs(Math.cos(f.gait)) * 0.0095 * walk * (1 + 0.7 * run) + Math.sin(t * 1.5) * 0.0014 * breathe;
    // Up from below when drawn; down and tilted while reloading.
    const down = 1 - smooth(0, 1, 1 - h.drawing / a.draw);
    const r = h.reloading > 0 ? 1 - h.reloading / a.reload : 1;
    const work = h.reloading > 0 ? smooth(0, 0.16, r) * (1 - smooth(0.84, 1, r)) : 0;
    const swap = a.look !== 'rifle' && h.reloading > 0 ? Math.sin(Math.PI * THREE.MathUtils.clamp((r - 0.1) / 0.75, 0, 1)) : 0;
    const G = this.gun;
    G.position.set(
      THREE.MathUtils.lerp(hip.at[0], -M.sight[0], k) + bx - lx * 0.35 * free - 0.02 * work - 0.05 * run,
      THREE.MathUtils.lerp(hip.at[1], -M.sight[1], k) + by - ly * 0.3 * free - 0.42 * down - 0.025 * work - 0.5 * swap - 0.03 * run - 0.05 * wall + 0.02 * air,
      THREE.MathUtils.lerp(hip.at[2], -RELIEF[a.look] - M.sight[2], k) + Math.min(0.09, back * 0.55) + 0.16 * wall + 0.05 * run,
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
    this.left.rotation.set(a.look === 'rifle' ? 0.5 : -0.12, a.look === 'rifle' ? 0.3 : 0, a.look === 'rifle' ? -0.5 : 0);
    if (mag) {
      // Off the handguard to the magazine, out and away with it, back with a full one, slapped home.
      const reach = smooth(0.05, 0.2, r) * (1 - smooth(0.8, 0.97, r)) * (h.reloading > 0 ? 1 : 0);
      const out = h.reloading > 0 ? smooth(0.2, 0.42, r) * (1 - smooth(0.5, 0.74, r)) : 0;
      const slap = h.reloading > 0 ? Math.max(0, 1 - Math.abs(r - 0.76) / 0.045) : 0;
      mag.position.set(-0.05 * out, -0.36 * out + 0.004 * slap, 0.12 * out);
      mag.rotation.set(-0.5 * out, 0, 0.3 * out);
      this.left.position.lerp(this.tmp.set(-0.012 - 0.05 * out, -0.165 - 0.36 * out, -0.09 + 0.12 * out), reach);
      this.left.rotation.x += 0.35 * reach;
      this.left.rotation.z += 0.3 * reach;
      G.position.y += 0.006 * slap;
      G.rotation.x += 0.03 * slap;
    }
    this.dot.opacity = smooth(0.75, 1, f.aim);
    this.flashT -= dt;
    this.flash.visible = this.flashT > 0;
    this.flash.position.set(...M.muzzle);
    this.flash.rotation.x = 0;
  }
  private readonly tmp = new THREE.Vector3();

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
