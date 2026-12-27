import * as THREE from 'three';
import { TILE, type CraterField } from '../world/craters';
import { terrainIndices } from '../world/meshgen';
import type { JobHandle, WorkerPool } from '../world/workerPool';
import type { Engine } from './engine';

/**
 * The terrain mesh is metres apart near the camera, far too coarse for a crater
 * or a dent. Ground that has been dug is re-meshed in 32 m tiles at half-metre
 * spacing by the chunk workers (same colours and normals as the terrain, with the
 * craters cut in and scorched), and the terrain leaves a hole where a tile is
 * drawn, using a small mask texture that follows the camera.
 */
export const DEFORM_MASK = {
  /** Tile side, m. */
  tile: TILE,
  /** Mask size in tiles: covers size × tile metres round the camera. */
  size: 64,
};
/** Cells per tile side (0.5 m spacing). */
const CELLS = 64;
/** Tiles are drawn within this range of the camera, m (dug ground further off shows as plain terrain). */
const RANGE = 900;
const key = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);

interface Tile {
  i: number;
  j: number;
  mesh: THREE.Mesh | null;
  job: JobHandle | null;
  /** Rebuild wanted (craters changed while a job was out or while it was out of range). */
  stale: boolean;
  /** Time of the last rebuild: a long burst into one spot re-meshes a few times a second, not every frame. */
  builtAt: number;
}

export class DeformTiles {
  private tiles = new Map<number, Tile>();
  /** Every tile with craters in it, in or out of range. */
  private dug = new Set<number>();
  private index: THREE.BufferAttribute;
  private mask: THREE.DataTexture;
  private maskData: Uint8Array;
  /** Mask corner, in tiles. */
  private ci = 1e9;
  private cj = 1e9;
  private maskDirty = true;
  /** Counts changes to the mask. */
  version = 0;
  private checkTimer = 0;
  private cam = { x: 0, z: 0 };
  readonly group = new THREE.Group();

  constructor(private engine: Engine, private pool: WorkerPool, private field: CraterField, private material: THREE.Material,
    private uniforms: { uDeformMask: { value: THREE.Texture | null }; uDeformCorner: { value: THREE.Vector2 } }) {
    this.index = new THREE.BufferAttribute(terrainIndices(CELLS), 1);
    const n = DEFORM_MASK.size;
    this.maskData = new Uint8Array(n * n);
    this.mask = new THREE.DataTexture(this.maskData, n, n, THREE.RedFormat, THREE.UnsignedByteType);
    this.mask.magFilter = this.mask.minFilter = THREE.NearestFilter;
    this.mask.needsUpdate = true;
    uniforms.uDeformMask.value = this.mask;
    this.group.matrixAutoUpdate = false;
    engine.scene.add(this.group);
    engine.onRebase(() => {
      for (const t of this.tiles.values()) this.place(t);
    });
  }

  /** Tiles ready and drawn. */
  get count(): number {
    let n = 0;
    for (const t of this.tiles.values()) if (t.mesh) n++;
    return n;
  }

  update(camX: number, camZ: number): void {
    this.cam.x = camX;
    this.cam.z = camZ;
    for (const [i, j] of this.field.takeDirty()) {
      const k = key(i, j);
      this.dug.add(k);
      const t = this.tiles.get(k);
      if (t) t.stale = true;
      else if (this.inRange(i, j)) this.tiles.set(k, { i, j, mesh: null, job: null, stale: true, builtAt: -1e9 });
    }
    this.checkTimer--;
    if (this.checkTimer <= 0) {
      this.checkTimer = 30;
      // Bring dug tiles in range in, drop those that have fallen out of it.
      for (const k of this.dug) {
        if (this.tiles.has(k)) continue;
        const i = Math.floor(k / 65536) - 32768, j = (k % 65536) - 32768;
        if (this.inRange(i, j)) this.tiles.set(k, { i, j, mesh: null, job: null, stale: true, builtAt: -1e9 });
      }
      for (const [k, t] of this.tiles) {
        if (!this.inRange(t.i, t.j, 1.15)) {
          this.drop(t);
          this.tiles.delete(k);
          this.maskDirty = true;
        }
      }
    }
    const now = performance.now();
    for (const t of this.tiles.values()) {
      if (t.stale && !t.job && now - t.builtAt > 250) {
        t.builtAt = now;
        this.build(t);
      }
    }
    // Re-centre the mask on the camera when it has moved a quarter of the way to its edge.
    const n = DEFORM_MASK.size;
    const ci = Math.floor(camX / TILE) - n / 2, cj = Math.floor(camZ / TILE) - n / 2;
    if (Math.abs(ci - this.ci) > n / 4 || Math.abs(cj - this.cj) > n / 4) {
      this.ci = ci;
      this.cj = cj;
      this.maskDirty = true;
    }
    if (this.maskDirty) this.writeMask();
    const o = this.engine.origin;
    this.uniforms.uDeformCorner.value.set(this.ci * TILE - o.x, this.cj * TILE - o.z);
  }

  private inRange(i: number, j: number, k = 1): boolean {
    const cx = (i + 0.5) * TILE, cz = (j + 0.5) * TILE;
    return Math.hypot(cx - this.cam.x, cz - this.cam.z) < RANGE * k;
  }

  private build(t: Tile): void {
    t.stale = false;
    const x0 = t.i * TILE, z0 = t.j * TILE;
    const craters = this.field.packed(x0, z0, TILE);
    if (!craters.length) {
      this.drop(t);
      this.dug.delete(key(t.i, t.j));
      this.maskDirty = true;
      return;
    }
    t.job = this.pool.submit(
      { type: 'terrain', x0, z0, size: TILE, cells: CELLS, craters },
      () => Math.hypot((t.i + 0.5) * TILE - this.cam.x, (t.j + 0.5) * TILE - this.cam.z) - 2000,
      (res) => {
        t.job = null;
        if (res.type !== 'terrain' || this.tiles.get(key(t.i, t.j)) !== t) return;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(res.positions, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(res.normals, 3, true));
        geo.setAttribute('color', new THREE.BufferAttribute(res.colors, 4, true));
        geo.setAttribute('planting', new THREE.BufferAttribute(res.planting, 1, true));
        geo.setIndex(this.index);
        geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(TILE / 2, (res.minY + res.maxY) / 2, TILE / 2), Math.hypot(TILE * 0.71, (res.maxY - res.minY) / 2));
        if (t.mesh) this.dispose(t.mesh);
        const mesh = new THREE.Mesh(geo, this.material);
        mesh.matrixAutoUpdate = false;
        mesh.receiveShadow = true;
        t.mesh = mesh;
        this.place(t);
        this.group.add(mesh);
        this.maskDirty = true;
      },
    );
  }

  private place(t: Tile): void {
    if (!t.mesh) return;
    const o = this.engine.origin;
    t.mesh.position.set(t.i * TILE - o.x, 0, t.j * TILE - o.z);
    t.mesh.updateMatrix();
    t.mesh.matrixWorldNeedsUpdate = true;
  }

  private drop(t: Tile): void {
    t.job?.cancel();
    t.job = null;
    if (t.mesh) this.dispose(t.mesh);
    t.mesh = null;
  }

  private dispose(m: THREE.Mesh): void {
    this.group.remove(m);
    m.geometry.setIndex(null);
    m.geometry.dispose();
  }

  private writeMask(): void {
    this.maskDirty = false;
    const n = DEFORM_MASK.size, d = this.maskData;
    d.fill(0);
    for (const t of this.tiles.values()) {
      if (!t.mesh) continue;
      const u = t.i - this.ci, v = t.j - this.cj;
      if (u >= 0 && v >= 0 && u < n && v < n) d[v * n + u] = 255;
    }
    this.mask.needsUpdate = true;
    this.version++;
  }

  /** Whether any patch is drawn inside this square of ground (world corner and side). */
  covers(x0: number, z0: number, size: number): boolean {
    for (const t of this.tiles.values()) {
      if (t.mesh && (t.i + 1) * TILE > x0 && t.i * TILE < x0 + size && (t.j + 1) * TILE > z0 && t.j * TILE < z0 + size) return true;
    }
    return false;
  }
}
