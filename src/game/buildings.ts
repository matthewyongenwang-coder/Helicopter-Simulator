import { COLLIDER_STRIDE, ColliderKind } from '../world/structures';
import type { ColliderSet, SolidHit } from './colliders';

/**
 * What the shooting does to buildings. Each building has strength in proportion
 * to its size; rounds chip at it and blasts tear at it. A tall one half gone loses
 * its top floors, and at nothing left it comes down into a heap of rubble. A building is known by its structure cell and
 * where it stands in it, so the damage outlives the cell streaming out and in.
 */

/** Strength per cubic metre, and the floor and ceiling. */
const HP_PER_M3 = 0.12;
const HP_MIN = 120;
const HP_MAX = 5200;
/** Rounds lighter than HEAVY_ROUND do this share of their damage to a wall. */
const HEAVY_ROUND = 60;
const SMALL_ARMS = 0.8;
/** A building at least SHEAR_MIN m tall loses its top once this share of its strength is gone. */
const SHEAR_AT = 0.5;
const SHEAR_MIN = 13;
/** Rubble is this share of the building's height, up to RUBBLE_MAX metres. */
const RUBBLE_SHARE = 0.18;
const RUBBLE_MAX = 7;

export interface Building {
  id: string;
  cell: string;
  /** Position in the cell (as its boxes are stored), and in the world. */
  lx: number;
  lz: number;
  x: number;
  z: number;
  /** Ground under it, its height, footprint half sizes and yaw. */
  base: number;
  height: number;
  hx: number;
  hz: number;
  cos: number;
  sin: number;
  hp: number;
  maxHp: number;
  down: boolean;
  /** Height left once the top has come off. */
  cut?: number;
}

export type BuildingEvent =
  | { type: 'damaged'; b: Building; x: number; y: number; z: number; nx: number; ny: number; nz: number; amount: number; blast: boolean }
  | { type: 'sheared'; b: Building; from: number }
  | { type: 'collapsed'; b: Building; remote?: boolean };

export const buildingId = (cell: string, lx: number, lz: number) => `${cell}|${Math.round(lx * 10)}|${Math.round(lz * 10)}`;

export class BuildingDamage {
  readonly buildings = new Map<string, Building>();
  events: BuildingEvent[] = [];

  constructor(private colliders: ColliderSet) {}

  /** The building a box belongs to (the body or a crown share one id). */
  private building(cell: string, o: number, data: Float32Array, x0: number, z0: number): Building {
    const made = this.make(cell, o, data, x0, z0);
    if (this.pendingRemote.delete(made.id)) this.collapse(made.id);
    return made;
  }

  private make(cell: string, o: number, data: Float32Array, x0: number, z0: number): Building {
    const lx = data[o], lz = data[o + 2];
    const id = buildingId(cell, lx, lz);
    let b = this.buildings.get(id);
    if (!b) {
      // Gather the boxes stacked here to know its full height.
      let top = data[o + 1] + data[o + 4], base = data[o + 1] - data[o + 4];
      for (let k = 0; k < data.length; k += COLLIDER_STRIDE) {
        if (data[k + 8] !== ColliderKind.Building || data[k] !== lx || data[k + 2] !== lz) continue;
        top = Math.max(top, data[k + 1] + data[k + 4]);
        base = Math.min(base, data[k + 1] - data[k + 4]);
      }
      const hx = data[o + 3], hz = data[o + 5], height = top - base;
      const hp = Math.min(HP_MAX, Math.max(HP_MIN, 4 * hx * hz * height * HP_PER_M3));
      b = { id, cell, lx, lz, x: x0 + lx, z: z0 + lz, base, height, hx, hz, cos: data[o + 6], sin: data[o + 7], hp, maxHp: hp, down: false };
      this.buildings.set(id, b);
    }
    return b;
  }

  /** A round hit a box. `amount` is its damage; walls take the edge off small arms. */
  shot(hit: SolidHit, amount: number): void {
    if (hit.kind !== ColliderKind.Building) return;
    const data = this.colliders.cellData(hit.cell);
    if (!data) return;
    const x0 = hit.cx - data[hit.o], z0 = hit.cz - data[hit.o + 2];
    const b = this.building(hit.cell, hit.o, data, x0, z0);
    if (b.down) return;
    const dmg = amount * (amount >= HEAVY_ROUND ? 1 : SMALL_ARMS);
    this.events.push({ type: 'damaged', b, x: hit.x, y: hit.y, z: hit.z, nx: hit.nx, ny: hit.ny, nz: hit.nz, amount: dmg, blast: false });
    this.hurt(b, dmg);
  }

  /** A blast: every building within reach takes damage falling off with distance. */
  blast(x: number, y: number, z: number, damage: number, radius: number): void {
    this.colliders.near(x, y, z, radius, (cell, o, data, x0, z0, dist) => {
      if (data[o + 8] !== ColliderKind.Building) return;
      const b = this.building(cell, o, data, x0, z0);
      if (b.down) return;
      const k = 1 - dist / radius;
      const dmg = damage * k * k;
      if (dmg < 4) return;
      // The face nearest the blast takes the hole.
      const dx = x - b.x, dz = z - b.z;
      const lx = dx * b.cos + dz * b.sin, lz = -dx * b.sin + dz * b.cos;
      const fx = Math.abs(lx) / b.hx > Math.abs(lz) / b.hz;
      const lnx = fx ? Math.sign(lx) : 0, lnz = fx ? 0 : Math.sign(lz);
      const qx = Math.max(-b.hx, Math.min(b.hx, lx)), qz = Math.max(-b.hz, Math.min(b.hz, lz));
      const px = fx ? Math.sign(lx) * b.hx : qx, pz = fx ? qz : Math.sign(lz) * b.hz;
      const hy = Math.max(b.base + 0.5, Math.min(b.base + (b.cut ?? b.height) - 0.5, y));
      this.events.push({
        type: 'damaged', b,
        x: b.x + px * b.cos - pz * b.sin, y: hy, z: b.z + px * b.sin + pz * b.cos,
        nx: lnx * b.cos - lnz * b.sin, ny: 0, nz: lnx * b.sin + lnz * b.cos,
        amount: dmg, blast: true,
      });
      this.hurt(b, dmg);
    });
  }

  private hurt(b: Building, dmg: number): void {
    b.hp -= dmg;
    if (b.hp <= 0 && !b.down) {
      b.down = true;
      this.flatten(b);
      this.events.push({ type: 'collapsed', b });
    } else if (b.cut === undefined && !b.down && b.height >= SHEAR_MIN && b.hp < b.maxHp * SHEAR_AT) {
      // Too much of it gone to hold up the top floors. How many go follows from where it stands.
      const k = Math.abs(Math.sin(b.lx * 12.9898 + b.lz * 78.233));
      const from = b.height;
      b.cut = b.height * (0.5 + 0.22 * k);
      const data = this.colliders.cellData(b.cell);
      if (data) this.shearIn(b, data);
      this.events.push({ type: 'sheared', b, from });
    }
  }

  /** Lower a building's boxes to what is left standing. */
  private shearIn(b: Building, data: Float32Array): void {
    const top = b.base + b.cut!;
    for (let k = 0; k < data.length; k += COLLIDER_STRIDE) {
      const kind = data[k + 8];
      if (kind !== ColliderKind.Building && kind !== ColliderKind.Helipad) continue;
      if (Math.abs(data[k] - b.lx) > 0.05 || Math.abs(data[k + 2] - b.lz) > 0.05) continue;
      const lo = data[k + 1] - data[k + 4], hi = data[k + 1] + data[k + 4];
      if (hi <= top) continue;
      if (lo >= top - 0.5) {
        data[k + 1] = -1e4;
        data[k + 4] = 0;
      } else {
        data[k + 1] = (lo + top) / 2;
        data[k + 4] = (top - lo) / 2;
      }
    }
  }

  /** Bring a building down from elsewhere (another player's world). */
  collapse(id: string): void {
    const b = this.buildings.get(id);
    if (b && !b.down) {
      b.hp = 0;
      b.down = true;
      this.flatten(b);
      this.events.push({ type: 'collapsed', b, remote: true });
    } else if (!b) {
      this.pendingRemote.add(id);
      // Its cell may already be loaded with the building untouched here: bring it down now.
      const end = id.lastIndexOf('|'), cell = id.slice(0, id.lastIndexOf('|', end - 1));
      const loaded = this.colliders.loadedCell(cell);
      if (loaded) this.restore(cell, loaded.data, loaded.x0, loaded.z0);
    }
  }

  /** Fallen elsewhere before this game had seen the building: it falls as soon as it is known. */
  private pendingRemote = new Set<string>();

  /** Rubble height for a fallen building. */
  static rubble(b: Building): number {
    return Math.min(RUBBLE_MAX, Math.max(1.2, b.height * RUBBLE_SHARE));
  }

  /** Cut a fallen building's boxes down to its heap of rubble. */
  private flatten(b: Building): void {
    const data = this.colliders.cellData(b.cell);
    if (data) this.flattenIn(b, data);
  }

  private flattenIn(b: Building, data: Float32Array): void {
    const h = BuildingDamage.rubble(b);
    let first = true;
    for (let k = 0; k < data.length; k += COLLIDER_STRIDE) {
      // A helipad on its roof goes with it (ground pads never stand on a building's spot).
      if (data[k + 8] === ColliderKind.Helipad && Math.abs(data[k] - b.lx) < 0.05 && Math.abs(data[k + 2] - b.lz) < 0.05 && data[k + 1] > b.base + 2) {
        data[k + 1] = -1e4;
        data[k + 4] = 0;
        continue;
      }
      if (data[k + 8] !== ColliderKind.Building || data[k] !== b.lx || data[k + 2] !== b.lz) continue;
      if (first) {
        data[k + 1] = b.base + h / 2;
        data[k + 4] = h / 2;
        first = false;
      } else {
        data[k + 1] = -1e4;
        data[k + 4] = 0;
      }
    }
  }

  /** A structure cell has streamed in: buildings already down there are rubble in its boxes too. */
  restore(cell: string, data: Float32Array, x0: number, z0: number): void {
    for (const b of this.buildings.values()) {
      if (b.cell !== cell) continue;
      if (b.down) this.flattenIn(b, data);
      else if (b.cut !== undefined) this.shearIn(b, data);
    }
    // Brought down in another player's world before this one had loaded them.
    for (const id of [...this.pendingRemote]) {
      if (!id.startsWith(`${cell}|`)) continue;
      for (let k = 0; k < data.length; k += COLLIDER_STRIDE) {
        if (data[k + 8] !== ColliderKind.Building || buildingId(cell, data[k], data[k + 2]) !== id) continue;
        this.pendingRemote.delete(id);
        const b = this.make(cell, k, data, x0, z0);
        b.hp = 0;
        b.down = true;
        this.flattenIn(b, data);
        this.events.push({ type: 'collapsed', b, remote: true });
        break;
      }
    }
  }

  /** Every fallen building, for late joiners and for cells streaming in. */
  fallen(): Building[] {
    return [...this.buildings.values()].filter((b) => b.down);
  }

  takeEvents(): BuildingEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }
}
