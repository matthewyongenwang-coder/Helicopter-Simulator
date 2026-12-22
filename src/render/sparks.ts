import * as THREE from 'three';
import type { Engine } from './engine';

const STRIDE = 14; // x y z, vx vy vz, age, life, width, stretch, r g b, gravity

/**
 * Hot streaks: sparks off steel, burning fragments, the tongues of a muzzle flash. Each is a
 * quad stretched along its motion and turned to face the eye, white when young and cooling to red.
 */
export class Sparks {
  private p: Float64Array;
  private count = 0;
  private pos: Float32Array;
  private col: Float32Array;
  private geo = new THREE.BufferGeometry();
  private mesh: THREE.Mesh;

  constructor(private engine: Engine, private max: number) {
    this.p = new Float64Array(max * STRIDE);
    this.pos = new Float32Array(max * 12);
    this.col = new Float32Array(max * 12);
    const idx = new Uint32Array(max * 6);
    for (let i = 0; i < max; i++) idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
    this.geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.mesh = new THREE.Mesh(this.geo, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false, toneMapped: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 36;
    this.mesh.visible = false;
    engine.scene.add(this.mesh);
  }

  /** `stretch`: seconds of motion the streak covers. Colours may run over 1 to bloom. */
  add(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, width: number, stretch: number, r: number, g: number, b: number, gravity = 9.8): void {
    const i = this.count < this.max ? this.count++ : Math.floor(Math.random() * this.max);
    this.p.set([x, y, z, vx, vy, vz, 0, life, width, stretch, r, g, b, gravity], i * STRIDE);
  }

  clear(): void {
    this.count = 0;
  }

  update(dt: number): void {
    const p = this.p, o = this.engine.origin, cam = this.engine.camera.position, gain = this.engine.hdrGain.value;
    let w = 0;
    for (let i = 0; i < this.count; i++) {
      const s = i * STRIDE, d = w * STRIDE;
      if (p[s + 6] >= p[s + 7]) continue;
      if (s !== d) p.copyWithin(d, s, s + STRIDE);
      const drag = Math.exp(-0.9 * dt);
      p[d + 3] *= drag;
      p[d + 4] = p[d + 4] * drag - p[d + 13] * dt;
      p[d + 5] *= drag;
      p[d] += p[d + 3] * dt;
      p[d + 1] += p[d + 4] * dt;
      p[d + 2] += p[d + 5] * dt;
      const t = p[d + 6] / p[d + 7];
      p[d + 6] += dt;
      const hx = p[d] - o.x, hy = p[d + 1], hz = p[d + 2] - o.z;
      const st = p[d + 9];
      const lx = p[d + 3] * st, ly = p[d + 4] * st, lz = p[d + 5] * st;
      const vx = hx - cam.x, vy = hy - cam.y, vz = hz - cam.z;
      let sx = ly * vz - lz * vy, sy = lz * vx - lx * vz, sz = lx * vy - ly * vx;
      const dist = Math.hypot(vx, vy, vz), sl = Math.hypot(sx, sy, sz) || 1;
      const wide = Math.max(p[d + 8], dist * 0.0009);
      sx *= wide / sl; sy *= wide / sl; sz *= wide / sl;
      const k = w * 12, P = this.pos, C = this.col;
      P[k] = hx - sx; P[k + 1] = hy - sy; P[k + 2] = hz - sz;
      P[k + 3] = hx + sx; P[k + 4] = hy + sy; P[k + 5] = hz + sz;
      P[k + 6] = hx - lx - sx * 0.3; P[k + 7] = hy - ly - sy * 0.3; P[k + 8] = hz - lz - sz * 0.3;
      P[k + 9] = hx - lx + sx * 0.3; P[k + 10] = hy - ly + sy * 0.3; P[k + 11] = hz - lz + sz * 0.3;
      const f = (1 - t) * gain;
      const r = p[d + 10] * f, g = p[d + 11] * f * (1 - 0.55 * t), b = p[d + 12] * f * (1 - t);
      C[k] = C[k + 3] = r; C[k + 1] = C[k + 4] = g; C[k + 2] = C[k + 5] = b;
      C[k + 6] = C[k + 9] = r * 0.12; C[k + 7] = C[k + 10] = g * 0.06; C[k + 8] = C[k + 11] = b * 0.02;
      w++;
    }
    this.count = w;
    this.mesh.visible = w > 0;
    if (!w) return;
    this.geo.setDrawRange(0, w * 6);
    for (const name of ['position', 'color'] as const) {
      const a = this.geo.getAttribute(name) as THREE.BufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, w * 12);
      a.needsUpdate = true;
    }
  }
}
