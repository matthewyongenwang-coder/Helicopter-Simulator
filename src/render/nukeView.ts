import * as THREE from 'three';
import { NUKE } from '../data/nuke';
import type { NukeBlast, NukeEvent, NukeWar } from '../game/nuke';
import type { Clouds } from './clouds';
import type { Effects } from './effects';
import type { Engine } from './engine';
import { cloudAt, Mushroom, readyNoise } from './mushroom';
import { NOISE_GLSL, noiseUniforms } from './noise';
import { buildNuke, NUKE_SIZE, NukeChute } from './nukeModel';
import { NUKE_FX } from './nukeWarp';
import type { Sky } from './sky';

const ss = THREE.MathUtils.smoothstep;

/**
 * How bright the fireball is `t` seconds after the burst (1 at its height). Two pulses, as they
 * really come: a flash too short to see by, a dip while the shock front hides the fire behind it,
 * then the long second one that does the burning.
 */
export function lampAt(t: number): number {
  if (t < 0) return 0;
  const first = 0.85 * Math.exp(-t / 0.07);
  const second = ss(t, 0.18, 1.7) * (t < 2.4 ? 1 : Math.exp(-(t - 2.4) / 5.5));
  return Math.max(first, second) + 0.022 * ss(t, 2, 8) * Math.exp(-Math.max(0, t - 8) / 26);
}

/** How dirty the sky is with what it threw up (0–1): it thickens for a minute or two, then clears slowly. */
const pallAt = (t: number) => ss(t, 14, 100) * (1 - 0.8 * ss(t, 280, 900));

/** Smoke columns kept going round the camera, and how far out they may stand, m. */
const COLUMNS = 16;
const COLUMN_RANGE = 3600;

interface Column { x: number; y: number; z: number; big: number; due: number; until: number }

/**
 * Everything a nuclear bomb looks like once it has left the bay: the bomb under its parachute, the
 * light, the fireball and its cloud, the shock running out over the ground, and the burning
 * country afterwards. (What the scenery does is nukeWarp.ts; the cloud itself is mushroom.ts.)
 *
 * The fireball is not a new light (that would rebuild every shader mid-game): while it outshines
 * the sun it borrows the sun's, shadows and all.
 */
export class NukeView {
  private readonly bomb = buildNuke();
  private readonly chute = new NukeChute();
  private readonly rig = new THREE.Group();
  /** One cloud for each of the last two bursts. */
  private readonly clouds: { m: Mushroom; of: NukeBlast | null }[] = [];
  private readonly wall: THREE.Mesh;
  private readonly wallU = { uShock: { value: 0 }, uFade: { value: 0 }, uTint: { value: new THREE.Color() }, uFire: { value: 0 }, uLow: { value: new THREE.Color() }, uFog: { value: 0 }, uGzWorld: { value: new THREE.Vector2() } };
  private readonly dome: THREE.Mesh;
  private readonly domeU = { uFade: { value: 0 } };
  private readonly lookAt = new THREE.Quaternion();
  private readonly tmp = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly light = { dir: new THREE.Vector3(), sun: new THREE.Color(), up: new THREE.Color(), low: new THREE.Color(), fog: 0 };
  private sway = 0;
  private clock = 0;
  private columns: Column[] = [];
  /** The sun's own light, for the cloud, while the fireball has borrowed it. */
  private readonly trueSun = { dir: new THREE.Vector3(0, 1, 0), color: new THREE.Color() };
  /** The fireball is the brightest thing in the sky. */
  lit = false;
  /** How white the whole picture goes with the flash (0: not at all; the screen covers what the engine cannot show). */
  white = 0;
  /** Shake for the camera: the ground rolling, then the shock. */
  kick = 0;
  calm = false;

  constructor(private engine: Engine, private effects: Effects, private sky: Sky, private layer: Clouds, private war: NukeWar, private ground: (x: number, z: number) => number) {
    const s = engine.scene;
    this.bomb.root.position.y = 0;
    this.rig.add(this.bomb.root, this.chute.root);
    // The model lies nose to −z: hang it nose down (−y), canopy above.
    this.bomb.root.rotation.x = -Math.PI / 2;
    this.chute.root.position.y = NUKE_SIZE.length / 2;
    this.rig.visible = false;
    s.add(this.rig);
    for (let i = 0; i < 2; i++) {
      const m = new Mushroom(engine);
      s.add(m.mesh);
      this.clouds.push({ m, of: null });
      engine.beforeRender(() => m.render());
    }
    // The front of the shock: a wall of dust and torn-up earth.
    const ring = new THREE.CylinderGeometry(1, 1, 1, 160, 6, true).translate(0, 0.5, 0);
    this.wall = new THREE.Mesh(ring, new THREE.ShaderMaterial({
      uniforms: { ...this.wallU, ...noiseUniforms() }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec3 vP;
        varying vec3 vW;
        void main() {
          vP = position;
          vec4 w = modelMatrix * vec4(position, 1.0);
          vW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        ${NOISE_GLSL}
        uniform float uShock, uFade, uFire, uFog;
        uniform vec3 uTint, uLow;
        varying vec3 vP;
        varying vec3 vW;
        void main() {
          float a = atan(vP.z, vP.x) * uShock;
          // Billows shouldering up out of the front, coarse to fine, leaning back over it as it runs.
          float lean = vP.y * 90.0;
          vec4 n = field4(vec2((a + lean) / 640.0, vP.y * 0.8 - uShock / 1900.0));
          vec4 m = field4(vec2((a - lean) / 210.0, vP.y * 2.4 - uShock / 800.0));
          vec4 k = field4(vec2(a / 74.0, vP.y * 6.5 - uShock / 330.0));
          float puff = n.r * 0.5 + m.g * 0.32 + k.b * 0.18;
          float body = smoothstep(0.0, 0.34, 0.78 - vP.y * 1.15 + (puff - 0.5) * 1.3) * smoothstep(-0.02, 0.05, vP.y);
          float al = body * (0.7 + 0.3 * smoothstep(0.35, 0.6, puff)) * uFade;
          // Thin as you stand in it: no hard sheet across the view.
          float d = distance(vW, cameraPosition);
          al *= smoothstep(40.0, 420.0, d);
          if (al < 0.004) discard;
          vec3 c = uTint * (0.3 + 1.1 * smoothstep(0.25, 0.75, puff)) * (0.62 + 0.55 * vP.y) + vec3(1.0, 0.34, 0.08) * uFire * (1.0 - vP.y);
          float f = 1.0 - exp(-pow(d * uFog, 2.0));
          gl_FragColor = vec4(mix(c, uLow, f), al);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.wall.frustumCulled = false;
    this.wall.renderOrder = 18;
    this.wall.visible = false;
    // The shock in the air: a bubble seen edge on, where the light bends through it.
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 48, 0, Math.PI * 2, 0, Math.PI * 0.52), new THREE.ShaderMaterial({
      uniforms: this.domeU, transparent: true, depthWrite: false, side: THREE.FrontSide,
      vertexShader: 'varying vec3 vN; varying vec3 vV; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vN = normalize(position); vV = cameraPosition - w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: /* glsl */ `
        uniform float uFade;
        varying vec3 vN;
        varying vec3 vV;
        void main() {
          float e = 1.0 - abs(dot(normalize(vV), normalize(vN)));
          float a = (pow(e, 5.0) * 0.4 + pow(e, 22.0) * 0.4) * uFade * smoothstep(-0.02, 0.05, vN.y);
          if (a < 0.004) discard;
          gl_FragColor = vec4(vec3(0.86, 0.9, 0.95), a);
          #include <colorspace_fragment>
        }`,
    }));
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 22;
    this.dome.visible = false;
    s.add(this.wall, this.dome);
  }

  /** Compile everything ahead of the first burst: there is most of a minute while the bomb falls. */
  private ready = false;
  private getReady(): void {
    if (this.ready) return;
    this.ready = true;
    for (const c of this.clouds) void c.m.prepare();
    for (const o of [this.wall, this.dome, this.rig]) {
      const was = o.visible;
      o.visible = true;
      void this.engine.prepare(o);
      o.visible = was;
    }
  }

  /** `cam`: the camera in the world. Before the frame is drawn, after the sky has been set for it. */
  update(dt: number, events: NukeEvent[], cam: { x: number; y: number; z: number }): void {
    const W = this.war, e = this.engine;
    this.clock += dt;
    for (const ev of events) {
      if (ev.type === 'release') this.getReady();
      else if (ev.type === 'burst') {
        this.getReady();
        // The newest burst takes the cloud of the oldest.
        const slot = this.clouds.find((c) => !c.of || !W.blasts.includes(c.of)) ?? this.clouds.reduce((a, b) => (a.of!.t > b.of!.t ? a : b));
        slot.of = ev.blast;
        this.columns.length = 0;
      } else if (ev.type === 'shock') this.gust(ev.blast, ev.r, cam);
      else if (ev.type === 'defused') this.breakUp(ev.bomb.fall);
    }
    const b = W.bomb;
    if (b) readyNoise();
    this.rig.visible = !!b;
    if (b) this.hang(b.fall, dt);

    // ── What the scenery and the haze need to know.
    const Z = NUKE_FX.zeros, o = e.origin;
    for (let i = 0; i < Z.length; i++) {
      const q = W.blasts[i], z = Z[i];
      z.x = q ? q.x - o.x : 0;
      z.y = q ? q.z - o.z : 0;
      z.z = q ? Math.min(q.shock, 1e6) : 0;
      z.w = q?.crater ? 1 : 0;
      const heat = q ? Math.exp(-Math.max(0, q.t - 10) / 170) * ss(q.t, 0.5, 6) : 0;
      if (i === 0) NUKE_FX.heat.x = heat;
      else if (i === 1) NUKE_FX.heat.y = heat;
      else NUKE_FX.heat.z = heat;
    }

    // ── Clouds, the wall and the bubble.
    const u = this.sky.uniforms, L = this.light;
    L.dir.copy(this.trueSun.dir);
    L.sun.copy(this.trueSun.color);
    L.up.copy(u.uZenith.value);
    L.low.copy(u.uHorizon.value);
    L.fog = this.sky.fog.density;
    for (const c of this.clouds) {
      if (c.of && !W.blasts.includes(c.of)) c.of = null;
      if (c.of) c.m.set(c.of.t, c.of.x - o.x, c.of.y, c.of.z - o.z, c.of.shock, L);
      else c.m.mesh.visible = false;
    }
    const q = W.blasts.at(-1), run = q && !q.old && q.shock < NUKE.reach ? 1 - ss(q.shock, 15000, NUKE.reach) : 0;
    this.wall.visible = this.dome.visible = run > 0;
    if (q && run > 0) {
      this.wall.position.set(q.x - o.x, q.y - 70, q.z - o.z);
      this.wall.scale.set(q.shock, 130 + 420 * ss(q.shock, 2000, 7000) * (0.4 + 0.6 * run), q.shock);
      const w = this.wallU;
      w.uShock.value = q.shock;
      w.uFade.value = 0.92 * run * ss(q.shock, 2300, 3800);
      w.uFire.value = 1.4 * Math.exp(-q.t / 7);
      w.uTint.value.setRGB(0.46, 0.38, 0.29).multiply(this.sky.hemi.color).multiplyScalar(1.5);
      w.uLow.value.copy(u.uHorizon.value);
      w.uFog.value = this.sky.fog.density * 0.8;
      this.dome.position.set(q.x - o.x, q.y, q.z - o.z);
      this.dome.scale.setScalar(q.shock);
      this.domeU.uFade.value = 0.75 * run * ss(q.t, 1.2, 3) * (1 - ss(q.t, 18, 34));
    }
    this.burn(dt, cam);
  }

  /** The bomb on its way down: nose into the wind, then upright under the canopy, swinging. */
  private hang(f: { x: number; y: number; z: number; vx: number; vy: number; vz: number; chute: number; landed: boolean; age: number }, dt: number): void {
    const e = this.engine, r = this.rig;
    e.toScene(f.x, f.y + (f.landed ? NUKE_SIZE.radius : 0), f.z, r.position);
    this.sway += dt * (0.7 + 0.5 * f.chute);
    if (f.landed) {
      // Down: on its side, the canopy collapsed beside it.
      this.lookAt.setFromAxisAngle(this.tmp.set(1, 0, 0), Math.PI / 2 - 0.12);
      this.chute.update(0.12, this.clock * 0.4);
    } else {
      // −y of the rig goes the way it falls.
      const v = this.tmp.set(-f.vx, -f.vy, -f.vz);
      if (v.lengthSq() < 1) v.set(0, 1, 0);
      this.lookAt.setFromUnitVectors(UP, v.normalize());
      const k = 0.02 + 0.1 * f.chute;
      this.lookAt.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(this.sway * 1.9) * k, this.sway * 0.35 * f.chute, Math.cos(this.sway * 1.6) * k)));
      this.chute.update(f.chute, this.clock);
    }
    this.bomb.lid.visible = f.chute <= 0;
    r.quaternion.slerp(this.lookAt, f.age < 0.1 ? 1 : 1 - Math.exp(-dt * 3));
  }

  /** Shot to pieces in the air: the case splits, and what was in it burns as it falls. */
  private breakUp(f: { x: number; y: number; z: number; vx: number; vy: number; vz: number }): void {
    const E = this.effects, r = () => Math.random() - 0.5;
    for (let i = 0; i < 26; i++) {
      E.glow(f.x + r(), f.y + r(), f.z + r(), f.vx + r() * 40, f.vy + r() * 40, f.vz + r() * 40, 0.4 + Math.random() * 0.9, 2, 9, 1, 0.55, 0.2, 0.9);
      E.smoke(f.x + r() * 3, f.y + r() * 3, f.z + r() * 3, f.vx * 0.6 + r() * 22, f.vy * 0.5 + r() * 22, f.vz * 0.6 + r() * 22, 3 + Math.random() * 5, 2, 12, 0.16, 0.15, 0.14, 0.6);
    }
  }

  /** The shock goes past the camera: a wall of grit, and everything loose with it. */
  private gust(b: NukeBlast, r: number, cam: { x: number; y: number; z: number }): void {
    const near = 1 - Math.min(1, r / NUKE.reach);
    this.kick = Math.max(this.kick, 0.35 + 1.5 * near);
    const g = this.ground(cam.x, cam.z), dx = (cam.x - b.x) / Math.max(1, r), dz = (cam.z - b.z) / Math.max(1, r);
    if (cam.y - g > 260 || this.calm) return;
    for (let i = 0; i < 90; i++) {
      const a = Math.random() * Math.PI * 2, d = 12 + Math.random() * 190, x = cam.x + Math.cos(a) * d - dx * 90, z = cam.z + Math.sin(a) * d - dz * 90, y = this.ground(x, z), v = 40 + 110 * near + Math.random() * 40, k = 0.8 + Math.random() * 0.4;
      this.effects.smoke(x, y + 1 + Math.random() * 16, z, dx * v, 2 + Math.random() * 9, dz * v, 2.2 + Math.random() * 3.4, 5, 26 + Math.random() * 22, 0.4 * k, 0.33 * k, 0.25 * k, 0.34 + 0.3 * near, 1.1);
    }
  }

  /** The country burns for a long while after: columns of black smoke round the camera, a glow at their feet. */
  private burn(dt: number, cam: { x: number; y: number; z: number }): void {
    if (dt <= 0) return;
    const now = this.clock;
    this.columns = this.columns.filter((c) => c.until > now && Math.hypot(c.x - cam.x, c.z - cam.z) < COLUMN_RANGE * 1.3);
    if (this.columns.length < COLUMNS && Math.random() < dt * 5) {
      const a = Math.random() * Math.PI * 2, d = 120 + Math.sqrt(Math.random()) * COLUMN_RANGE, x = cam.x + Math.cos(a) * d, z = cam.z + Math.sin(a) * d, y = this.ground(x, z);
      const b = this.war.blasts.find((q) => {
        const r = Math.hypot(q.x - x, q.z - z);
        return q.shock > r && r > 900 && r < NUKE.kill && q.t < 700;
      });
      if (b && y > 1) this.columns.push({ x, y, z, big: 0.5 + Math.random() * Math.random() * 1.6, due: 0, until: now + 50 + Math.random() * 90 });
    }
    for (const c of this.columns) {
      if ((c.due -= dt) > 0) continue;
      c.due = 0.42 + Math.random() * 0.3;
      const r = () => (Math.random() - 0.5) * 9 * c.big, k = 0.7 + Math.random() * 0.5;
      this.effects.smoke(c.x + r(), c.y + 1, c.z + r(), r() * 0.1, 5 + 5 * c.big, r() * 0.1, 15 + Math.random() * 9, 4 * c.big, 34 * c.big + 14, 0.055 * k, 0.05 * k, 0.047 * k, 0.62, 0.25, 0.9);
      this.effects.glow(c.x + r(), c.y + 1.5, c.z + r(), 0, 3 + 3 * c.big, 0, 0.9, 3 * c.big, 6 * c.big, 1, 0.4, 0.1, 0.5);
    }
  }

  /**
   * The light of the fireball, and the dirt in the sky after it. Straight after the sky has been set
   * for the time of day: `cam` in the world. Leaves the sun alone unless the fireball outshines it.
   */
  shine(cam: { x: number; y: number; z: number }, dt: number): void {
    const S = this.sky, u = S.uniforms, e = this.engine, o = e.origin;
    this.trueSun.dir.copy(u.uSunDir.value);
    this.trueSun.color.copy(S.sun.color).multiplyScalar(S.sun.intensity / 3.2);
    let best = 0, from: NukeBlast | null = null, pall = 0, hole = 0;
    for (const q of this.war.blasts) {
      const d = Math.hypot(q.x - cam.x, q.z - cam.z), near = 1 - ss(d, 16000, 46000);
      pall = Math.max(pall, pallAt(q.t) * near);
      if (q.old) continue;
      const k = lampAt(q.t) / (1 + Math.pow(d / 9500, 2));
      if (k > best) {
        best = k;
        from = q;
      }
    }
    // Soot high up: a brown twilight at noon.
    if (pall > 0.002) {
      const day = 0.16 + 0.84 * S.daylight;
      u.uZenith.value.lerp(this.pallTop.setRGB(0.15, 0.115, 0.095).multiplyScalar(day), 0.78 * pall);
      u.uHorizon.value.lerp(this.pallTop.setRGB(0.42, 0.275, 0.175).multiplyScalar(day), 0.7 * pall);
      u.uGroundColor.value.copy(u.uHorizon.value).multiplyScalar(0.92);
      u.uSunColor.value.multiply(this.pallTop.setRGB(1, 1 - 0.3 * pall, 1 - 0.55 * pall));
      S.sun.color.multiply(this.pallTop);
      S.sun.intensity *= 1 - 0.5 * pall;
      S.fog.color.copy(u.uHorizon.value);
      S.fog.density *= 1 + 0.75 * pall;
      S.hemi.intensity *= 1 - 0.22 * pall;
      S.hemi.color.lerp(this.pallTop.setRGB(0.5, 0.36, 0.27).multiplyScalar(day), 0.5 * pall);
    }
    const last = this.war.blasts.at(-1), H = this.layer.uniforms.uCloudHole.value;
    if (last) {
      // The shock shoves the clouds aside as it goes through them, and they close again slowly.
      hole = 1 - ss(last.t, 260, 700);
      H.set(last.x - o.x, last.z - o.z, Math.min(17000, Math.max(3000, last.shock * 0.9)), hole);
    } else H.w = 0;

    e.sunSeen = u.uDisc.value = this.clear(cam, this.trueSun.dir);
    this.lit = false;
    this.white = 0;
    const lamp = NUKE_FX.lamp, C = NUKE_FX.lampColor;
    lamp.w = 0;
    if (!from || best < 0.0015) return;
    const c = cloudAt(from.t);
    // The middle of the fireball, as it climbs.
    const y = from.y + Math.max(c.ball * 0.55, from.t > 8 ? c.rise : c.ball * 0.55 + (c.rise - 900) * 0.8);
    this.tmp.set(from.x - o.x, y, from.z - o.z);
    const heat = Math.exp(-Math.max(0, from.t - 2.6) / 6), k = lampAt(from.t);
    this.fire.setRGB(1, 0.5 + 0.44 * heat, 0.2 + 0.66 * heat);
    lamp.x = this.tmp.x; lamp.y = this.tmp.y; lamp.z = this.tmp.z;
    lamp.w = 1;
    const air = k * 1.5;
    C.x = this.fire.r * air; C.y = this.fire.g * air; C.z = this.fire.b * air;
    this.dir.set(from.x - cam.x, y - cam.y, from.z - cam.z).normalize();
    // Never quite from below: the ground would go black.
    this.dir.y = Math.max(this.dir.y, 0.05);
    this.dir.normalize();
    const power = best * 46;
    S.hemi.intensity += Math.min(9, power * 0.2);
    S.hemi.color.lerp(this.fire, Math.min(0.75, power * 0.05));
    if (power > S.sun.intensity) {
      this.lit = true;
      e.sunSeen = u.uDisc.value = 1;
      u.uSunDir.value.copy(this.dir);
      u.uSunColor.value.copy(this.fire).multiplyScalar(Math.min(5, power * 0.22));
      S.sun.color.copy(this.fire);
      S.sun.intensity = power;
    }
    // Straight into the eyes: the whole picture goes white, less so with your back to it.
    e.camera.getWorldDirection(this.tmp);
    const face = 0.3 + 0.7 * ss(this.tmp.dot(this.dir), -0.3, 0.75);
    const white = Math.min(9, k * 11 / (1 + Math.pow(Math.hypot(from.x - cam.x, from.z - cam.z) / 15000, 2))) * face * (from.t < 0.3 ? 1 : Math.exp(-from.t / 3.2)) * (this.calm ? 0.35 : 1);
    this.white = white;
    if (white > e.flash) e.flash = white;
    // The ground rolls ahead of the sound.
    if (from.t < 7) this.kick = Math.max(this.kick, 0.16 * Math.exp(-from.t / 4) * Math.min(1, dt * 60));
  }
  /** How much of what lies far off along `d` can be seen past the clouds' caps and stems, 0–1. */
  private clear(cam: { x: number; y: number; z: number }, d: THREE.Vector3): number {
    let seen = 1;
    for (const q of this.war.blasts) {
      const c = cloudAt(q.t), x = cam.x - q.x, z = cam.z - q.z;
      if (c.solid < 0.01) continue;
      // The cap, squeezed to a ball: how near its middle the line of sight passes, in radii.
      const w = c.cap * 1.0, h = c.cap * 0.52, px = x / w, py = (cam.y - q.y - c.rise) / h, pz = z / w, dx = d.x / w, dy = d.y / h, dz = d.z / w;
      const s = Math.max(0, -(px * dx + py * dy + pz * dz) / (dx * dx + dy * dy + dz * dz));
      let hid = 1 - ss(Math.hypot(px + dx * s, py + dy * s, pz + dz * s), 0.82, 1.08);
      // The stem under it.
      const flat = d.x * d.x + d.z * d.z, t = flat > 1e-6 ? Math.max(0, -(x * d.x + z * d.z) / flat) : 0, y = cam.y - q.y + d.y * t;
      if (t > 0 && y < c.rise) hid = Math.max(hid, 1 - ss(Math.hypot(x + d.x * t, z + d.z * t) / c.stem, 0.8, 1.3));
      seen *= 1 - hid * c.solid;
    }
    return seen;
  }
  private readonly fire = new THREE.Color();
  private readonly pallTop = new THREE.Color();
}

const UP = new THREE.Vector3(0, 1, 0);
