import * as THREE from 'three';
import type { Engine } from './engine';
import { broadleafTree, coniferTree } from './foliage';
import { foliageDepthMaterial, foliageMaterial } from './foliageMaterial';
import { nukeProof, Warp } from './nukeWarp';

/** Ranges of the two detailed levels, m, and the width of the cross-fade between levels. */
export const TREE_LOD = {
  low: { near: 58, mid: 225, blend: 18 },
  medium: { near: 90, mid: 330, blend: 24 },
  high: { near: 110, mid: 400, blend: 24 },
};
/** Trees are gathered in squares this size, and drawn or skipped square by square. */
const BLOCK = 64;
/** Two shapes of broadleaf and two of conifer. */
const SPECIES = 4;
const ROOM = [900, 5200];

interface Block {
  /** Cell corner (world) the matrices are relative to, and the block's bounds. */
  x0: number;
  z0: number;
  box: THREE.Box3;
  /** Matrices and tints per species. */
  m: Float32Array[];
  c: Float32Array[];
  id: number;
}

/** Where a tree sits in its block, to take it out when it falls. */
export interface BlockSlot {
  block: object;
  species: number;
  i: number;
}

/**
 * The trees near the camera, in detail. Every forest cell keeps its trees as plain
 * matrices in 64 m blocks; each frame the blocks in view and in range are copied into a
 * few shared instanced meshes, so only trees that can be seen cost anything. Beyond
 * `mid` the cells' own simple crowns take over (see PropSystem).
 */
export class TreeLod {
  private blocks = new Set<Block>();
  private meshes: THREE.InstancedMesh[][] = [];
  private nextId = 1;
  private lastSig = NaN;
  private frustum = new THREE.Frustum();
  private pv = new THREE.Matrix4();
  private tmpBox = new THREE.Box3();
  private dirty = true;
  /** The fallen: near geometry and material with no fade, for PropSystem's toppling trees. */
  readonly geometry: THREE.BufferGeometry[];
  readonly fallMaterial: THREE.Material;
  count = 0;
  /** The simple crowns throw the shadow of trees at least this far off: of every tree, once leaf shadows are shed (Engine.relief). */
  readonly crownsFrom = { value: 0 };

  constructor(private engine: Engine, readonly eye: { value: THREE.Vector3 }) {
    const make = (lod: 0 | 1) => [broadleafTree(0, lod), broadleafTree(1, lod), coniferTree(0, lod), coniferTree(1, lod)];
    const L = TREE_LOD[engine.qualityName], b = L.blend;
    const fades = [new THREE.Vector4(-2, -1, L.near, L.near + b), new THREE.Vector4(L.near, L.near + b, L.mid, L.mid + b)];
    this.geometry = make(0);
    const geos = [this.geometry, make(1)];
    this.fallMaterial = foliageMaterial(engine, { fade: new THREE.Vector4(-2, -1, 1e6, 2e6), eye, sway: 0 });
    for (let lod = 0; lod < 2; lod++) {
      const o = { fade: fades[lod], eye, sway: 1 };
      const mat = nukeProof(foliageMaterial(engine, o), Warp.Topple), depth = nukeProof(foliageDepthMaterial(engine, o), Warp.Topple);
      this.meshes.push(geos[lod].map((g) => {
        const m = new THREE.InstancedMesh(g, mat, ROOM[lod]);
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(ROOM[lod] * 3), 3).setUsage(THREE.DynamicDrawUsage);
        m.count = 0;
        m.frustumCulled = false;
        m.matrixAutoUpdate = false;
        // Close trees throw the shadow of every leaf; the rest that of their simple crown.
        m.castShadow = lod === 0;
        m.customDepthMaterial = depth;
        m.receiveShadow = true;
        engine.scene.add(m);
        return m;
      }));
    }
    engine.onRebase(() => (this.dirty = true));
  }

  /** The species a tree is, from the grid point it grew from. */
  static species(conifer: boolean, ix: number, iz: number): number {
    return (conifer ? 2 : 0) + ((ix * 7 + iz * 13) & 3 ? 0 : 1);
  }

  /** Take in a cell's trees: `each(add)` calls add(x, y, z, matrix, r, g, b, species) for every one. */
  addCell(x0: number, z0: number, count: number, each: (add: (x: number, y: number, z: number, m: THREE.Matrix4, c: THREE.Color, species: number) => BlockSlot) => void): object[] {
    const map = new Map<number, { b: Block; n: number[] }>();
    const room = Math.max(8, count);
    each((x, y, z, m, c, species) => {
      const k = Math.floor(x / BLOCK) * 64 + Math.floor(z / BLOCK);
      let e = map.get(k);
      if (!e) {
        const block: Block = { x0, z0, box: new THREE.Box3(), m: [], c: [], id: this.nextId++ };
        for (let s = 0; s < SPECIES; s++) { block.m.push(new Float32Array(64)); block.c.push(new Float32Array(12)); }
        map.set(k, (e = { b: block, n: new Array(SPECIES).fill(0) }));
      }
      const i = e.n[species]++;
      if ((i + 1) * 16 > e.b.m[species].length) {
        const n = Math.min(room, (i + 1) * 2);
        const mm = new Float32Array(n * 16), cc = new Float32Array(n * 3);
        mm.set(e.b.m[species]);
        cc.set(e.b.c[species]);
        e.b.m[species] = mm;
        e.b.c[species] = cc;
      }
      m.toArray(e.b.m[species], i * 16);
      c.toArray(e.b.c[species], i * 3);
      e.b.box.expandByPoint(_v.set(x - 8, y - 2, z - 8)).expandByPoint(_v.set(x + 8, y + 27, z + 8));
      return { block: e.b, species, i };
    });
    const made: Block[] = [];
    for (const { b, n } of map.values()) {
      for (let s = 0; s < SPECIES; s++) {
        b.m[s] = b.m[s].slice(0, n[s] * 16);
        b.c[s] = b.c[s].slice(0, n[s] * 3);
      }
      this.blocks.add(b);
      made.push(b);
    }
    this.dirty = true;
    return made;
  }

  removeCell(blocks: object[]): void {
    for (const b of blocks) this.blocks.delete(b as Block);
    this.dirty = true;
  }

  /** A tree is gone: its matrix folds to nothing. */
  remove(s: BlockSlot): void {
    (s.block as Block).m[s.species].fill(0, s.i * 16, s.i * 16 + 16);
    this.dirty = true;
  }

  /** Pick the blocks to draw this frame, and refill the shared meshes if they are not the same as last time. */
  update(): void {
    const cam = this.engine.camera, o = this.engine.origin, L = TREE_LOD[this.engine.qualityName];
    const leafShadows = this.engine.quality.shadows && this.engine.relief < 1;
    this.crownsFrom.value = leafShadows ? L.near + L.blend / 2 : 0;
    for (const m of this.meshes[0]) m.castShadow = leafShadows;
    const eye = this.eye.value.copy(cam.position);
    this.frustum.setFromProjectionMatrix(this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, cam.reversedDepth);
    const near = _near, mid = _mid;
    near.length = mid.length = 0;
    let sig = 0;
    const box = this.tmpBox, r1 = L.near + L.blend, r2 = L.mid + L.blend;
    for (const b of this.blocks) {
      const ox = b.x0 - o.x, oz = b.z0 - o.z;
      box.min.set(b.box.min.x + ox, b.box.min.y, b.box.min.z + oz);
      box.max.set(b.box.max.x + ox, b.box.max.y, b.box.max.z + oz);
      const d = box.distanceToPoint(eye);
      if (d > r2) continue;
      // Close trees are kept even out of view: their shadows may not be.
      if (d < r1) {
        if (!leafShadows && !this.frustum.intersectsBox(box)) continue;
        near.push(b);
        sig = (Math.imul(sig, 31) + b.id * 2) | 0;
        // Wholly inside the near ring: nothing of it at the middle level.
        const far = Math.hypot(Math.max(eye.x - box.min.x, box.max.x - eye.x), Math.max(Math.abs(eye.y - box.min.y), Math.abs(box.max.y - eye.y)), Math.max(eye.z - box.min.z, box.max.z - eye.z));
        if (far < L.near) continue;
      }
      if (!this.frustum.intersectsBox(box)) continue;
      mid.push(b);
      sig = (Math.imul(sig, 31) + b.id * 2 + 1) | 0;
    }
    if (sig === this.lastSig && !this.dirty) return;
    this.lastSig = sig;
    this.dirty = false;
    this.count = 0;
    this.fill(this.meshes[0], near, ROOM[0]);
    this.fill(this.meshes[1], mid, ROOM[1]);
  }

  private fill(meshes: THREE.InstancedMesh[], list: Block[], room: number): void {
    const o = this.engine.origin;
    for (let s = 0; s < SPECIES; s++) {
      const mesh = meshes[s], M = mesh.instanceMatrix.array as Float32Array, C = mesh.instanceColor!.array as Float32Array;
      let n = 0;
      for (const b of list) {
        const k = b.m[s].length / 16;
        if (!k) continue;
        if (n + k > room) break;
        M.set(b.m[s], n * 16);
        C.set(b.c[s], n * 3);
        const ox = b.x0 - o.x, oz = b.z0 - o.z;
        for (let i = n; i < n + k; i++) { M[i * 16 + 12] += ox; M[i * 16 + 14] += oz; }
        n += k;
      }
      mesh.count = n;
      mesh.visible = n > 0;
      this.count += n;
      for (const [a, w] of [[mesh.instanceMatrix, 16], [mesh.instanceColor!, 3]] as const) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, n * w);
        a.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    for (const m of this.meshes.flat()) {
      this.engine.scene.remove(m);
      m.dispose();
    }
    this.blocks.clear();
  }
}

const _v = new THREE.Vector3();
const _near: Block[] = [];
const _mid: Block[] = [];
