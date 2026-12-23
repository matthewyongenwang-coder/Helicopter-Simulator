import { COLLIDER_STRIDE, ColliderKind } from '../world/structures';
import { STRIKE_STRIDE, type DamageRecord } from '../net/protocol';
import type { ColliderSet, SolidHit } from './colliders';

/**
 * What the shooting does to buildings. Each building has strength in proportion
 * to its size; rounds chip at it and blasts tear at it. A tall one half gone loses
 * its top floors, and at nothing left it comes down into a heap of rubble. A building is known by its structure cell and
 * where it stands in it, so the damage outlives the cell streaming out and in.
 *
 * Online, each game counts the damage its own player did to each building and shares that
 * running total with the holes that go with it (DamageRecord). A building's strength is what
 * it started with less everyone's totals, so every game comes to the same answer whatever
 * order the records arrive in, and one that arrives twice changes nothing.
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
/** Damage is counted in tenths, so that every player's game adds up to exactly the same. */
const TENTHS = 10;
/** Holes remembered per player and building: blown through the wall, and bullet strikes. */
const KEEP_BREACHES = 30;
const KEEP_POCKS = 40;
/** Added to a strike's face when a blast made it. */
const BLAST_BIT = 8;
/** Most buildings with damage waiting for them to load, and most players counted on one building. */
const MAX_UNSEEN = 5000;
const MAX_SOURCES = 64;
/** Strike numbers from the network past this are not counted on from: the protocol takes none over 1e7. */
const MAX_NUMBER = 1e6;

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

/** One player's damage to one building: the total in tenths, and the holes (STRIKE_STRIDE numbers each). */
interface Dealt {
  total: number;
  strikes: number[][];
  /** Numbers of the strikes already taken in, and the highest of them. */
  seen: Set<number>;
  seq: number;
}

/** `remote`: another player did it. `quiet`: it happened earlier, or out of sight, so it is simply there: no dust, no noise. */
export type BuildingEvent =
  /** `by` and `n`: whose strike on the building it is and which of theirs, the same in every player's game. */
  | { type: 'damaged'; b: Building; x: number; y: number; z: number; nx: number; ny: number; nz: number; amount: number; blast: boolean; by: string; n: number; quiet?: boolean; inner?: boolean }
  | { type: 'sheared'; b: Building; from: number; quiet?: boolean }
  | { type: 'collapsed'; b: Building; remote?: boolean; quiet?: boolean };

export const buildingId = (cell: string, lx: number, lz: number) => `${cell}|${Math.round(lx * 10)}|${Math.round(lz * 10)}`;

/** The structure cell a building id names. */
const cellOf = (id: string) => id.slice(0, Math.max(0, id.lastIndexOf('|', id.lastIndexOf('|') - 1)));

type Damaged = Extract<BuildingEvent, { type: 'damaged' }>;
/** A strike before it is counted. */
type Strike = Omit<Damaged, 'by' | 'n' | 'quiet'>;

/**
 * Whether a hole `up` metres above the building's base went with its top floors. The new roof can
 * be hit too, and its height is sent in whole centimetres, so a strike a centimetre over still counts as on it.
 */
export const goneWithTop = (b: Building, up: number) => b.cut !== undefined && up > b.cut + 0.01;

/** Blown through the wall, not just pocked: such holes are kept before bullet strikes. */
const isBreach = (row: number[]) => row[1] >= BLAST_BIT || row[5] >= HEAVY_ROUND;

/** Add a strike to a list, dropping the oldest of its sort once there are enough. */
function keep(list: number[][], row: number[]): void {
  const big = isBreach(row), most = big ? KEEP_BREACHES : KEEP_POCKS;
  let n = 0;
  for (const r of list) if (isBreach(r) === big) n++;
  if (n >= most) list.splice(list.findIndex((r) => isBreach(r) === big), 1);
  list.push(row);
}

/** A strike as numbers: its number, face, place on the building (cm, along its own axes and up from its base) and damage. */
function packStrike(seq: number, e: Strike): number[] {
  const b = e.b, dx = e.x - b.x, dz = e.z - b.z;
  const nx = e.nx * b.cos + e.nz * b.sin, nz = -e.nx * b.sin + e.nz * b.cos;
  const face = Math.abs(e.ny) > 0.5 ? (e.ny > 0 ? 4 : 5) : Math.abs(nx) > Math.abs(nz) ? (nx > 0 ? 0 : 1) : nz > 0 ? 2 : 3;
  const cm = (v: number) => Math.round(v * 100);
  return [seq, face + (e.blast ? BLAST_BIT : 0), cm(dx * b.cos + dz * b.sin), cm(e.y - b.base), cm(-dx * b.sin + dz * b.cos), Math.max(1, Math.round(e.amount))];
}

const FACES = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];

/** The strike as an event here. Its place is held to the building, whatever the network said. */
function unpackStrike(b: Building, by: string, row: number[], quiet: boolean): Damaged {
  const [n, f, cx, cy, cz, amount] = row, [nx, ny, nz] = FACES[f % BLAST_BIT] ?? FACES[4];
  const lx = Math.max(-b.hx, Math.min(b.hx, cx / 100)), lz = Math.max(-b.hz, Math.min(b.hz, cz / 100));
  return {
    type: 'damaged', b, by, n, quiet, amount, blast: f >= BLAST_BIT,
    x: b.x + lx * b.cos - lz * b.sin, y: b.base + Math.max(0, Math.min(b.height, cy / 100)), z: b.z + lx * b.sin + lz * b.cos,
    nx: nx * b.cos - nz * b.sin, ny, nz: nx * b.sin + nz * b.cos,
  };
}

export class BuildingDamage {
  readonly buildings = new Map<string, Building>();
  events: BuildingEvent[] = [];

  constructor(private colliders: ColliderSet) {}

  /** This game's name for its own damage: its id in the room can be handed to someone else later. */
  readonly me = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  /** Note what this player does to buildings, for multiplayer to collect (takeShared). */
  share = false;
  /** Who did how much to each building, by building id and then player. */
  private dealt = new Map<string, Map<string, Dealt>>();
  /** Damaged by other players before this game had loaded them. */
  private unseen = new Set<string>();
  /** This player's strikes on each building since they were last collected. */
  private fresh = new Map<string, number[][]>();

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
      // Gather the boxes stacked here to know its full height. Its footprint is the widest of
      // them, whichever was hit, so its strength comes out the same in every player's game.
      let top = data[o + 1] + data[o + 4], base = data[o + 1] - data[o + 4], wide = o;
      for (let k = 0; k < data.length; k += COLLIDER_STRIDE) {
        if (data[k + 8] !== ColliderKind.Building || data[k] !== lx || data[k + 2] !== lz) continue;
        top = Math.max(top, data[k + 1] + data[k + 4]);
        base = Math.min(base, data[k + 1] - data[k + 4]);
        if (data[k + 3] * data[k + 5] > data[wide + 3] * data[wide + 5]) wide = k;
      }
      const hx = data[wide + 3], hz = data[wide + 5], height = top - base;
      const hp = Math.min(HP_MAX, Math.max(HP_MIN, 4 * hx * hz * height * HP_PER_M3));
      b = { id, cell, lx, lz, x: x0 + lx, z: z0 + lz, base, height, hx, hz, cos: data[wide + 6], sin: data[wide + 7], hp, maxHp: hp, down: false };
      this.buildings.set(id, b);
      if (this.unseen.delete(id)) this.catchUp(b);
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
    if (hit.inner) {
      // Something in one of its rooms: marked here, and no harm to the building.
      this.events.push({ type: 'damaged', b, x: hit.x, y: hit.y, z: hit.z, nx: hit.nx, ny: hit.ny, nz: hit.nz, amount: Math.min(dmg, 30), blast: false, by: this.me, n: 0, inner: true });
      return;
    }
    this.strike({ type: 'damaged', b, x: hit.x, y: hit.y, z: hit.z, nx: hit.nx, ny: hit.ny, nz: hit.nz, amount: dmg, blast: false });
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
      this.strike({
        type: 'damaged', b,
        x: b.x + px * b.cos - pz * b.sin, y: hy, z: b.z + px * b.sin + pz * b.cos,
        nx: lnx * b.cos - lnz * b.sin, ny: 0, nz: lnx * b.sin + lnz * b.cos,
        amount: dmg, blast: true,
      });
    });
  }

  /** This player damaged a building: count it, keep the hole and draw it. */
  private strike(e: Strike): void {
    const b = e.b, d = this.dealtBy(b.id, this.me)!;
    d.total += Math.max(1, Math.round(e.amount * TENTHS));
    d.seq = this.nextNumber(b.id);
    const row = packStrike(d.seq, e);
    // Drawn from the same whole numbers the others are sent, so the hole is the same one to the millimetre.
    this.events.push(unpackStrike(b, this.me, row, false));
    if (this.share) {
      d.seen.add(d.seq);
      keep(d.strikes, row);
      let list = this.fresh.get(b.id);
      if (!list) this.fresh.set(b.id, (list = []));
      keep(list, row);
    }
    this.settle(b, false, false);
  }

  /**
   * The number for this player's next strike on a building: after every one known here, anyone's.
   * Holes are worked out in this order (WallHoles), so a new strike never shifts one its player had already seen.
   */
  private nextNumber(id: string): number {
    let last = 0;
    for (const d of this.dealt.get(id)?.values() ?? []) if (d.seq < MAX_NUMBER) last = Math.max(last, d.seq);
    return last + 1;
  }

  private dealtBy(id: string, who: string): Dealt | null {
    let all = this.dealt.get(id);
    if (!all) this.dealt.set(id, (all = new Map()));
    let d = all.get(who);
    if (!d) {
      if (all.size >= MAX_SOURCES && who !== this.me) return null;
      all.set(who, (d = { total: 0, strikes: [], seen: new Set(), seq: 0 }));
    }
    return d;
  }

  /** Work out what everyone's damage together has left of a building, and break it accordingly. */
  private settle(b: Building, remote: boolean, quiet: boolean): void {
    if (b.down) return;
    let lost = 0;
    for (const d of this.dealt.get(b.id)?.values() ?? []) lost += d.total;
    b.hp = b.maxHp - lost / TENTHS;
    if (b.hp <= 0) this.bringDown(b, remote, quiet);
    else if (b.cut === undefined && b.height >= SHEAR_MIN && b.hp < b.maxHp * SHEAR_AT) {
      // Too much of it gone to hold up the top floors. How many go follows from where it stands.
      const k = Math.abs(Math.sin(b.lx * 12.9898 + b.lz * 78.233));
      const from = b.height;
      b.cut = b.height * (0.5 + 0.22 * k);
      const data = this.colliders.cellData(b.cell);
      if (data) this.shearIn(b, data);
      // The holes in the floors that went are gone too.
      for (const d of this.dealt.get(b.id)?.values() ?? []) d.strikes = d.strikes.filter((s) => !goneWithTop(b, s[3] / 100));
      this.events.push({ type: 'sheared', b, from, quiet });
    }
  }

  private bringDown(b: Building, remote: boolean, quiet: boolean): void {
    b.hp = 0;
    b.down = true;
    this.flatten(b);
    // Rubble has no holes to remember.
    for (const d of this.dealt.get(b.id)?.values() ?? []) d.strikes = [];
    this.events.push({ type: 'collapsed', b, remote, quiet });
  }

  // ---- Sharing it ------------------------------------------------------------------------

  /** What this player did to buildings since the last call, for everyone else. */
  takeShared(): DamageRecord[] {
    const out: DamageRecord[] = [];
    for (const [i, h] of this.fresh) out.push({ i, s: this.me, t: this.dealt.get(i)!.get(this.me)!.total, h: h.flat() });
    this.fresh.clear();
    return out;
  }

  /**
   * All the damage known here, anyone's, for a player who joins (buildings already down go as
   * collapses). `mine`: only this player's, down or not, for a room this game comes back to.
   */
  allShared(mine = false): DamageRecord[] {
    const out: DamageRecord[] = [];
    for (const [i, all] of this.dealt) {
      if (!mine && this.buildings.get(i)?.down) continue;
      for (const [s, d] of all) if (d.total && (!mine || s === this.me)) out.push({ i, s, t: d.total, h: d.strikes.flat() });
    }
    return out;
  }

  /** Damage done by another player. `quiet`: earlier, before this game was there to see it. */
  takeRecord(r: DamageRecord, quiet: boolean): void {
    if (this.pendingRemote.has(r.i)) return;
    // Untouched here so far, it is known by its boxes if its cell is loaded.
    const cell = cellOf(r.i), loaded = this.colliders.loadedCell(cell);
    const b = this.buildings.get(r.i) ?? (loaded && this.meet(cell, r.i, loaded.data, loaded.x0, loaded.z0));
    if (b?.down) return;
    if (!b && !this.unseen.has(r.i) && this.unseen.size >= MAX_UNSEEN) return;
    const d = this.dealtBy(r.i, r.s);
    if (!d) return;
    d.total = Math.max(d.total, r.t);
    for (let k = 0; k + STRIKE_STRIDE <= r.h.length; k += STRIKE_STRIDE) {
      const row = r.h.slice(k, k + STRIKE_STRIDE);
      if (d.seen.has(row[0])) continue;
      d.seen.add(row[0]);
      d.seq = Math.max(d.seq, row[0]);
      // Aimed at floors that are no longer there.
      if (b && goneWithTop(b, row[3] / 100)) continue;
      keep(d.strikes, row);
      // The other player's rounds are drawn here with their own sparks: a bullet strike only needs its mark.
      if (b) this.events.push(unpackStrike(b, r.s, row, quiet || !isBreach(row)));
    }
    if (b) this.settle(b, true, quiet);
    else this.unseen.add(r.i);
  }

  /** A building that other players damaged has just been loaded: it stands as they left it. */
  private catchUp(b: Building): void {
    for (const [who, d] of this.dealt.get(b.id) ?? []) for (const row of d.strikes) this.events.push(unpackStrike(b, who, row, true));
    this.settle(b, true, true);
  }

  /** Find a building's box in its loaded cell and take the building in. */
  private meet(cell: string, id: string, data: Float32Array, x0: number, z0: number): Building | null {
    for (let k = 0; k < data.length; k += COLLIDER_STRIDE) {
      if (data[k + 8] === ColliderKind.Building && buildingId(cell, data[k], data[k + 2]) === id) return this.make(cell, k, data, x0, z0);
    }
    return null;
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

  /** Bring a building down from elsewhere (another player's world). `quiet`: it fell earlier. */
  collapse(id: string, quiet = false): void {
    const b = this.buildings.get(id);
    if (b) {
      if (!b.down) this.bringDown(b, true, quiet);
      return;
    }
    this.pendingRemote.add(id);
    // Its cell may already be loaded with the building untouched here: bring it down now.
    const cell = cellOf(id), loaded = this.colliders.loadedCell(cell);
    if (loaded) this.meetFallen(cell, id, loaded.data, loaded.x0, loaded.z0, quiet);
  }

  private meetFallen(cell: string, id: string, data: Float32Array, x0: number, z0: number, quiet: boolean): void {
    this.unseen.delete(id);
    const b = this.meet(cell, id, data, x0, z0);
    if (!b) return;
    this.pendingRemote.delete(id);
    if (b.down) return;
    this.bringDown(b, true, quiet);
    // A cell on its way in is not in the collider set yet.
    this.flattenIn(b, data);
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
    // Brought down or damaged in another player's world before this one had loaded them.
    const here = (id: string) => id.startsWith(`${cell}|`);
    for (const id of [...this.pendingRemote]) if (here(id)) this.meetFallen(cell, id, data, x0, z0, true);
    for (const id of [...this.unseen]) {
      if (!here(id)) continue;
      const b = this.meet(cell, id, data, x0, z0);
      // Not in the collider set yet, so its boxes are changed here.
      if (b?.down) this.flattenIn(b, data);
      else if (b?.cut !== undefined) this.shearIn(b, data);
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
