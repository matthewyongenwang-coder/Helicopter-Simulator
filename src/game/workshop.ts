import { AID } from '../data/arms';
import { isFoot, isGround, VEHICLES, type GroundData, type VehicleSpec } from '../data/vehicles';
import { SUPPLY } from '../data/weapons';
import type { Body } from '../sim/body';
import type { Helper } from './aid';
import type { Combat } from './combat';

export interface WorkshopScene {
  me: Body;
  spec: VehicleSpec;
  team: 0 | 1;
  combat: Combat;
  /** The others on this side, or null where nobody is on anybody's side. */
  mates: Iterable<Helper> | null;
  /** Vehicles this player left standing about, with what is left in their racks. */
  parked: readonly { data: VehicleSpec; sim: { body: Body }; arms: unknown }[];
  /** A supply point is already at work on this vehicle. */
  served: boolean;
}

const shopOf = (v: VehicleSpec | undefined): GroundData['workshop'] => (v && isGround(v) ? v.workshop : undefined);
const reachOf = (v: VehicleSpec): number => Math.max(v.body.width, v.body.length) / 2;

/**
 * Repair trucks. Like medics and engineers (aid.ts), nothing is sent: whoever stops beside a
 * friendly truck works out their own repairs, fuel and ammunition from where it stands. A truck
 * that its own player got out of serves them the same way, and mends what they left beside it.
 * Trucks do not serve each other, or two of them could never be worn down.
 */
export class Workshop {
  /** What is going on, for the player: null when nothing is. */
  text: string | null = null;
  /** What is being welded just now: its middle, half its width and length, and its heading. */
  readonly weld = { on: false, x: 0, y: 0, z: 0, hx: 0, hz: 0, heading: 0 };
  private calm = 99;
  private last = 1;
  private still = 0;

  update(dt: number, s: WorkshopScene): void {
    this.text = null;
    this.weld.on = false;
    const me = s.me, p = me.pos, mine = shopOf(s.spec);
    if (me.health < this.last - 1e-6) this.calm = 0;
    else this.calm += dt;
    this.last = me.health;
    const settled = !me.destroyed && !isFoot(s.spec) && me.tel.onGround && me.vel.len() < SUPPLY.maxSpeed;
    this.still = settled ? this.still + dt : 0;
    if (dt <= 0 || this.still < SUPPLY.settle) return;
    const near = (x: number, y: number, z: number, hull: number, reach: number) => Math.hypot(x - p.x, z - p.z) - hull < reach && Math.abs(y - p.y) < 8;

    if (mine) {
      for (const v of s.parked) {
        const b = v.sim.body;
        if (b.destroyed || isFoot(v.data) || shopOf(v.data) || !near(b.pos.x, b.pos.y, b.pos.z, reachOf(v.data), mine.reach)) continue;
        const full = s.combat.rearmStowed(v.arms, dt * mine.pace);
        if (!this.fill(b, dt * mine.pace) && full) continue;
        this.text = `Servicing the ${v.data.name}: ${Math.round(b.health * 100)}%`;
        this.at(b, v.data);
        return;
      }
      for (const q of s.mates ?? []) {
        const d = VEHICLES[q.vehicle];
        if ((q.health ?? 1) >= 0.995 || q.destroyed || q.team !== s.team || !d || isFoot(d) || shopOf(d) || !stopped(q) || !near(q.x, q.y, q.z, reachOf(d), mine.reach)) continue;
        this.text = `Repairing ${q.name}'s ${d.name}`;
        Object.assign(this.weld, { on: true, x: q.x, y: q.y, z: q.z, hx: d.body.width / 2, hz: d.body.length / 2, heading: q.heading ?? 0 });
        return;
      }
      return;
    }

    // Nobody is worked on under fire, nor twice over at a supply point.
    if (s.served || this.calm < AID.calm) return;
    const hull = reachOf(s.spec);
    let shop: GroundData['workshop'], whose = '';
    for (const v of s.parked) {
      const w = shopOf(v.data), b = v.sim.body;
      if (w && !b.destroyed && near(b.pos.x, b.pos.y, b.pos.z, hull, w.reach)) {
        shop = w;
        whose = 'Your repair truck';
      }
    }
    if (!shop) for (const q of s.mates ?? []) {
      const w = shopOf(VEHICLES[q.vehicle]);
      if (w && !q.destroyed && q.team === s.team && stopped(q) && near(q.x, q.y, q.z, hull, w.reach)) {
        shop = w;
        whose = `${q.name}'s repair truck`;
        break;
      }
    }
    if (!shop) return;
    const fast = dt * shop.pace * s.combat.perk.resupply, doing: string[] = [];
    if (me.health < 1) {
      doing.push(`repairs ${Math.floor(me.health * 100)}%`);
      this.at(me, s.spec);
    }
    if (me.fuel < me.fuelLimit() - 0.01) doing.push('fuel');
    this.fill(me, fast);
    this.last = me.health;
    if (!s.combat.fullyArmed) {
      s.combat.rearm(fast, SUPPLY.gunTime, SUPPLY.flareTime, SUPPLY.missileEvery);
      doing.push('ammunition');
    }
    if (doing.length) this.text = `${whose}: ${doing.join(', ')}`;
  }

  /** Mend and refuel for `dt` seconds of a supply point's work. False when there was nothing to do. */
  private fill(b: Body, dt: number): boolean {
    const hurt = b.health < 1, dry = b.fuel < b.fuelLimit() - 0.01;
    if (hurt) b.repair(Math.min(1 - b.health, SUPPLY.repairRate * dt));
    if (dry) b.refuel((b.fuelCapacity / SUPPLY.refuelTime) * dt);
    return hurt || dry;
  }

  private at(b: Body, d: VehicleSpec): void {
    if (b.health < 1) Object.assign(this.weld, { on: true, x: b.pos.x, y: b.pos.y, z: b.pos.z, hx: d.body.width / 2, hz: d.body.length / 2, heading: b.att.heading });
  }
}

const stopped = (q: Helper): boolean => Math.hypot(q.vx ?? 0, q.vy ?? 0, q.vz ?? 0) < AID.slow;
