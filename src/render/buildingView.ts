import * as THREE from 'three';
import { BuildingDamage, goneWithTop, type Building, type BuildingEvent } from '../game/buildings';
import type { CombatView } from './combatView';
import type { Effects } from './effects';
import type { Engine } from './engine';
import type { PropSystem } from './propSystem';
import { WallHoles } from './wallHoles';

const MAX_HOLES = 3500;
const MAX_SOOT = 900;
const MAX_HEAPS = 900;
const MAX_SLABS = 4000;

/** Seconds a building takes to go down, and how far it leans as it does. */
const FALL_TIME = 2.1;
const FALL_LEAN = 0.13;

/** A bullet strike: dark inside, a ring of broken edge, soot fading out. */
function holeTexture(): THREE.CanvasTexture {
  const S = 128, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const img = g.createImageData(S, S);
  const rnd = (i: number) => {
    const x = Math.sin(i * 127.1) * 43758.5453;
    return x - Math.floor(x);
  };
  // A ragged outline: radius varies with angle.
  const lobes = Array.from({ length: 24 }, (_, i) => 0.78 + 0.32 * rnd(i + 3));
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5) / S - 0.5, dy = (y + 0.5) / S - 0.5;
      const a = Math.atan2(dy, dx), r = Math.hypot(dx, dy) * 2;
      const f = ((a / (Math.PI * 2)) + 1) * 24;
      const i0 = Math.floor(f) % 24, t = f - Math.floor(f);
      const edge = (lobes[i0] * (1 - t) + lobes[(i0 + 1) % 24] * t) * 0.5;
      const grain = rnd(x * 7.3 + y * 131.7);
      let rr = 0, gg = 0, bb = 0, aa = 0;
      if (r < edge * 0.62) {
        // The hole itself: near black, a little depth shading toward the rim.
        const k = 0.03 + 0.05 * (r / (edge * 0.62)) ** 2;
        rr = gg = bb = k;
        aa = 1;
      } else if (r < edge * 0.8) {
        // Broken edge: raw, paler concrete with grit.
        const k = 0.2 + 0.14 * grain;
        rr = k; gg = k * 0.97; bb = k * 0.93;
        aa = 1;
      } else {
        // Soot and pitting fading out.
        const k = 1 - (r - edge) / (1 - edge + 1e-3);
        rr = gg = bb = 0.06;
        aa = Math.max(0, Math.min(1, k * k * 0.85 * (0.7 + 0.5 * grain)));
      }
      const o = (y * S + x) * 4;
      img.data[o] = rr * 255; img.data[o + 1] = gg * 255; img.data[o + 2] = bb * 255; img.data[o + 3] = aa * 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Soft soot, streaked, for the wall round a blast. */
function sootTexture(): THREE.CanvasTexture {
  const S = 128, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grd.addColorStop(0, 'rgba(8,7,6,0.7)');
  grd.addColorStop(0.45, 'rgba(14,12,10,0.36)');
  grd.addColorStop(1, 'rgba(20,18,16,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, S, S);
  // Streaks blown outward.
  g.strokeStyle = 'rgba(6,5,4,0.12)';
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2 + Math.sin(i * 9.1) * 0.2;
    const l = S * (0.25 + 0.2 * Math.abs(Math.sin(i * 3.7)));
    g.lineWidth = 1 + 2 * Math.abs(Math.sin(i * 1.3));
    g.beginPath();
    g.moveTo(S / 2, S / 2);
    g.lineTo(S / 2 + Math.cos(a) * l, S / 2 + Math.sin(a) * l);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A heap of broken concrete: a lumpy mound, flat underneath. */
function heapGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, 7);
  const p = g.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const j = (a: number) => { const v = Math.sin(a * 12.9898 + x * 311.7 + z * 74.7 + y * 191.3) * 43758.5453; return v - Math.floor(v) - 0.5; };
    const n = Math.sin(x * 5.1 + z * 3.3) * 0.5 + Math.sin(x * 11.7 - z * 9.1 + y * 4) * 0.3 + Math.sin(z * 17.3 + x * 2.2) * 0.2 + j(1) * 0.75;
    const r = 1 + n * 0.16;
    p.setXYZ(i, x * r, Math.max(0, y * r * 0.55 + (y > 0 ? n * 0.08 : 0)), z * r);
    const k = 0.72 + 0.28 * Math.abs(Math.sin(i * 12.9898) * 0.5 + n * 0.5);
    col[i * 3] = k; col[i * 3 + 1] = k * 0.97; col[i * 3 + 2] = k * 0.92;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);

interface Decal {
  /** Height of the strike over the building's base. */
  up: number;
  x: number;
  y: number;
  z: number;
  q: THREE.Quaternion;
  s: number;
  id: string;
}

/**
 * What the shooting does to buildings, drawn: bullet strikes pocking the walls, breaches
 * blown through them with the rooms showing behind (see WallHoles) and broken wall hanging
 * and heaped below, top floors torn off, and at the end the whole building sinking into its
 * own dust and leaving a heap of rubble with slabs and fires in it.
 */
export class BuildingView {
  private holes: THREE.InstancedMesh;
  private soot: THREE.InstancedMesh;
  private heaps: THREE.InstancedMesh;
  private slabs: THREE.InstancedMesh;
  private holeList: Decal[] = [];
  private sootList: Decal[] = [];
  private heapList: { m: THREE.Matrix4; c: THREE.Color; id?: string }[] = [];
  private slabList: { m: THREE.Matrix4; c: THREE.Color; id?: string }[] = [];
  private breaches: WallHoles;
  private falling: { b: Building; t: number; ax: number; az: number }[] = [];
  private group = new THREE.Group();
  private m4 = new THREE.Matrix4();
  private v3 = new THREE.Vector3();
  private s3 = new THREE.Vector3();
  private z3 = new THREE.Vector3(0, 0, 1);
  private n3 = new THREE.Vector3();
  private rq = new THREE.Quaternion();
  private dirty = { holes: false, soot: false };
  private rnd = Math.random;

  constructor(private engine: Engine, private fx: Effects, private combatView: CombatView, private props: PropSystem) {
    const plane = new THREE.PlaneGeometry(1, 1);
    const decal = (map: THREE.Texture, n: number, order: number) => {
      const m = new THREE.InstancedMesh(plane, new THREE.MeshStandardMaterial({
        map, transparent: true, depthWrite: false, roughness: 1, metalness: 0,
        polygonOffset: true, polygonOffsetFactor: -2 - order, polygonOffsetUnits: -2 - order,
      }), n);
      m.count = 0;
      m.frustumCulled = false;
      m.renderOrder = 2 + order;
      m.receiveShadow = true;
      this.group.add(m);
      return m;
    };
    this.soot = decal(sootTexture(), MAX_SOOT, 0);
    this.holes = decal(holeTexture(), MAX_HOLES, 1);
    this.heaps = new THREE.InstancedMesh(heapGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.97, flatShading: true }), MAX_HEAPS);
    this.heaps.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_HEAPS * 3), 3);
    this.slabs = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.92 }), MAX_SLABS);
    this.slabs.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SLABS * 3), 3);
    for (const m of [this.heaps, this.slabs]) {
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = m.receiveShadow = true;
      this.group.add(m);
    }
    this.breaches = new WallHoles(engine, this.group);
    this.group.matrixAutoUpdate = false;
    engine.scene.add(this.group);
    engine.onRebase(() => this.place());
    this.place();
  }

  /** Everything is stored in world coordinates under a group that cancels the floating origin. */
  private place(): void {
    const o = this.engine.origin;
    this.group.position.set(-o.x, 0, -o.z);
    this.group.updateMatrix();
    this.group.matrixWorldNeedsUpdate = true;
  }

  update(dt: number, events: BuildingEvent[]): void {
    for (const e of events) {
      if (e.type === 'damaged') this.damaged(e);
      else if (e.type === 'sheared') this.sheared(e.b, e.from, e.quiet);
      else this.collapsed(e.b, e.quiet);
    }
    this.updateFalling(dt);
    this.breaches.update();
    if (this.dirty.holes) this.write(this.holes, this.holeList);
    if (this.dirty.soot) this.write(this.soot, this.sootList);
    this.dirty.holes = this.dirty.soot = false;
  }

  private orient(nx: number, ny: number, nz: number): THREE.Quaternion {
    const q = new THREE.Quaternion().setFromUnitVectors(this.z3, this.n3.set(nx, ny, nz).normalize());
    return q.multiply(this.rq.setFromAxisAngle(this.z3, this.rnd() * Math.PI * 2));
  }

  private damaged(e: Extract<BuildingEvent, { type: 'damaged' }>): void {
    const r = this.rnd, fx = this.fx;
    const big = e.blast || e.amount >= 60;
    // Holes sit a hair off the wall.
    const x = e.x + e.nx * 0.03, y = e.y + e.ny * 0.03, z = e.z + e.nz * 0.03;
    const size = big ? Math.min(11, 1.8 + Math.sqrt(e.amount) * 0.2) : 0.34 + Math.min(0.9, e.amount * 0.035) * (0.7 + 0.6 * r());
    if (big && Math.abs(e.ny) < 0.5) this.breach(e, x, y, z, size);
    else {
      this.push(this.holeList, MAX_HOLES, { up: e.y - e.b.base, x, y, z, q: this.orient(e.nx, e.ny, e.nz), s: size, id: e.b.id });
      this.dirty.holes = true;
    }
    if (big) {
      this.push(this.sootList, MAX_SOOT, { up: e.y - e.b.base, x: x + e.nx * 0.01, y: y + e.ny * 0.01, z: z + e.nz * 0.01, q: this.orient(e.nx, e.ny, e.nz), s: size * 2.6, id: e.b.id });
      this.dirty.soot = true;
      if (e.quiet) return;
      // Chunks of wall and a cloud of concrete dust blown outward.
      for (let i = 0; i < 30; i++) {
        const sp = 3 + 12 * r();
        const c = 0.45 + 0.15 * r();
        fx.smoke(e.x, e.y, e.z, e.nx * sp + (r() - 0.5) * 5, e.ny * sp + r() * 3, e.nz * sp + (r() - 0.5) * 5, 2.5 + 3 * r(), 0.8, 4 + 4 * r(), c, c * 0.97, c * 0.92, 0.6, 0.9, 0.4);
      }
      this.combatView.wallDebris(e.x, e.y, e.z, e.nx, e.nz, Math.min(2.2, size * 0.5));
    } else if (!e.quiet) {
      const c = 0.55 + 0.15 * r();
      for (let k = 0; k < 2; k++) fx.sparks.add(e.x, e.y, e.z, e.nx * 14 + (r() - 0.5) * 16, e.ny * 14 + r() * 9, e.nz * 14 + (r() - 0.5) * 16, 0.1 + 0.25 * r(), 0.018, 0.02, 2.4, 1.6, 0.7);
      fx.smoke(e.x, e.y, e.z, e.nx * 2, e.ny * 2 + 0.5, e.nz * 2, 1.2 + 0.9 * r(), 0.2, 2, c, c * 0.97, c * 0.93, 0.55, 1.2, 0.2);
      for (let k = 0; k < 3; k++) fx.smoke(e.x, e.y, e.z, e.nx * (4 + 5 * r()) + (r() - 0.5) * 3, e.ny * 4 + r() * 3, e.nz * (4 + 5 * r()) + (r() - 0.5) * 3, 0.6 + 0.4 * r(), 0.06, 0.18, c * 0.8, c * 0.78, c * 0.75, 0.95, 0.2, -9.8);
    }
  }

  /** A breach in the wall: the hole itself, wall hanging off its edge, and what fell out of it below. */
  private breach(e: Extract<BuildingEvent, { type: 'damaged' }>, x: number, y: number, z: number, size: number): void {
    const r = this.rnd, b = e.b;
    const burns = !e.quiet && r() < 0.6;
    const seconds = 40 + 70 * r();
    // Where on the wall it is: along it (the quad's own x), and the wall's half length.
    const lx = (x - b.x) * b.cos + (z - b.z) * b.sin, lz = -(x - b.x) * b.sin + (z - b.z) * b.cos;
    const onX = Math.abs(e.nx * b.cos + e.nz * b.sin) > 0.5;
    const half = onX ? b.hz : b.hx, off = onX ? Math.abs(lx) / b.hx : Math.abs(lz) / b.hz;
    // A crown stands back from the body: its walls are shorter.
    const wall = off < 0.9 ? half * 0.62 : half;
    const tx = e.nz, tz = -e.nx;
    const at = (x - b.x) * tx + (z - b.z) * tz;
    const top = b.base + (b.cut ?? b.height);
    this.breaches.add({
      id: b.id, by: e.by, n: e.n, x, y, z, nx: e.nx, nz: e.nz, size,
      room: [Math.max(0, wall + at), Math.max(0, wall - at), y - b.base, Math.max(0, top - y)],
      over: y - b.base, burnUntil: this.engine.timeUniform.value + (burns ? seconds : 0),
    });
    if (burns) this.combatView.addFire(x + e.nx * 0.9, y - size * 0.15, z + e.nz * 0.9, seconds, Math.min(1.5, 0.35 + size * 0.12));
    // Pieces of wall still hanging round the rim, and slabs of floor sagging out of it.
    const grey = (k: number) => new THREE.Color(k, k * 0.97, k * 0.92);
    for (let i = 0; i < Math.round(3 + size * 0.9); i++) {
      const a = r() * Math.PI * 2, rad = size * (0.3 + 0.1 * r());
      const u = Math.cos(a) * rad, v = Math.sin(a) * rad;
      if (Math.abs(at + u) > wall - 0.2 || y + v > top - 0.2 || y + v < b.base + 0.2) continue;
      _e.set((r() - 0.5) * 0.9, Math.atan2(e.nx, e.nz) + (r() - 0.5) * 0.7, (r() - 0.5) * 1.4);
      const w = (0.06 + 0.09 * r()) * size;
      this.addSlab(x + tx * u + e.nx * 0.05, y + v, z + tz * u + e.nz * 0.05, new THREE.Quaternion().setFromEuler(_e), w, w * (0.4 + 0.5 * r()), 0.16, grey(0.045 + 0.04 * r()), b.id);
    }
    // Rubble at the foot of the wall, further out the higher it fell from.
    const reach = Math.min(5, 1 + (y - b.base) * 0.08);
    for (let i = 0; i < 2 + Math.round(size / 2); i++) {
      const u = (r() - 0.5) * size * 1.4, out = 0.4 + reach * r(), s = 0.35 + 0.16 * size * r();
      const hx = x + tx * u + e.nx * out, hz = z + tz * u + e.nz * out;
      this.addHeap(hx, b.base - 0.1, hz, s * 1.5, s * 1.1, s * 1.5, _q.setFromAxisAngle(_up, r() * 6), grey(0.1 + 0.05 * r()));
      _e.set((r() - 0.5) * 1.3, r() * 6, (r() - 0.5) * 1.3);
      this.addSlab(hx, b.base + s * 0.35, hz, new THREE.Quaternion().setFromEuler(_e), s * 1.5, 0.2, s, grey(0.13 + 0.06 * r()));
    }
    this.writeSolid(this.heaps, this.heapList);
    this.writeSolid(this.slabs, this.slabList);
  }

  /** The top floors come off: broken wall and columns stand round the edge of what is left. */
  private sheared(b: Building, from: number, quiet = false): void {
    const r = this.rnd, cut = b.cut!, y = b.base + cut;
    this.props.cutBuilding(b.cell, b.lx, b.lz, cut);
    this.breaches.shear(b.id, cut, (up) => goneWithTop(b, up));
    this.holeList = this.holeList.filter((d) => d.id !== b.id || !goneWithTop(b, d.up));
    this.sootList = this.sootList.filter((d) => d.id !== b.id || !goneWithTop(b, d.up));
    this.dirty.holes = this.dirty.soot = true;
    this.slabList = this.slabList.filter((s) => s.id !== b.id || s.m.elements[13] < y - 0.5);
    const yaw = Math.atan2(-b.sin, b.cos);
    const at = (lx: number, lz: number): [number, number] => [b.x + lx * b.cos - lz * b.sin, b.z + lx * b.sin + lz * b.cos];
    const flat = new THREE.Quaternion().setFromAxisAngle(_up, yaw);
    const col = () => { const k = 0.12 + 0.08 * r(); return new THREE.Color(k, k * 0.97, k * 0.92); };
    // A jagged line of wall round the edge, in bays.
    for (const [len, half, alongX] of [[b.hx, b.hz, true], [b.hz, b.hx, false]] as const) {
      const bays = Math.max(3, Math.min(9, Math.round(len / 1.6))), w = (2 * len) / bays;
      for (const side of [-1, 1]) {
        for (let i = 0; i < bays; i++) {
          if (r() < 0.22) continue;
          const u = -len + (i + 0.5) * w, h = 0.5 + 3.4 * r() * r() + (i === 0 || i === bays - 1 ? 1.2 : 0);
          const [x, z] = alongX ? at(u, side * (half - 0.2)) : at(side * (half - 0.2), u);
          this.addSlab(x, y + h / 2 - 0.1, z, flat, alongX ? w * (0.7 + 0.3 * r()) : 0.35, h, alongX ? 0.35 : w * (0.7 + 0.3 * r()), col(), b.id);
        }
      }
    }
    // Floors come to rest at angles on top of the wreckage.
    const n = 5 + Math.min(8, Math.round((b.hx * b.hz) / 40));
    for (let i = 0; i < n; i++) {
      const [x, z] = at((r() - 0.5) * 1.5 * b.hx, (r() - 0.5) * 1.5 * b.hz);
      const w = Math.min(b.hx, b.hz) * (0.35 + 0.5 * r());
      _e.set((r() - 0.5) * 0.8, yaw + (r() - 0.5) * 0.5, (r() - 0.5) * 0.8);
      this.addSlab(x, y + 0.3 + 0.9 * r(), z, new THREE.Quaternion().setFromEuler(_e), w, 0.32, w * (0.6 + 0.5 * r()), col(), b.id);
    }
    this.addHeapFor(b.id, b.x, y - 0.2, b.z, b.hx * 0.8, 2.6, b.hz * 0.8, flat, col());
    // What came down lies in the street.
    for (let i = 0; i < 7; i++) {
      const a = r() * Math.PI * 2, s = Math.min(b.hx, b.hz) * (0.16 + 0.2 * r());
      const [x, z] = at(Math.cos(a) * (b.hx + 1.5 + 3 * r()), Math.sin(a) * (b.hz + 1.5 + 3 * r()));
      this.addHeap(x, b.base - 0.2, z, s, s * 0.9, s * 1.2, flat, col());
      _e.set((r() - 0.5) * 1.2, r() * 6, (r() - 0.5) * 1.2);
      this.addSlab(x, b.base + s * 0.4, z, new THREE.Quaternion().setFromEuler(_e), s * 1.3, 0.3, s, col());
    }
    this.writeSolid(this.heaps, this.heapList);
    this.writeSolid(this.slabs, this.slabList);
    if (!quiet) this.combatView.topple(b.x, b.base, b.z, b.hx, b.hz, cut, from);
  }

  /** Buildings on their way down: they sink into their own dust, leaning a little further all the while. */
  private updateFalling(dt: number): void {
    if (!this.falling.length || dt <= 0) return;
    this.falling = this.falling.filter((f) => {
      f.t += dt;
      const b = f.b, k = f.t / FALL_TIME, h = b.cut ?? b.height;
      if (k >= 1) {
        this.props.hideBuilding(b.cell, b.lx, b.lz);
        this.rubble(b);
        return false;
      }
      this.props.sinkBuilding(b.cell, b.lx, b.lz, h * k * k, f.ax, f.az, FALL_LEAN * k);
      return true;
    });
  }

  private collapsed(b: Building, quiet = false): void {
    // Its holes go with it.
    this.breaches.remove(b.id);
    this.holeList = this.holeList.filter((d) => d.id !== b.id);
    this.sootList = this.sootList.filter((d) => d.id !== b.id);
    this.dirty.holes = this.dirty.soot = true;
    // What clung to it goes under with it.
    this.slabList = this.slabList.filter((s) => s.id !== b.id);
    this.heapList = this.heapList.filter((s) => s.id !== b.id);
    this.writeSolid(this.heaps, this.heapList);
    this.writeSolid(this.slabs, this.slabList);
    if (quiet) {
      // It fell before this player was there: the heap is simply there.
      this.props.hideBuilding(b.cell, b.lx, b.lz);
      this.rubble(b);
      return;
    }
    const a = this.rnd() * Math.PI * 2;
    this.falling.push({ b, t: 0, ax: Math.cos(a), az: Math.sin(a) });
    this.combatView.collapse(b.x, b.base, b.z, b.hx, b.hz, b.cut ?? b.height);
  }

  private rubble(b: Building): void {
    const r = this.rnd;
    const h = BuildingDamage.rubble(b);
    const yaw = Math.atan2(-b.sin, b.cos);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
    const tint = 0.085 + 0.045 * r();
    const col = new THREE.Color(tint, tint * 0.97, tint * 0.92);
    // The main heap covers the footprint and spills a little past it.
    this.addHeap(b.x, b.base - 0.3, b.z, b.hx * 1.25, h * 1.05 / 0.55, b.hz * 1.25, q, col);
    // Smaller heaps and slabs of floor scattered on it and around.
    const n = Math.min(8, 2 + Math.round((b.hx * b.hz) / 60));
    for (let i = 0; i < n; i++) {
      const lx = (r() - 0.5) * 2.2 * b.hx, lz = (r() - 0.5) * 2.2 * b.hz;
      const x = b.x + lx * b.cos - lz * b.sin, z = b.z + lx * b.sin + lz * b.cos;
      const s = Math.min(b.hx, b.hz) * (0.3 + 0.35 * r());
      this.addHeap(x, b.base - 0.2, z, s, (h * (0.5 + 0.6 * r())) / 0.55, s * (0.7 + 0.6 * r()), q, col.clone().multiplyScalar(0.85 + 0.3 * r()));
    }
    const slabs = Math.min(46, 12 + Math.round(b.height / 2.5));
    for (let i = 0; i < slabs; i++) {
      const lx = (r() - 0.5) * 2 * b.hx, lz = (r() - 0.5) * 2 * b.hz;
      const x = b.x + lx * b.cos - lz * b.sin, z = b.z + lx * b.sin + lz * b.cos;
      const w = Math.min(b.hx, b.hz) * (0.12 + 0.5 * r() * r());
      const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler((r() - 0.5) * 1.2, r() * Math.PI, (r() - 0.5) * 1.2));
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, b.base + h * (0.4 + 0.6 * r()), z), tilt, new THREE.Vector3(w, 0.3 + 0.2 * r(), w * (0.6 + 0.6 * r())));
      this.pushSlab({ m, c: col.clone().multiplyScalar(0.9 + 0.25 * r()) });
    }
    this.writeSolid(this.heaps, this.heapList);
    this.writeSolid(this.slabs, this.slabList);
  }

  private addSlab(x: number, y: number, z: number, q: THREE.Quaternion, sx: number, sy: number, sz: number, c: THREE.Color, id?: string): void {
    this.pushSlab({ m: new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz)), c, id });
  }

  private pushSlab(s: { m: THREE.Matrix4; c: THREE.Color; id?: string }): void {
    if (this.slabList.length >= MAX_SLABS) this.slabList.shift();
    this.slabList.push(s);
  }

  private addHeapFor(id: string, ...at: Parameters<BuildingView['addHeap']>): void {
    this.addHeap(...at);
    this.heapList[this.heapList.length - 1].id = id;
  }

  private addHeap(x: number, y: number, z: number, sx: number, sy: number, sz: number, q: THREE.Quaternion, c: THREE.Color): void {
    if (this.heapList.length >= MAX_HEAPS) this.heapList.shift();
    this.heapList.push({ m: new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz)), c });
  }

  private push(list: Decal[], max: number, d: Decal): void {
    if (list.length >= max) list.shift();
    list.push(d);
  }

  private write(mesh: THREE.InstancedMesh, list: Decal[]): void {
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      this.m4.compose(this.v3.set(d.x, d.y, d.z), d.q, this.s3.set(d.s, d.s, d.s));
      mesh.setMatrixAt(i, this.m4);
    }
    mesh.count = list.length;
    mesh.instanceMatrix.needsUpdate = true;
  }

  private writeSolid(mesh: THREE.InstancedMesh, list: { m: THREE.Matrix4; c: THREE.Color }[]): void {
    for (let i = 0; i < list.length; i++) {
      mesh.setMatrixAt(i, list[i].m);
      mesh.setColorAt(i, list[i].c);
    }
    mesh.count = list.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
}
