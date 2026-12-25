import { craterDelta, NUKE, shockHarm, shockRadius, standing, stepFall, type NukeFall } from '../data/nuke';
import { PROPS } from '../data/world';
import { COLLIDER_STRIDE, ColliderKind } from '../world/structures';
import type { ColliderSet } from './colliders';

/**
 * The nuclear bomb once it has left the aircraft: the fall under its parachutes, the burst, and
 * the shock running out over the country.
 *
 * Only one hangs in the air at a time. What a burst does is a rule, not a list: a building is as
 * tall as its distance from the burst leaves it, whether it was loaded at the time or streams in
 * an hour later (the scenery shaders in render/nukeWarp.ts follow the same rule). So all that
 * travels between players is where and when.
 *
 * Online the news rides on building-collapse events, like felled trees do, with ids that start
 * "N:", so the relay passes it on as it is. The game that dropped a bomb says when it bursts and
 * counts the damage done to it on the way down; if that game falls silent, the others burst it
 * themselves a moment after it was due.
 */

export const NUKE_ID = 'N:';
/** Bursts remembered: as many as the shaders can draw. */
const MOST = 3;
/** Others wait this long past the due time for word from the game that dropped it, s. */
const GRACE = 2.5;
/** Damage to somebody else's bomb goes out this often, s. */
const TELL = 0.25;
/** Trees and masts are down out to here, m (a little further out only some of them are, see the shaders). */
const FLAT_TREES = 17500;

export interface NukeBomb {
  serial: string;
  /** Who dropped it (their id in the room, 0 alone), and whether that is this player. */
  by: number;
  mine: boolean;
  fall: NukeFall;
  /** Where it comes down, and seconds until it bursts. */
  at: { x: number; y: number; z: number };
  left: number;
  hp: number;
  /** Damage done to it here and not yet passed on. */
  owed: number;
  tell: number;
}

export interface NukeBlast {
  serial: string;
  x: number;
  y: number;
  z: number;
  by: number;
  mine: boolean;
  /** Seconds since it burst, and how far the shock has got, m. */
  t: number;
  shock: number;
  /** It dug a crater (not at sea, nor where teams start). */
  crater: boolean;
  /** This player has been through it, or was not there to be. */
  met: boolean;
  /** Heard here: the shock front has gone past the camera. */
  heard: boolean;
  /** Joined after the fact: no flash, no noise. */
  old: boolean;
  /** Cells of scenery already flattened. */
  done: Set<string>;
}

export type NukeEvent =
  | { type: 'release'; bomb: NukeBomb }
  | { type: 'chute'; bomb: NukeBomb }
  | { type: 'burst'; blast: NukeBlast }
  /** The shock front goes past the camera, `r` m from the burst. */
  | { type: 'shock'; blast: NukeBlast; r: number }
  | { type: 'defused'; bomb: NukeBomb };

export interface NukeWorld {
  ground(x: number, z: number): number;
  /** No crater may be dug here: teams start here. */
  safe(x: number, z: number): boolean;
  colliders: ColliderSet;
  /** The shock has gone from `from` to `to` metres out: whatever stands in between is hit. */
  sweep(b: NukeBlast, from: number, to: number): void;
  /** The shape of the ground has changed. */
  dug(): void;
}

/** What a cell's boxes were before (height of the middle, half height) and what the blast made them. */
interface Kept {
  was: Float32Array;
  now: Float32Array;
}

export class NukeWar {
  bomb: NukeBomb | null = null;
  readonly blasts: NukeBlast[] = [];
  /** Seconds until another may be dropped. */
  cooldown = 0;
  /** A match: the wait between bombs is longer. */
  match = false;
  /** Online: pass this on to everyone (set by Multiplayer), and this player's id. */
  send: ((id: string) => void) | null = null;
  me = 0;
  /** One has burst just now (not one from before this player joined). */
  onBurst: ((b: NukeBlast) => void) | null = null;
  private events: NukeEvent[] = [];
  /** Bombs that have burst or been shot down, by serial: late news of them changes nothing. */
  private over = new Set<string>();
  private kept = new WeakMap<Float32Array, Kept>();

  constructor(private world: NukeWorld) {}

  /** Why no bomb may go just now, or null. */
  hold(): string | null {
    if (this.bomb) return 'A B53 is already falling';
    if (this.cooldown <= 0) return null;
    const s = Math.ceil(this.cooldown);
    return `Next B53 in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  /** This player let one go. */
  drop(r: { x: number; y: number; z: number; vx: number; vy: number; vz: number }): NukeBomb {
    const fall: NukeFall = { x: r.x, y: r.y, z: r.z, vx: r.vx, vy: r.vy, vz: r.vz, age: 0, chute: 0, landed: false };
    const serial = Math.floor(Math.random() * 1679616).toString(36).padStart(4, '0');
    const b = this.hang(serial, this.me, true, fall);
    this.send?.(this.releaseId(b));
    return b;
  }

  private hang(serial: string, by: number, mine: boolean, fall: NukeFall): NukeBomb {
    const n = { ...fall };
    for (let k = 0; k < 5000 && !n.landed; k++) stepFall(n, n.chute >= 1 ? 0.25 : 0.05, this.world.ground);
    const b: NukeBomb = { serial, by, mine, fall, at: { x: n.x, y: n.y, z: n.z }, left: Math.max(n.age, NUKE.fall.fuze) - fall.age, hp: NUKE.target.hp, owed: 0, tell: 0 };
    this.bomb = b;
    this.events.push({ type: 'release', bomb: b });
    return b;
  }

  /** Something hit the bomb on its way down. */
  hurt(amount: number): void {
    const b = this.bomb;
    if (!b || amount <= 0) return;
    if (b.mine) this.wear(b, amount);
    else b.owed += amount;
  }

  private wear(b: NukeBomb, amount: number): void {
    b.hp -= amount;
    if (b.hp > 0 || this.bomb !== b) return;
    this.send?.(`${NUKE_ID}X:${b.serial}`);
    this.fizzle(b);
  }

  /** Shot to pieces: the case breaks open and nothing more. */
  private fizzle(b: NukeBomb): void {
    this.bomb = null;
    this.over.add(b.serial);
    this.cooldown = Math.max(this.cooldown, NUKE.openCooldown);
    this.events.push({ type: 'defused', bomb: b });
  }

  /** Advance by `dt` s. `ear`: where the camera is. */
  update(dt: number, ear: { x: number; y: number; z: number }): void {
    this.cooldown = Math.max(0, this.cooldown - dt);
    const b = this.bomb;
    if (b && dt > 0) {
      const packed = b.fall.chute <= 0;
      for (let left = dt; left > 1e-6; left -= 0.05) stepFall(b.fall, Math.min(0.05, left), this.world.ground);
      if (packed && b.fall.chute > 0) this.events.push({ type: 'chute', bomb: b });
      b.left -= dt;
      b.tell -= dt;
      if (b.owed > 0 && b.tell <= 0) {
        b.tell = TELL;
        this.send?.(`${NUKE_ID}D:${b.serial}:${Math.ceil(b.owed)}`);
        b.owed = 0;
      }
      if (b.left <= (b.mine ? 0 : -GRACE)) {
        const x = Math.round(b.fall.x), z = Math.round(b.fall.z);
        if (b.mine) this.send?.(this.burstId(b.serial, x, z, 0, b.by));
        this.burst(b.serial, x, z, 0, b.by, b.mine);
      }
    }
    for (const q of this.blasts) {
      const from = q.shock;
      if (dt > 0) {
        const dug = q.crater && from < 1400;
        q.t += dt;
        // Inside the fireball there is nothing to wait for.
        q.shock = Math.max(NUKE.fireball, shockRadius(q.t));
        if (dug && q.shock >= 1400) this.world.dug();
        if (from < NUKE.reach + 2000) this.world.sweep(q, from, q.shock);
        const r = Math.hypot(ear.x - q.x, ear.y - q.y, ear.z - q.z);
        if (!q.heard && shockRadius(q.t) >= r) {
          q.heard = true;
          if (!q.old) this.events.push({ type: 'shock', blast: q, r });
        }
      }
      this.flatten(q);
    }
  }

  private burst(serial: string, x: number, z: number, age: number, by: number, mine: boolean): void {
    if (this.blasts.some((q) => q.serial === serial)) return;
    if (this.bomb?.serial === serial) this.bomb = null;
    this.over.add(serial);
    const y = Math.max(0, this.world.ground(x, z)), old = age > 6;
    const q: NukeBlast = { serial, x, y, z, by, mine, t: age, shock: old ? shockRadius(age) : 0, crater: y > 1 && !this.world.safe(x, z), met: old, heard: old, old, done: new Set() };
    this.blasts.push(q);
    if (this.blasts.length > MOST) {
      this.blasts.shift();
      this.rebuild();
    }
    if (old && q.crater) this.world.dug();
    this.cooldown = Math.max(this.cooldown, (this.match ? NUKE.cooldown : NUKE.openCooldown) - age);
    this.events.push({ type: 'burst', blast: q });
    if (!old) this.onBurst?.(q);
  }

  /** A new round, or a new world: everything stands again. */
  clear(): void {
    this.bomb = null;
    this.cooldown = 0;
    if (!this.blasts.length) return;
    this.blasts.length = 0;
    this.rebuild();
    this.world.dug();
  }

  // ---- What it leaves standing ----------------------------------------------------------

  /** How much of a building's height is left at a point (1: all of it). */
  left(x: number, z: number): number {
    let k = 1;
    for (const q of this.blasts) {
      const d = Math.hypot(x - q.x, z - q.z);
      if (q.shock >= d) k = Math.min(k, standing(d));
    }
    return k;
  }

  /** Change in the height of the ground. */
  dig(x: number, z: number): number {
    let dy = 0;
    for (const q of this.blasts) if (q.crater && q.shock >= 1400) dy += craterDelta(Math.hypot(x - q.x, z - q.z));
    return dy;
  }

  /** Every cell of scenery the shock has crossed since last time. */
  private flatten(q: NukeBlast): void {
    this.world.colliders.each((key, c) => {
      if (q.done.has(key)) return;
      // (Forest cells' keys begin with an f; see cellKey in trees.ts.)
      const half = (key.startsWith('f') ? PROPS.forestCell : PROPS.structureCell) / 2, d = Math.hypot(c.x0 + half - q.x, c.z0 + half - q.z);
      if (d > q.shock) return;
      q.done.add(key);
      if (d < NUKE.reach) this.press(c.data, c.x0, c.z0, q);
    });
  }

  private press(data: Float32Array, x0: number, z0: number, q: NukeBlast): void {
    const n = data.length / COLLIDER_STRIDE;
    let k = this.kept.get(data);
    if (!k) {
      const was = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        was[i * 2] = data[i * COLLIDER_STRIDE + 1];
        was[i * 2 + 1] = data[i * COLLIDER_STRIDE + 4];
      }
      this.kept.set(data, (k = { was, now: was.slice() }));
    }
    for (let i = 0; i < n; i++) {
      const o = i * COLLIDER_STRIDE, y = data[o + 1], hy = data[o + 4], kind = data[o + 8];
      if (hy <= 0.01) continue;
      const d = Math.hypot(x0 + data[o] - q.x, z0 + data[o + 2] - q.z), pit = q.crater && d < NUKE.crater.r * 1.5;
      if (pit || (kind >= ColliderKind.Mast && d < FLAT_TREES)) {
        data[o + 1] = -1e4;
        data[o + 4] = 0;
      } else if (kind === ColliderKind.Building || kind === ColliderKind.Helipad) {
        // A tower's crown and a rooftop pad come down with what they stood on.
        const base = y - hy, rise = base - this.world.ground(x0 + data[o], z0 + data[o + 2]), up = rise > 3 ? rise : 0, stands = standing(d);
        if (kind === ColliderKind.Helipad && !up) continue;
        const h = kind === ColliderKind.Building ? hy * stands : hy;
        data[o + 1] = base - up * (1 - stands) + h;
        data[o + 4] = h;
      } else continue;
      k.now[i * 2] = data[o + 1];
      k.now[i * 2 + 1] = data[o + 4];
    }
  }

  /** Put the loaded cells back as they were, then flatten them again by the blasts still remembered. */
  private rebuild(): void {
    this.world.colliders.each((_, c) => {
      const k = this.kept.get(c.data);
      if (!k) return;
      this.kept.delete(c.data);
      for (let i = 0; i < k.was.length / 2; i++) {
        const o = i * COLLIDER_STRIDE;
        // Brought down by something else since: that stays down.
        if (c.data[o + 1] !== k.now[i * 2] || c.data[o + 4] !== k.now[i * 2 + 1]) continue;
        c.data[o + 1] = k.was[i * 2];
        c.data[o + 4] = k.was[i * 2 + 1];
      }
    });
    for (const q of this.blasts) q.done.clear();
  }

  /** A cell of scenery has gone (or come in afresh). */
  forget(key: string): void {
    for (const q of this.blasts) q.done.delete(key);
  }

  // ---- The wire -------------------------------------------------------------------------

  private releaseId(b: NukeBomb): string {
    const f = b.fall, n = [f.x, f.y, f.z, f.vx, f.vy, f.vz, f.age * 10, b.by];
    return `${NUKE_ID}R:${b.serial}:${n.map(i36).join(':')}`;
  }

  private burstId(serial: string, x: number, z: number, age: number, by: number): string {
    return `${NUKE_ID}B:${serial}:${[x, z, age * 10, by].map(i36).join(':')}`;
  }

  /** All that has happened, for someone who has just joined. */
  news(): string[] {
    const out = this.blasts.map((q) => this.burstId(q.serial, q.x, q.z, q.t, q.by));
    if (this.bomb) out.push(this.releaseId(this.bomb));
    return out;
  }

  /** Word from another player's game. `from`: whose. False if it is not about a nuclear bomb. */
  hear(id: string, from: number): boolean {
    if (!id.startsWith(NUKE_ID)) return false;
    const [, what, serial, ...rest] = id.split(':'), v = rest.map((s) => (/^-?[0-9a-z]{1,9}$/.test(s) ? parseInt(s, 36) : NaN));
    if (!/^[0-9a-z]{1,8}$/.test(serial ?? '') || !v.every(Number.isFinite)) return true;
    const b = this.bomb?.serial === serial ? this.bomb : null;
    if (what === 'R' && v.length === 8) {
      if (this.over.has(serial) || this.bomb || Math.hypot(v[3], v[4], v[5]) > 600) return true;
      const fall: NukeFall = { x: v[0], y: v[1], z: v[2], vx: v[3], vy: v[4], vz: v[5], age: 0, chute: 0, landed: false };
      // Told late: it opened its canopies when it did, not now.
      const age = Math.max(0, v[6] / 10);
      if (age > 1) {
        fall.age = age;
        const agl = fall.y - this.world.ground(fall.x, fall.z);
        fall.chute = agl < NUKE.fall.chuteAgl - 60 ? 1 : 0;
      }
      this.hang(serial, v[7], v[7] === this.me && this.me !== 0, fall);
    } else if (what === 'D' && v.length === 1) {
      const dmg = parseInt(rest[0], 10);
      if (b?.mine && dmg > 0) this.wear(b, Math.min(dmg, 400));
    } else if (what === 'X') {
      // Only the game that dropped it can say so.
      if (b && from === b.by) this.fizzle(b);
      this.over.add(serial);
    } else if (what === 'B' && v.length === 4) this.burst(serial, v[0], v[1], Math.max(0, v[2] / 10), v[3], v[3] === this.me && this.me !== 0);
    return true;
  }

  takeEvents(): NukeEvent[] {
    return this.events.splice(0);
  }
}

const i36 = (v: number) => Math.round(v).toString(36);

/** What the shock does to somebody `r` m from the burst: damage (1 is a whole vehicle's worth) and how hard it throws them, m/s. */
export function shockAt(r: number): { harm: number; push: number } {
  return { harm: shockHarm(r), push: r > NUKE.reach ? 0 : 60 * Math.pow(1 - r / NUKE.reach, 1.5) + 3 };
}
