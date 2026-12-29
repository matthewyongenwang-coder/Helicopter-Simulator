import * as THREE from 'three';
import { COVER } from '../data/world';
import { COVER_STRIDE, CoverKind } from '../world/cover';
import type { JobHandle, WorkerPool } from '../world/workerPool';
import type { Engine } from './engine';
import { bush, grassTuft } from './foliage';
import { foliageMaterial } from './foliageMaterial';
import { nukeProof, Warp } from './nukeWarp';

interface Cell {
  cx: number;
  cz: number;
  items: Float32Array | null;
  job: JobHandle | null;
  minY: number;
  maxY: number;
}

const ROOM = [14000, 900, 900];
const FADE = 22;

/** Grass, bushes and stones underfoot, streamed in small cells round a camera near the ground. */
export class GroundCover {
  /** Hub x/z in scene space, rotor radius, surface airflow. */
  readonly wash = { value: new THREE.Vector4(0, 0, 1, 0) };
  private cells = new Map<string, Cell>();
  private meshes: THREE.InstancedMesh[];
  private frustum = new THREE.Frustum();
  private pv = new THREE.Matrix4();
  private box = new THREE.Box3();
  private lastSig = NaN;
  private dirty = true;
  /** Ground laid bare (craters, wrecks): x, z, radius. */
  private bare: number[] = [];

  constructor(private engine: Engine, private pool: WorkerPool, eye: { value: THREE.Vector3 }) {
    const R = this.radius;
    const fade = new THREE.Vector4(-2, -1, R - FADE, R);
    const leafy = nukeProof(foliageMaterial(engine, { fade, eye, sway: 0.09, grass: true, wash: this.wash }), Warp.Grass);
    const rock = new THREE.MeshLambertMaterial({ color: 0xffffff });
    rock.onBeforeCompile = (sh) => {
      sh.uniforms.uEye = eye;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uEye;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          transformed *= 1.0 - smoothstep(${(R - FADE).toFixed(1)}, ${R.toFixed(1)}, distance((modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz, uEye));`);
    };
    nukeProof(rock, Warp.Flat);
    this.meshes = [grassTuft(), bush(), stone()].map((g, k) => {
      const m = new THREE.InstancedMesh(g, k === CoverKind.Rock ? rock : leafy, ROOM[k]);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(ROOM[k] * 3), 3).setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.visible = false;
      m.frustumCulled = false;
      m.receiveShadow = true;
      m.castShadow = k === CoverKind.Rock;
      engine.scene.add(m);
      return m;
    });
    engine.onRebase(() => (this.dirty = true));
  }

  private get radius(): number {
    return this.engine.qualityName === 'low' ? 68 : COVER.radius;
  }

  /** Nothing grows where the ground has just been blown away. */
  clear(x: number, z: number, r: number): void {
    this.bare.push(x, z, r);
    if (this.bare.length > 600) this.bare.splice(0, 3);
    for (const c of this.cells.values()) if (c.items) this.strip(c, x, z, r);
    this.dirty = true;
  }

  private strip(c: Cell, x: number, z: number, r: number): void {
    const T = c.items!, ox = c.cx * COVER.cell, oz = c.cz * COVER.cell;
    if (x < ox - r || z < oz - r || x > ox + COVER.cell + r || z > oz + COVER.cell + r) return;
    for (let i = 0; i < T.length; i += COVER_STRIDE) {
      if (Math.hypot(ox + T[i] - x, oz + T[i + 2] - z) < r) T[i + 4] = 0;
    }
  }

  /** `agl`: the camera's height over the ground. */
  update(x: number, z: number, agl: number): void {
    const C = COVER.cell, R = this.radius;
    const on = agl < COVER.maxHeight;
    if (!on) {
      if (this.meshes[0].visible || this.cells.size) this.reset();
      return;
    }
    const i0 = Math.floor((x - R) / C), i1 = Math.floor((x + R) / C), j0 = Math.floor((z - R) / C), j1 = Math.floor((z + R) / C);
    const reach = (cx: number, cz: number) => Math.hypot(Math.max(cx * C - x, 0, x - (cx + 1) * C), Math.max(cz * C - z, 0, z - (cz + 1) * C));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const key = i + ',' + j;
        if (this.cells.has(key) || reach(i, j) > R) continue;
        const cell: Cell = { cx: i, cz: j, items: null, job: null, minY: 0, maxY: 0 };
        this.cells.set(key, cell);
        // After everything that matters: this is only grass.
        cell.job = this.pool.submit({ type: 'cover', cx: i, cz: j }, () => 1e5 + reach(i, j), (res) => {
          cell.job = null;
          if (res.type !== 'cover') return;
          cell.items = res.items;
          cell.minY = Infinity;
          cell.maxY = -Infinity;
          for (let k = 1; k < res.items.length; k += COVER_STRIDE) {
            cell.minY = Math.min(cell.minY, res.items[k]);
            cell.maxY = Math.max(cell.maxY, res.items[k]);
          }
          for (let k = 0; k < this.bare.length; k += 3) this.strip(cell, this.bare[k], this.bare[k + 1], this.bare[k + 2]);
          this.dirty = true;
        });
      }
    }
    for (const [key, c] of this.cells) {
      if (reach(c.cx, c.cz) > R + C) {
        c.job?.cancel();
        this.cells.delete(key);
        this.dirty = true;
      }
    }
    this.fill();
  }

  private reset(): void {
    for (const c of this.cells.values()) c.job?.cancel();
    this.cells.clear();
    for (const m of this.meshes) m.visible = false;
    this.lastSig = NaN;
  }

  private fill(): void {
    const cam = this.engine.camera, o = this.engine.origin, C = COVER.cell;
    this.frustum.setFromProjectionMatrix(this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, cam.reversedDepth);
    let sig = 0;
    _list.length = 0;
    for (const c of this.cells.values()) {
      if (!c.items?.length) continue;
      const x = c.cx * C - o.x, z = c.cz * C - o.z;
      this.box.min.set(x - 1, c.minY - 1, z - 1);
      this.box.max.set(x + C + 1, c.maxY + 2.5, z + C + 1);
      if (!this.frustum.intersectsBox(this.box)) continue;
      _list.push(c);
      sig = (Math.imul(sig, 31) + Math.imul(c.cx, 73856093) + c.cz) | 0;
    }
    if (sig === this.lastSig && !this.dirty) return;
    this.lastSig = sig;
    this.dirty = false;
    const n = [0, 0, 0];
    for (const c of _list) {
      const T = c.items!, ox = c.cx * C - o.x, oz = c.cz * C - o.z;
      for (let i = 0; i < T.length; i += COVER_STRIDE) {
        const k = T[i + 5], s = T[i + 4];
        if (s === 0 || n[k] >= ROOM[k]) continue;
        const mesh = this.meshes[k], M = mesh.instanceMatrix.array, Q = mesh.instanceColor!.array, a = n[k]++, m = a * 16;
        const cs = Math.cos(T[i + 3]) * s, sn = Math.sin(T[i + 3]) * s;
        M[m] = cs; M[m + 1] = 0; M[m + 2] = -sn; M[m + 3] = 0;
        M[m + 4] = 0; M[m + 5] = s; M[m + 6] = 0; M[m + 7] = 0;
        M[m + 8] = sn; M[m + 9] = 0; M[m + 10] = cs; M[m + 11] = 0;
        M[m + 12] = ox + T[i]; M[m + 13] = T[i + 1]; M[m + 14] = oz + T[i + 2]; M[m + 15] = 1;
        // The ground's own colour (sRGB, near enough squared), so grass and turf read as one.
        const g = k === CoverKind.Grass ? 1.5 : 1;
        Q[a * 3] = T[i + 6] ** 2.2 * g; Q[a * 3 + 1] = T[i + 7] ** 2.2 * g; Q[a * 3 + 2] = T[i + 8] ** 2.2 * g;
      }
    }
    this.meshes.forEach((m, k) => {
      m.count = n[k];
      m.visible = n[k] > 0;
      for (const [a, w] of [[m.instanceMatrix, 16], [m.instanceColor!, 3]] as const) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, n[k] * w);
        a.needsUpdate = true;
      }
    });
  }

  dispose(): void {
    this.reset();
    for (const m of this.meshes) {
      this.engine.scene.remove(m);
      m.dispose();
    }
  }
}

const _list: Cell[] = [];

/** A weathered boulder, 1 m across, sunk a little in the ground. */
function stone(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.55, 1), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + 0.22 * Math.sin(x * 5.1 + y * 3.3) * Math.cos(z * 4.7 - y * 2.1) + 0.1 * Math.sin(x * 11 + z * 9);
    p.setXYZ(i, x * k * 1.15, y * k * 0.72 + 0.14, z * k);
  }
  g.computeVertexNormals();
  return g;
}
