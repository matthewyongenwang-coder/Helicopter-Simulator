import type { PerkEffects } from '../data/perks';
import type { VehicleKind } from '../data/vehicles';
import { SUPPLY } from '../data/weapons';
import type { Body } from '../sim/body';
import { suppliesNear, type SupplySite } from '../world/supply';
import type { World } from '../world/world';
import type { Combat } from './combat';

/** What the crew at the nearest supply point is doing, for the HUD. */
export interface SupplyStatus {
  /** Nearest supply point and the ground distance to its centre. */
  site: SupplySite | null;
  dist: number;
  /** Inside the landing zone. */
  inZone: boolean;
  /** Landed and settled: the crew is at work (or done). */
  serving: boolean;
  repairing: boolean;
  refuelling: boolean;
  rearming: boolean;
  /** Overall progress of this visit, 0–1. */
  progress: number;
}

export type SupplyEvent = { type: 'started'; site: SupplySite } | { type: 'complete'; site: SupplySite };

/** How far to look for supply points for the HUD marker and minimap. */
const SEARCH = 30000;

/**
 * Supply points near the vehicle, and the ground crew: get inside a zone that serves
 * this kind of vehicle (a helicopter field or pad, a runway's arming pad, a motor pool
 * or fuel point), come to a stop, and the vehicle is patched, the tanks filled and
 * the weapons reloaded, a little each second, for as long as it stays put.
 */
export class Resupply {
  /** Every supply point near the vehicle, whatever it serves (for drawing them). */
  all: SupplySite[] = [];
  /** The ones that serve this vehicle, nearest first (the home pad included). */
  sites: SupplySite[] = [];
  /** The helipad a helicopter flight started from doubles as a supply point. */
  home: SupplySite | null = null;
  /** Who is being served: the kind of vehicle, and in a match its team. */
  kind: VehicleKind = 'heli';
  team: 0 | 1 | null = null;
  readonly status: SupplyStatus = { site: null, dist: Infinity, inZone: false, serving: false, repairing: false, refuelling: false, rearming: false, progress: 0 };
  events: SupplyEvent[] = [];

  private cache = new Map<string, SupplySite | null>();
  private refreshTimer = 0;
  private refreshedAt = { x: Infinity, z: Infinity };
  private settled = 0;
  private wasServing = false;
  private done = false;
  /** What was missing on arrival, as fractions, for the progress bar. */
  private need = [0, 0, 0, 0, 0];

  constructor(private world: World) {}

  setHome(x: number, y: number, z: number, heading: number): void {
    this.home = { id: 'home', name: 'Home heliport', x, y, z, yaw: -heading, heading, serves: 'heli', style: 'heliport', spawn: true, r: SUPPLY.radius };
    this.refreshedAt.x = Infinity;
  }

  /** Serve this kind of vehicle (and, in a match, only this team's points and the neutral ones). */
  serve(kind: VehicleKind, team: 0 | 1 | null): void {
    if (kind === this.kind && team === this.team) return;
    this.kind = kind;
    this.team = team;
    this.sites = this.all.filter((s) => this.serves(s));
  }

  /** Does this point serve the current vehicle? */
  serves(s: SupplySite): boolean {
    // Rifle magazines and field dressings are to be had anywhere.
    return (s.serves === this.kind || this.kind === 'foot') && (s.team === undefined || s.team === this.team);
  }

  /** Every supply point within `range`, of every kind, nearest first. */
  near(x: number, z: number, range: number): SupplySite[] {
    if (this.cache.size > 800) this.cache.clear();
    const out = suppliesNear(this.world, x, z, range, this.cache);
    if (this.home && Math.hypot(this.home.x - x, this.home.z - z) <= range) out.push(this.home);
    return out.sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
  }

  /** Forget the visit in progress (a fresh spawn). */
  reset(): void {
    // A fresh vehicle may be a different kind: list again straight away.
    this.refreshedAt.x = Infinity;
    this.refreshTimer = 0;
    this.settled = 0;
    this.wasServing = false;
    this.done = false;
    this.events.length = 0;
    this.status.serving = this.status.inZone = false;
  }

  takeEvents(): SupplyEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  update(dt: number, heli: Body, combat: Combat): void {
    const x = heli.pos.x, z = heli.pos.z, S = this.status;
    // Re-list the sites now and then; generating cells is not free.
    this.refreshTimer -= dt;
    if (this.refreshTimer <= 0 && Math.hypot(x - this.refreshedAt.x, z - this.refreshedAt.z) > 500) {
      this.refreshTimer = 1;
      this.refreshedAt.x = x;
      this.refreshedAt.z = z;
      this.all = this.near(x, z, SEARCH);
      this.sites = this.all.filter((s) => this.serves(s));
    }
    let best: SupplySite | null = null, bestD = Infinity;
    for (const s of this.sites) {
      const d = Math.hypot(s.x - x, s.z - z);
      if (d < bestD) {
        best = s;
        bestD = d;
      }
    }
    S.site = best;
    S.dist = bestD;
    S.inZone = !!best && bestD < best.r && Math.abs(heli.pos.y - best.y) < 40;

    const t = heli.tel;
    const landed = S.inZone && !heli.destroyed && t.onGround && t.gearLoad > 0.4 && heli.vel.len() < SUPPLY.maxSpeed;
    this.settled = landed && dt > 0 ? this.settled + dt : landed ? this.settled : 0;
    S.serving = this.settled >= SUPPLY.settle;
    S.repairing = S.refuelling = S.rearming = false;
    if (!S.serving || !best) {
      this.wasServing = false;
      this.done = false;
      return;
    }

    if (!this.wasServing) {
      this.wasServing = true;
      this.need = this.missing(heli, combat);
      this.done = this.need.every((v) => v <= 1e-6);
      if (!this.done) this.events.push({ type: 'started', site: best });
    }

    // Perks: some crews turn a vehicle around faster.
    const fast = dt * combat.perk.resupply;
    if (heli.health < 1) {
      heli.repair(SUPPLY.repairRate * fast);
      S.repairing = true;
    }
    if (heli.fuel < heli.fuelLimit() - 0.01) {
      heli.refuel((heli.fuelCapacity / SUPPLY.refuelTime) * fast);
      S.refuelling = true;
    }
    if (!combat.fullyArmed) {
      combat.rearm(fast, SUPPLY.gunTime, SUPPLY.flareTime, SUPPLY.missileEvery);
      S.rearming = true;
    }

    // Progress: the share of what was missing on arrival that has been put back.
    const now = this.missing(heli, combat);
    let total = 0, left = 0;
    for (let i = 0; i < now.length; i++) {
      total += this.need[i];
      left += Math.min(this.need[i], now[i]);
    }
    S.progress = total > 1e-6 ? 1 - left / total : 1;

    if (!this.done && now.every((v) => v <= 1e-6)) {
      this.done = true;
      S.progress = 1;
      this.events.push({ type: 'complete', site: best });
    }
  }

  /** Fractions still to fill: airframe, fuel, gun, missiles, flares. */
  private missing(heli: Body, combat: Combat): number[] {
    const L = combat.loadout;
    if (combat.hands) return [Math.max(0, 1 - heli.health), 1 - combat.hands.left];
    const gunMax = L.gun?.ammo ?? 0, railMax = L.missile?.rails.length ?? 0, cap = heli.fuelCapacity;
    const fuel = heli.fuelLimit() - heli.fuel;
    return [
      Math.max(0, 1 - heli.health),
      fuel > 0.01 ? fuel / cap : 0,
      gunMax ? (gunMax - combat.gunAmmo) / gunMax : 0,
      railMax ? (railMax - combat.missilesLeft) / railMax : 0 + (L.artillery ? (L.artillery.rocket.count - combat.rocketsLeft + L.artillery.heavy.count - combat.heavyLeft) / (L.artillery.rocket.count + L.artillery.heavy.count) : 0),
      L.flares ? (L.flares - combat.flaresLeft) / L.flares : 0,
    ];
  }
}

/**
 * A crew's own repairs away from any supply point (the field-repair perks in data/perks.ts):
 * once the vehicle has gone a while without losing health, it creeps back up to a cap.
 */
export class FieldRepair {
  /** Seconds since the vehicle last lost health. */
  private calm = 0;
  private last = 1;
  /** Repairing this frame. */
  active = false;

  update(dt: number, body: Body, perk: PerkEffects): void {
    if (body.destroyed || perk.fieldRepairTo <= 0) {
      this.calm = 0;
      this.active = false;
      this.last = body.health;
      return;
    }
    if (body.health < this.last - 1e-9) this.calm = 0;
    else this.calm += dt;
    this.active = this.calm >= perk.fieldRepairDelay && body.health < perk.fieldRepairTo;
    if (this.active) body.repair(Math.min(perk.fieldRepairRate * dt, perk.fieldRepairTo - body.health));
    this.last = body.health;
  }
}
