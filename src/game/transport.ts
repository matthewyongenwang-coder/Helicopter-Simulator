import type { PerkEffects } from '../data/perks';
import { NAV, ROPE, SQUAD, TRANSPORT, type TroopDoor } from '../data/squads';
import type { VehicleSpec } from '../data/vehicles';
import type { Body } from '../sim/body';
import { count } from './squadFight';
import type { Cabin, Rope, Squad, SquadSim } from './squads';

type Way = 'in' | 'out';

/** Why the crew cannot do it. */
export type Refusal = 'seats' | 'full' | 'land' | 'stop' | 'hover' | 'high' | 'heavy' | 'none' | 'ground' | 'way';

export type TransportEvent =
  | { type: 'boarded' | 'landed'; men: number }
  /** One more soldier aboard is back on their feet; `crew`: at a supply point, not by the medic. */
  | { type: 'healed'; men: number; crew: boolean }
  | { type: 'broken'; way: Way }
  /** The ropes were let go with this many still in the cabin. */
  | { type: 'cut'; left: number }
  | { type: 'lost'; men: number }
  /** A squad on the ground sets off for a compound (Assault), or finds no way there on foot. */
  | { type: 'attacking' | 'cutOff'; name: string }
  /** One moves into the yard of a fallen compound; takes it; or a compound taken has nobody left in it (Holds). */
  | { type: 'securing' | 'captured' | 'abandoned'; name: string }
  /** A squad somewhere needs fetching, has been picked up, has reached a supply point, or is gone (Rescues). */
  | { type: 'stranded' | 'rescued' | 'delivered' | 'strandedLost'; men: number; dist: number }
  | { type: 'refused'; why: Refusal; over: number };

/** What the crew chief would say, for the HUD. */
export interface TransportStatus {
  /** Squads it has room for (0: it carries none), and the soldiers left in each one aboard. */
  seats: number;
  aboard: number[];
  /** Soldiers on the move between the ground and the cabin: how many are through, of how many. `rope`: they are going down ropes. */
  moving: { way: Way; done: number; of: number; rope: boolean } | null;
  /** In the air: the key would put them down ropes from here. The height they would go down from. */
  rope: boolean;
  height: number;
  /** What the key does now, and what holding it does. */
  press: Way | null;
  hold: Way | null;
  /** A squad is within reach, or people aboard want out, but something is in the way. */
  why: Refusal | null;
  /** Kilograms over the limit with that squad aboard. */
  over: number;
  /** The nearest friendly squad that could be picked up. */
  near: { x: number; y: number; z: number; dist: number; men: number; stranded: boolean } | null;
}

/**
 * Squads riding in the player's vehicle: who can get in, who can get out and where, and what
 * they weigh. Land by a friendly squad and press the key: they run to the doors and climb in.
 * They get out on the ground too, or down ropes from a helicopter in a low hover. Whoever is
 * aboard shares the vehicle's fate.
 */
export class Transport {
  readonly aboard: Squad[] = [];
  readonly status: TransportStatus = { seats: 0, aboard: [], moving: null, press: null, hold: null, rope: false, height: 0, why: null, over: 0, near: null };
  /** Hanging from the helicopter, or falling after they were let go. */
  readonly ropes: Rope[] = [];
  private events: TransportEvent[] = [];
  private spec: VehicleSpec | null = null;
  /** The squad getting in or out, or still on its way over to the vehicle. */
  private busy: { q: Squad; way: Way; cabin: Cabin; of: number; coming: number; ropes?: Rope[] } | null = null;
  private settled = 0;
  /** In a steady hover, low enough for ropes, for this long. */
  private hung = 0;
  /** What was last done on this landing: the key goes on doing it. */
  private last: Way | null = null;
  private heldFor = -1;
  private heal = 0;

  constructor(private sim: SquadSim, private team: 0 | 1 = 0) {}

  /** A fresh vehicle: nobody aboard. `on` is false where there are no squads to carry (matches, so far). */
  serve(spec: VehicleSpec, on = true): void {
    if (this.busy?.ropes) this.sim.cutLoose(this.busy.q, true);
    else if (this.busy) this.sim.breakOff(this.busy.q);
    this.busy = null;
    this.ropes.length = 0;
    this.spec = spec;
    this.aboard.length = 0;
    this.events.length = 0;
    this.settled = this.hung = this.heal = 0;
    this.last = null;
    this.heldFor = -1;
    Object.assign(this.status, { seats: on ? spec.squads ?? 0 : 0, aboard: [], moving: null, press: null, hold: null, rope: false, height: 0, why: null, over: 0, near: null });
  }

  takeEvents(): TransportEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  /** The key went down. */
  press(): void {
    this.heldFor = 0;
  }

  /** `served`: it stands at a supply point with the crew at work, who see to the wounded aboard as well. */
  update(dt: number, v: Body, held: boolean, perk?: PerkEffects, served = false): void {
    const S = this.status, seats = S.seats;
    this.moveRopes(dt, v);
    if (v.destroyed) {
      this.loseAll(v);
      return;
    }
    const near = seats ? this.nearest(v) : null;
    // Coming down: have the ground there ready before anyone steps on to it.
    if (seats && v.tel.radarAlt < 80) {
      this.sim.nav.tileAt(v.pos.x, v.pos.z);
      // All round it too: they may form up across the edge of a tile.
      for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) this.sim.nav.tileAt(v.pos.x + dx * TRANSPORT.reach, v.pos.z + dz * TRANSPORT.reach);
    }
    const landed = v.tel.onGround && this.level(v);
    const slow = v.vel.len();
    this.settled = landed && slow < TRANSPORT.maxSpeed ? this.settled + dt : 0;
    if (!v.tel.onGround) this.last = null;
    // In the air: how high above where soldiers would stand, and is it holding still?
    const flying = v.kind === 'heli' && !v.tel.onGround, high = v.pos.y - v.restHeight - this.sim.stand(v.pos.x, v.pos.z);
    const drift = Math.hypot(v.vel.x, v.vel.z), calm = drift < ROPE.drift && Math.abs(v.vel.y) < ROPE.climb;
    this.hung = flying && calm && high <= ROPE.max ? this.hung + dt : 0;

    if (this.busy) this.carryOn(dt, v, this.busy.ropes ? drift < ROPE.loose && high < ROPE.tooHigh : landed && slow < TRANSPORT.rolling);

    // What could be done here, and what stands in the way of it.
    const ready = this.settled >= TRANSPORT.settle && !this.busy;
    const room = this.aboard.length < seats, reach = !!near && near.d <= TRANSPORT.reach;
    const over = near ? this.overweight(v, near.q) : 0;
    const canIn = ready && room && reach && over <= 0;
    const rope = !this.busy && this.hung >= ROPE.settle && this.aboard.length > 0;
    const canOut = (ready && this.aboard.length > 0) || rope;
    let why: Refusal | null = null;
    if (this.busy) why = null;
    else if (flying && this.aboard.length && !rope && high < ROPE.hail && drift < ROPE.hailSpeed) why = high > ROPE.max ? 'high' : 'hover';
    else if (v.tel.onGround && !landed) why = this.aboard.length || reach ? 'ground' : null;
    else if (reach && landed && !ready && slow >= TRANSPORT.maxSpeed) why = 'stop';
    else if (reach && landed && !canOut) why = !room ? 'full' : over > 0 ? 'heavy' : null;
    // Arriving with people aboard, they are what this landing is for; after that the key goes on as it began.
    const first: Way | null = canIn && canOut ? this.last ?? 'out' : canIn ? 'in' : canOut ? 'out' : null;
    const other: Way | null = canIn && canOut ? (first === 'in' ? 'out' : 'in') : null;
    this.key(dt, v, held, first, other, near?.q ?? null, { reach, room, over, landed, slow, high, rope });

    const B = this.busy as Transport['busy'];
    S.press = B ? null : first;
    S.hold = B ? null : other;
    S.rope = rope && !B;
    S.height = flying ? Math.max(0, high) : 0;
    S.why = why;
    S.over = Math.max(0, Math.ceil(over / 10) * 10);
    S.near = near && { x: near.q.x, y: near.q.y, z: near.q.z, dist: near.d, men: count(near.q.alive), stranded: near.q.stranded };
    S.moving = B ? { way: B.way, of: B.of, done: B.way === 'in' ? count(B.q.alive & B.q.inside) : B.of - count(B.q.alive & (B.q.inside | B.q.roped)), rope: !!B.ropes } : null;

    // The crew of a supply point, or a medic aboard in flight: one soldier back on their feet at a time.
    const hurt = this.aboard.find((q) => count(q.alive) < SQUAD.size);
    const every = served ? TRANSPORT.mend : perk?.medic && !v.tel.onGround ? perk.medic : 0;
    if (every && hurt) {
      this.heal += dt;
      if (this.heal >= every && this.margin(v) >= SQUAD.soldierMass) {
        this.heal = 0;
        this.sim.revive(hurt);
        this.events.push({ type: 'healed', men: count(hurt.alive), crew: served });
      }
    } else this.heal = 0;

    S.aboard = this.aboard.map((q) => count(q.alive));
    let men = S.aboard.reduce((a, b) => a + b, 0);
    if (B) men += count(B.q.alive & B.q.inside);
    v.cargo = men * SQUAD.soldierMass;
  }

  /** The nearest friendly squad on the ground, and how far off it is. */
  private nearest(v: Body): { q: Squad; d: number } | null {
    let q: Squad | null = null, d = Infinity;
    for (const s of this.sim.squads) {
      if (s.team !== this.team || !s.alive || s.ride) continue;
      const e = Math.hypot(s.x - v.pos.x, s.z - v.pos.z);
      if (e < d) {
        d = e;
        q = s;
      }
    }
    return q && { q, d };
  }

  /** It stands where soldiers can walk up to it: not on a roof, nor in the water. */
  private level(v: Body): boolean {
    const y = this.sim.stand(v.pos.x, v.pos.z);
    return y > NAV.waterLine && v.pos.y - v.restHeight - y < TRANSPORT.step;
  }

  /** Kilograms it can still take. What is on tracks does not notice. */
  private margin(v: Body): number {
    return v.kind === 'ground' ? Infinity : this.spec!.mass.maxTakeoff - v.tel.mass;
  }

  private overweight(v: Body, q: Squad): number {
    return Math.max(0, count(q.alive) * SQUAD.soldierMass - this.margin(v));
  }

  private key(dt: number, v: Body, held: boolean, first: Way | null, other: Way | null, near: Squad | null, at: { reach: boolean; room: boolean; over: number; landed: boolean; slow: number; high: number; rope: boolean }): void {
    if (this.heldFor < 0) return;
    if (this.busy) {
      this.heldFor = -1;
      return;
    }
    if (other) {
      // Two things it could mean: a tap for the one, a hold for the other.
      this.heldFor += dt;
      if (held && this.heldFor < TRANSPORT.hold) return;
      if (held) first = other;
    }
    this.heldFor = -1;
    if (first === 'in' && near) this.fetch(v, near);
    else if (first === 'out' && at.rope) this.letDown(v, at.high);
    else if (first === 'out') this.letOut(v);
    else {
      const why: Refusal = !this.status.seats ? 'seats'
        : !v.tel.onGround ? !this.aboard.length || v.kind !== 'heli' ? 'land' : at.high > ROPE.max ? 'high' : 'hover'
          : !at.landed ? 'ground'
            : at.slow >= TRANSPORT.maxSpeed || this.settled < TRANSPORT.settle ? 'stop'
              : !at.reach ? 'none' : !at.room ? 'full' : 'heavy';
      this.events.push({ type: 'refused', why, over: this.status.over });
    }
  }

  // ---- In -----------------------------------------------------------------------------------

  private fetch(v: Body, q: Squad): void {
    const cabin = this.cabin(v, sideOf(v, q.x, q.z));
    this.last = 'in';
    this.busy = { q, way: 'in', cabin, of: count(q.alive), coming: -1 };
    if (this.sim.nav.clear(q.x, q.z, ...this.doorstep(v, q))) this.sim.board(q, cabin);
    else {
      // Something stands between: they find their own way round it first.
      this.busy.coming = 0;
      this.sim.order(q.id, ...this.doorstep(v, q), true);
    }
  }

  /** Open ground beside the vehicle, on the squad's side (or behind the ramp). */
  private doorstep(v: Body, q: Squad): [number, number] {
    const d = this.door, w = this.spec!.body.width / 2;
    return local(v, d.ramp ? 0 : sideOf(v, q.x, q.z) * (w + 3), d.ramp ? d.z + 2.5 : d.z);
  }

  private carryOn(dt: number, v: Body, still: boolean): void {
    const B = this.busy!, q = B.q;
    if (!q.alive) {
      this.busy = null;
      return;
    }
    if (!still && B.ropes) {
      // Moving off with people on the ropes: they are let go, and whoever is still inside stays.
      const rest = this.sim.cutLoose(q);
      this.release(B.ropes);
      this.busy = null;
      if (rest) this.aboard.unshift(rest);
      this.events.push(rest ? { type: 'cut', left: count(rest.alive) } : { type: 'landed', men: count(q.alive) });
      return;
    }
    if (!still) {
      // Off it goes: whoever has not got a seat by now is left standing there.
      if (B.coming >= 0) this.sim.halt(q.id);
      this.sim.breakOff(q);
      this.events.push({ type: 'broken', way: B.way });
      this.busy = null;
      return;
    }
    if (B.coming >= 0) {
      B.coming += dt;
      const close = this.sim.nav.clear(q.x, q.z, ...this.doorstep(v, q)) && Math.hypot(q.x - v.pos.x, q.z - v.pos.z) < TRANSPORT.reach;
      if (close) {
        B.coming = -1;
        this.sim.board(q, B.cabin);
      } else if (q.blocked || B.coming > TRANSPORT.patience) {
        this.sim.halt(q.id);
        this.busy = null;
        this.events.push({ type: 'refused', why: 'way', over: 0 });
      }
      return;
    }
    if (B.way === 'out') {
      if (q.ride) return;
      if (B.ropes) this.release(B.ropes);
      this.busy = null;
      this.events.push({ type: 'landed', men: count(q.alive) });
    } else if (!(q.alive & ~q.inside)) {
      this.busy = null;
      this.sim.takeAway(q);
      this.aboard.push(q);
      this.events.push({ type: 'boarded', men: count(q.alive) });
    }
  }

  // ---- Out ----------------------------------------------------------------------------------

  private letOut(v: Body): void {
    const at = this.clearing(v);
    if (!at) {
      this.events.push({ type: 'refused', why: 'ground', over: 0 });
      return;
    }
    const q = this.aboard.shift()!, cabin = this.cabin(v, at.side);
    this.last = 'out';
    this.sim.putOut(q, at.x, at.z, Math.atan2(at.x - v.pos.x, -(at.z - v.pos.z)), cabin);
    this.busy = { q, way: 'out', cabin, of: count(q.alive), coming: -1 };
  }

  /** Down ropes from the hover: one on each side, or both out of the back; only one where there is no room to stand under the other. */
  private letDown(v: Body, high: number): void {
    const h = v.att.heading, top = v.pos.y + ROPE.top;
    const made = [1, -1].map((s): Rope => {
      const [x, z] = this.hook(v, s), face = this.door.ramp ? h : h - (s * Math.PI) / 2;
      return { x, y: top, z, fx: x, fy: this.sim.stand(x, z), fz: z, side: s, out: 0, open: this.footing(x, z), face, free: false, v: 0 };
    }).filter((r) => r.open);
    for (const ropes of made.length > 1 ? [made, [made[0]], [made[1]]] : [made]) {
      const at = ropes.length ? this.under(v, ropes, high) : null;
      if (!at) continue;
      const q = this.aboard.shift()!, cabin = this.cabin(v, 1);
      this.ropes.push(...ropes);
      this.sim.ropeDown(q, at.x, at.z, h, cabin, ropes);
      this.busy = { q, way: 'out', cabin, of: count(q.alive), coming: -1, ropes };
      return;
    }
    this.events.push({ type: 'refused', why: 'ground', over: 0 });
  }

  /** Where the rope on one side hangs from. */
  private hook(v: Body, side: number): [number, number] {
    const d = this.door;
    return d.ramp ? local(v, side * ROPE.ramp, d.z + ROPE.out) : local(v, side * (this.spec!.body.width / 2 + ROPE.out), d.z);
  }

  /** Soldiers can stand here. */
  private footing(x: number, z: number): boolean {
    const y = this.sim.stand(x, z), nav = this.sim.nav;
    return y > NAV.waterLine && nav.open(Math.floor(x / NAV.cell), Math.floor(z / NAV.cell)) === 1 && !nav.solid(x, z, y, 0.5);
  }

  /** Where a squad coming down these ropes forms up: straight below, or as near to it as there is room. */
  private under(v: Body, ropes: Rope[], high: number): { x: number; z: number } | null {
    for (const r of ROPE.form) {
      if (high < ROPE.low && r < this.spec!.body.width / 2 + SQUAD.holdRadius) continue;
      for (let k = 0; k < (r ? 8 : 1); k++) {
        const a = (k * Math.PI) / 4, [x, z] = local(v, Math.cos(a) * r, this.door.z + Math.sin(a) * r);
        if (this.taken(x, z) || !this.footing(x, z)) continue;
        if (ropes.every((o) => Math.abs(this.sim.stand(x, z) - o.fy) <= 1 + r * 0.45 && this.sim.nav.clear(o.fx, o.fz, x, z))) return { x, z };
      }
    }
    return null;
  }

  private release(ropes: Rope[]): void {
    for (const r of ropes) r.free = true;
  }

  /** The ropes hang from the doors, their feet trailing a little behind; let go, they fall. */
  private moveRopes(dt: number, v: Body): void {
    for (let i = this.ropes.length - 1; i >= 0; i--) {
      const r = this.ropes[i];
      if (r.free) {
        r.v += 9.81 * dt;
        r.y -= r.v * dt;
        if (r.y <= r.fy + 0.2) this.ropes.splice(i, 1);
        continue;
      }
      const [x, z] = this.hook(v, r.side);
      const lag = Math.min(1, dt * 2.5);
      Object.assign(r, { x, z, y: v.pos.y + ROPE.top, fx: r.fx + (x - r.fx) * lag, fz: r.fz + (z - r.fz) * lag });
      r.fy = this.sim.stand(r.fx, r.fz);
      r.out = Math.min(1, r.out + (ROPE.fall * dt) / Math.max(1, r.y - r.fy));
      r.open = this.footing(r.fx, r.fz);
    }
  }

  /** Another squad stands there. */
  private taken(x: number, z: number): boolean {
    return this.sim.squads.some((q) => Math.hypot(q.x - x, q.z - z) < SQUAD.holdRadius * 2);
  }

  /** Open ground to form up on, with a clear walk from the door and no other squad on it. */
  private clearing(v: Body): { x: number; z: number; side: number } | null {
    const d = this.door, w = this.spec!.body.width / 2, nav = this.sim.nav;
    // Away from the door: straight out, then to either side of that.
    for (const r of TRANSPORT.form) {
      for (const a of [0, 0.5, -0.5, 1, -1]) {
        for (const side of d.ramp ? [1] : [1, -1]) {
          const out = Math.cos(a) * r, along = Math.sin(a) * r;
          const from = d.ramp ? local(v, 0, d.z + 1) : local(v, side * (w + 1), d.z);
          const [x, z] = d.ramp ? local(v, along, d.z + out) : local(v, side * (w + out), d.z + along);
          if (Math.abs(this.sim.stand(x, z) - this.sim.stand(v.pos.x, v.pos.z)) > r * 0.45) continue;
          if (this.taken(x, z)) continue;
          if (nav.clear(from[0], from[1], x, z)) return { x, z, side };
        }
      }
    }
    return null;
  }

  // ---- The vehicle --------------------------------------------------------------------------

  private get door(): TroopDoor {
    return this.spec!.door ?? { z: 0 };
  }

  /** The way in and out as it stands now. `side`: which side they get out on, 1 right or −1 left. */
  private cabin(v: Body, side: number): Cabin {
    const d = this.door, w = this.spec!.body.width / 2;
    const point = (x: number, z: number, door: boolean) => {
      const p = local(v, x, z);
      return { x: p[0], z: p[1], door };
    };
    return {
      toward: (px, pz) => {
        const [x, z] = toLocal(v, px, pz), s = x < 0 ? -1 : 1, off = Math.abs(x);
        if (d.ramp) {
          if (z > d.z - 0.3) return point(0, d.z, true);
          return off < w + 1 ? point(s * (w + 1.6), z, false) : point(s * (w + 1.6), d.z + 0.8, false);
        }
        return off < w + 0.4 ? point(s * (w + 1.2), z, false) : point(s * (w + 0.6), d.z, true);
      },
      exit: () => (d.ramp ? point(0, d.z + 0.4, true) : point(side * (w + 0.7), d.z, true)),
    };
  }

  private loseAll(v: Body): void {
    const B = this.busy;
    let men = this.aboard.reduce((a, q) => a + count(q.alive), 0);
    if (B) {
      men += count(B.q.alive & B.q.inside);
      if (B.coming >= 0) this.sim.halt(B.q.id);
      if (B.ropes) {
        this.sim.cutLoose(B.q, true);
        this.release(B.ropes);
      } else this.sim.breakOff(B.q, true);
    }
    if (men) this.events.push({ type: 'lost', men });
    this.busy = null;
    this.aboard.length = 0;
    this.heldFor = -1;
    v.cargo = 0;
    Object.assign(this.status, { aboard: [], moving: null, press: null, hold: null, rope: false, why: null, near: null });
  }
}

/** A point beside the vehicle: metres to its right, and behind its centre. */
function local(v: Body, x: number, z: number): [number, number] {
  const c = Math.cos(v.att.heading), s = Math.sin(v.att.heading);
  return [v.pos.x + x * c - z * s, v.pos.z + x * s + z * c];
}

function toLocal(v: Body, wx: number, wz: number): [number, number] {
  const c = Math.cos(v.att.heading), s = Math.sin(v.att.heading), dx = wx - v.pos.x, dz = wz - v.pos.z;
  return [dx * c + dz * s, -dx * s + dz * c];
}

const sideOf = (v: Body, x: number, z: number): number => (toLocal(v, x, z)[0] < 0 ? -1 : 1);
