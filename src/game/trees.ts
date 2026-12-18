import { TREE_STRIDE, treeKey, type ForestCell } from '../world/forest';
import { COLLIDER_STRIDE, ColliderKind } from '../world/structures';
import type { ColliderSet, SolidHit } from './colliders';

/**
 * Trees as things in the way: each streamed-in forest tree gets a trunk box (vehicles run
 * into it) and a crown box (aircraft and rounds meet it), in the same collider set as the
 * buildings. Rounds and blasts wear a tree down until it falls; a felled tree is gone for
 * good (it is known by the grid point it grew from, so it stays down when its cell streams
 * out and back in, and in every other player's game).
 */

/** Strength at scale 1, by type (broadleaf, conifer). A 20 mm burst of about 15 rounds fells one. */
const HP = [170, 140];
/** Trunk half width and height, and the crown's centre height, half width and half height, at scale 1. */
const SHAPE = [
  { trunk: 0.32, trunkH: 6, crownY: 7.6, crownW: 2.7, crownH: 3.1 },
  { trunk: 0.28, trunkH: 9, crownY: 7.6, crownW: 1.9, crownH: 5.4 },
];
/** Boxes per tree: trunk, then crown. */
const PER_TREE = 2 * COLLIDER_STRIDE;
/** Most trees in one sync id (see packIds). */
const PER_ID = 4;
export const TREE_ID = 'T:';

export interface TreeInfo {
  key: string;
  ix: number;
  iz: number;
  x: number;
  y: number;
  z: number;
  scale: number;
  conifer: boolean;
}

export type TreeEvent = {
  type: 'felled';
  tree: TreeInfo;
  /** Way it falls (unit, horizontal), and whether it was a blast (it may burn). */
  dx: number;
  dz: number;
  blast: boolean;
  remote: boolean;
};

interface Cell {
  forest: ForestCell;
  data: Float32Array;
}

export class Trees {
  /** Every tree felled in this world (keys), loaded or not. */
  readonly felled = new Set<string>();
  /** Felled in this game since multiplayer last collected them (keys). */
  readonly fresh: string[] = [];
  private hp = new Map<string, number>();
  private cells = new Map<string, Cell>();
  events: TreeEvent[] = [];

  constructor(private colliders: ColliderSet) {}

  /** A forest cell streamed in: its trees become solid (those already felled stay down). */
  addCell(forest: ForestCell): void {
    const key = cellKey(forest.cx, forest.cz);
    const T = forest.trees, n = T.length / TREE_STRIDE;
    const data = new Float32Array(n * PER_TREE);
    for (let i = 0; i < n; i++) {
      const o = i * TREE_STRIDE, s = T[o + 3], type = T[o + 4] ? 1 : 0, S = SHAPE[type];
      const x = T[o], y = T[o + 1], z = T[o + 2], d = i * PER_TREE;
      const trunkH = S.trunkH * s;
      data.set([x, y + trunkH / 2, z, S.trunk * s, trunkH / 2, S.trunk * s, 1, 0, ColliderKind.Trunk], d);
      data.set([x, y + S.crownY * s, z, S.crownW * s, S.crownH * s, S.crownW * s, 1, 0, ColliderKind.Canopy], d + COLLIDER_STRIDE);
      if (this.felled.has(treeKey(T[o + 5], T[o + 6]))) clear(data, d);
    }
    this.cells.set(key, { forest, data });
    this.colliders.add(key, forest.x0, forest.z0, data);
  }

  removeCell(cx: number, cz: number): void {
    const key = cellKey(cx, cz);
    if (!this.cells.delete(key)) return;
    this.colliders.remove(key);
  }

  /** Is this box a tree's? */
  static isTree(kind: number): boolean {
    return kind === ColliderKind.Trunk || kind === ColliderKind.Canopy;
  }

  /** A round struck a tree's box with `amount` of damage. */
  shot(hit: SolidHit, amount: number): void {
    if (!Trees.isTree(hit.kind)) return;
    const c = this.cells.get(hit.cell);
    if (!c) return;
    const i = Math.floor(hit.o / PER_TREE);
    // Pushed over away from the face the round went in through.
    const l = Math.hypot(hit.nx, hit.nz) || 1;
    this.hurt(c, i, amount, -hit.nx / l, -hit.nz / l, false);
  }

  /** A blast at a point: every tree within `radius` takes damage falling off with distance. */
  blast(x: number, y: number, z: number, damage: number, radius: number): void {
    for (const c of this.cells.values()) {
      const f = c.forest;
      if (x < f.x0 - radius || z < f.z0 - radius || x > f.x0 + 256 + radius || z > f.z0 + 256 + radius) continue;
      const T = f.trees;
      for (let i = 0, n = T.length / TREE_STRIDE; i < n; i++) {
        const o = i * TREE_STRIDE;
        const dx = f.x0 + T[o] - x, dz = f.z0 + T[o + 2] - z;
        const d = Math.hypot(dx, dz);
        if (d > radius || y - T[o + 1] > 12 * T[o + 3] + radius) continue;
        const k = 1 - d / radius;
        this.hurt(c, i, damage * k * k, d > 0.1 ? dx / d : 1, d > 0.1 ? dz / d : 0, true);
      }
    }
  }

  /**
   * A heavy vehicle driving on at speed: trees whose trunks are just ahead of its nose go over.
   * (x, z) the vehicle, (fx, fz) its way (unit), `reach` from its centre to just past the nose.
   */
  ram(x: number, z: number, fx: number, fz: number, reach: number, halfWidth: number): void {
    for (const c of this.cells.values()) {
      const f = c.forest;
      if (x < f.x0 - reach || z < f.z0 - reach || x > f.x0 + 256 + reach || z > f.z0 + 256 + reach) continue;
      const T = f.trees;
      for (let i = 0, n = T.length / TREE_STRIDE; i < n; i++) {
        const o = i * TREE_STRIDE;
        const dx = f.x0 + T[o] - x, dz = f.z0 + T[o + 2] - z;
        const ahead = dx * fx + dz * fz, side = Math.abs(dx * fz - dz * fx);
        if (ahead > 0 && ahead < reach && side < halfWidth) this.hurt(c, i, 1e6, fx, fz, false);
      }
    }
  }

  /** Felled in another player's game (a sync id from packIds). */
  fellRemote(id: string): void {
    for (const key of unpackId(id)) {
      if (this.felled.has(key)) continue;
      this.felled.add(key);
      this.hp.delete(key);
      const found = this.find(key);
      if (found) this.fell(found.c, found.i, 1, 0, false, true);
    }
  }

  /** Felled earlier (a save): down at once, without a show. */
  restore(keys: Iterable<string>): void {
    for (const key of keys) {
      if (this.felled.has(key) || !/^-?\d+,-?\d+$/.test(key)) continue;
      this.felled.add(key);
      const found = this.find(key);
      if (found) clear(found.c.data, found.i * PER_TREE);
    }
  }

  private find(key: string): { c: Cell; i: number } | null {
    const [ix, iz] = key.split(',').map(Number);
    for (const c of this.cells.values()) {
      const T = c.forest.trees;
      for (let i = 0, n = T.length / TREE_STRIDE; i < n; i++) {
        if (T[i * TREE_STRIDE + 5] === ix && T[i * TREE_STRIDE + 6] === iz) return { c, i };
      }
    }
    return null;
  }

  private hurt(c: Cell, i: number, amount: number, dx: number, dz: number, blast: boolean): void {
    const T = c.forest.trees, o = i * TREE_STRIDE;
    const key = treeKey(T[o + 5], T[o + 6]);
    if (this.felled.has(key) || amount <= 0) return;
    const max = HP[T[o + 4] ? 1 : 0] * T[o + 3] * T[o + 3];
    const left = (this.hp.get(key) ?? max) - amount;
    if (left > 0) {
      this.hp.set(key, left);
      return;
    }
    this.hp.delete(key);
    this.felled.add(key);
    this.fresh.push(key);
    this.fell(c, i, dx, dz, blast, false);
  }

  private fell(c: Cell, i: number, dx: number, dz: number, blast: boolean, remote: boolean): void {
    const T = c.forest.trees, o = i * TREE_STRIDE, f = c.forest;
    clear(c.data, i * PER_TREE);
    this.events.push({
      type: 'felled', dx, dz, blast, remote,
      tree: { key: treeKey(T[o + 5], T[o + 6]), ix: T[o + 5], iz: T[o + 6], x: f.x0 + T[o], y: T[o + 1], z: f.z0 + T[o + 2], scale: T[o + 3], conifer: T[o + 4] === 1 },
    });
  }

  takeEvents(): TreeEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }
}

/** The collider-set key of a forest cell (apart from the structure cells' keys). */
export const cellKey = (cx: number, cz: number) => `f${cx},${cz}`;

/** Take a felled tree's boxes away. */
function clear(data: Float32Array, d: number): void {
  for (const k of [d, d + COLLIDER_STRIDE]) {
    data[k + 1] = -1e4;
    data[k + 4] = 0;
  }
}

/**
 * Felled trees for the wire: a few to an id ("T:" then base-36 ix.iz pairs joined by ';'),
 * sent as a building-collapse event so the relay passes them on as it is.
 */
export function packIds(keys: string[]): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  const flush = () => {
    if (cur.length) out.push(TREE_ID + cur.join(';'));
    cur = [];
  };
  for (const key of keys) {
    const pair = key.split(',').map((v) => Number(v).toString(36)).join('.');
    // Kept under the 48 characters a collapse id may have.
    if (cur.length >= PER_ID || TREE_ID.length + [...cur, pair].join(';').length > 46) flush();
    cur.push(pair);
  }
  flush();
  return out;
}

export function unpackId(id: string): string[] {
  if (!id.startsWith(TREE_ID)) return [];
  const out: string[] = [];
  for (const pair of id.slice(TREE_ID.length).split(';').slice(0, PER_ID)) {
    const [a, b] = pair.split('.').map((v) => parseInt(v, 36));
    if (Number.isInteger(a) && Number.isInteger(b)) out.push(treeKey(a, b));
  }
  return out;
}
