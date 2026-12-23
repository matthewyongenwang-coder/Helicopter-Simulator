import type { PerkEffects } from '../data/perks';
import { NAV, SQUAD, TRANSPORT, type TroopDoor } from '../data/squads';
import type { VehicleSpec } from '../data/vehicles';
import type { Body } from '../sim/body';
import { count } from './squadFight';
import type { Cabin, Squad, SquadSim } from './squads';

type Way = 'in' | 'out';

/** Why the crew cannot do it. */
export type Refusal = 'seats' | 'full' | 'land' | 'stop' | 'heavy' | 'none' | 'ground' | 'way';

export type TransportEvent =
  | { type: 'boarded' | 'landed'; men: number }
  | { type: 'healed'; men: number }
  | { type: 'broken'; way: Way }
  | { type: 'lost'; men: number }
  /** A squad on the ground sets off for a compound (Assault), or finds no way there on foot. */
  | { type: 'attacking' | 'cutOff'; name: string }
  | { type: 'refused'; why: Refusal; over: number };

/** What the crew chief would say, for the HUD. */
export interface TransportStatus {
  /** Squads it has room for (0: it carries none), and the soldiers left in each one aboard. */
  seats: number;
  aboard: number[];
  /** Soldiers on the move between the ground and the cabin: how many are through, of how many. */
  moving: { way: Way; done: number; of: number } | null;
  /** What the key does now, and what holding it does. */
  press: Way | null;
  hold: Way | null;
  /** A squad is within reach, or people aboard want out, but something is in the way. */
  why: Refusal | null;
  /** Kilograms over the limit with that squad aboard. */
  over: number;
  /** The nearest friendly squad that could be picked up. */
  near: { x: number; y: number; z: number; dist: number; men: number } | null;
}

/**
 * Squads riding in the player's vehicle: who can get in, who can get out and where, and what
 * they weigh. Land by a friendly squad and press the key: they run to the doors and climb in.
 * Nobody gets on or off anywhere but at ground level, and whoever is aboard shares the
 * vehicle's fate.
 */
export class Transport {
  readonly aboard: Squad[] = [];
  readonly status: TransportStatus = { seats: 0, aboard: [], moving: null, press: null, hold: null, why: null, over: 0, near: null };
  private events: TransportEvent[] = [];
  private spec: VehicleSpec | null = null;
  /** The squad getting in or out, or still on its way over to the vehicle. */
  private busy: { q: Squad; way: Way; cabin: Cabin; of: number; coming: number } | null = null;
  private settled = 0;
  /** What was last done on this landing: the key goes on doing it. */
  private last: Way | null = null;
  private heldFor = -1;
  private heal = 0;

  constructor(private sim: SquadSim, private team: 0 | 1 = 0) {}

  /** A fresh vehicle: nobody aboard. `on` is false where there are no squads to carry (matches, so far). */
  serve(spec: VehicleSpec, on = true): void {
    if (this.busy) this.sim.breakOff(this.busy.q);
    this.busy = null;
    this.spec = spec;
    this.aboard.length = 0;
    this.events.length = 0;
    this.settled = this.heal = 0;
    this.last = null;
    this.heldFor = -1;
    Object.assign(this.status, { seats: on ? spec.squads ?? 0 : 0, aboard: [], moving: null, press: null, hold: null, why: null, over: 0, near: null });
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

  update(dt: number, v: Body, held: boolean, perk?: PerkEffects): void {
    const S = this.status, seats = S.seats;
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

    if (this.busy) this.carryOn(dt, v, landed && slow < TRANSPORT.rolling);

    // What could be done here, and what stands in the way of it.
    const ready = this.settled >= TRANSPORT.settle && !this.busy;
    const room = this.aboard.length < seats, reach = !!near && near.d <= TRANSPORT.reach;
    const over = near ? this.overweight(v, near.q) : 0;
    const canIn = ready && room && reach && over <= 0;
    const canOut = ready && this.aboard.length > 0;
    let why: Refusal | null = null;
    if (this.busy) why = null;
    else if (v.tel.onGround && !landed) why = this.aboard.length || reach ? 'ground' : null;
    else if (reach && landed && !ready && slow >= TRANSPORT.maxSpeed) why = 'stop';
    else if (reach && landed && !canOut) why = !room ? 'full' : over > 0 ? 'heavy' : null;
    // Arriving with people aboard, they are what this landing is for; after that the key goes on as it began.
    const first: Way | null = canIn && canOut ? this.last ?? 'out' : canIn ? 'in' : canOut ? 'out' : null;
    const other: Way | null = canIn && canOut ? (first === 'in' ? 'out' : 'in') : null;
    this.key(dt, v, held, first, other, near?.q ?? null, { reach, room, over, landed, slow });

    const B = this.busy as Transport['busy'];
    S.press = B ? null : first;
    S.hold = B ? null : other;
    S.why = why;
    S.over = Math.max(0, Math.ceil(over / 10) * 10);
    S.near = near && { x: near.q.x, y: near.q.y, z: near.q.z, dist: near.d, men: count(near.q.alive) };
    S.moving = B ? { way: B.way, of: B.of, done: B.way === 'in' ? count(B.q.alive & B.q.inside) : B.of - count(B.q.alive & B.q.inside) } : null;

    // A medic aboard, in flight: one soldier back on their feet at a time.
    const hurt = this.aboard.find((q) => count(q.alive) < SQUAD.size);
    if (perk?.medic && hurt && !v.tel.onGround) {
      this.heal += dt;
      if (this.heal >= perk.medic && this.margin(v) >= SQUAD.soldierMass) {
        this.heal = 0;
        hurt.alive |= ~hurt.alive & (hurt.alive + 1);
        hurt.inside = hurt.alive;
        this.events.push({ type: 'healed', men: count(hurt.alive) });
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

  private key(dt: number, v: Body, held: boolean, first: Way | null, other: Way | null, near: Squad | null, at: { reach: boolean; room: boolean; over: number; landed: boolean; slow: number }): void {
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
    else if (first === 'out') this.letOut(v);
    else {
      const why: Refusal = !this.status.seats ? 'seats'
        : !v.tel.onGround ? 'land'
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
          if (this.sim.squads.some((q) => Math.hypot(q.x - x, q.z - z) < SQUAD.holdRadius * 2)) continue;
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
      this.sim.breakOff(B.q, true);
    }
    if (men) this.events.push({ type: 'lost', men });
    this.busy = null;
    this.aboard.length = 0;
    this.heldFor = -1;
    v.cargo = 0;
    Object.assign(this.status, { aboard: [], moving: null, press: null, hold: null, why: null, near: null });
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
