import { NAV, RESCUE, SQUAD, TRANSPORT } from '../data/squads';
import { compoundsNear } from '../world/compounds';
import { treeWithin } from '../world/forest';
import type { SupplySite } from '../world/supply';
import type { World } from '../world/world';
import { count } from './squadFight';
import type { Squad, SquadSim } from './squads';
import type { TransportEvent } from './transport';

/** What the call is, for the HUD, the minimap and the smoke. */
export interface RescueCall {
  x: number;
  y: number;
  z: number;
  men: number;
  /** Picked up: on the way to a supply point. */
  aboard: boolean;
}

/** What the player is up to, as far as this is concerned. */
export interface Rescuer {
  x: number;
  z: number;
  /** A helicopter with seats for soldiers. */
  can: boolean;
  /** Squads aboard, and whether the crew of a supply point is at work on the vehicle. */
  aboard: readonly Squad[];
  served: boolean;
}

/**
 * Every so often, in singleplayer, a squad is stranded a few kilometres off with some of its
 * soldiers lost. It lights orange smoke and waits. Pick it up and take it to any supply point,
 * and it is over: from then on it is a friendly squad like any other. Also the crews at supply
 * points, who bring any friendly squad there back to strength.
 */
export class Rescues {
  readonly status: { call: RescueCall | null } = { call: null };
  /** Squads brought in so far. */
  done = 0;
  private squad: Squad | null = null;
  private timer: number = RESCUE.first;
  private check = 0;
  private mend = 0;
  /** A place being looked at, while the ground there is on its way, and for how long. */
  private spot: { x: number; z: number; wait: number } | null = null;
  private fetched = false;
  private events: TransportEvent[] = [];

  constructor(private sim: SquadSim, private world: World, private supplies: (x: number, z: number, range: number) => SupplySite[], private rand: () => number = Math.random) {}

  /** Forget the call (the squads themselves are cleared by the caller). */
  reset(): void {
    this.squad = this.spot = this.status.call = null;
    this.fetched = false;
    this.timer = RESCUE.first;
  }

  takeEvents(): TransportEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  /** `sites`: the supply points round the player. */
  update(dt: number, p: Rescuer, sites: readonly SupplySite[]): void {
    this.heal(dt, sites);
    const q = this.squad;
    if (!q) {
      this.status.call = null;
      if (!p.can || (this.timer -= dt) > 0 || (this.check -= dt) > 0) return;
      this.check = 0.4;
      this.look(p);
      return;
    }
    // Another player has picked it up since: it is in their hands.
    if (q.remote) {
      this.over(null, RESCUE.next);
      return;
    }
    const aboard = p.aboard.includes(q), here = aboard || this.sim.get(q.id) === q;
    const dist = Math.hypot(q.x - p.x, q.z - p.z);
    if (!q.alive || !here) {
      this.over({ type: 'strandedLost', men: 0, dist: 0, squad: q.id }, RESCUE.next);
      return;
    }
    if (aboard && !this.fetched) {
      this.fetched = true;
      q.stranded = false;
      this.events.push({ type: 'rescued', men: count(q.alive), dist: 0, squad: q.id });
    }
    // Home: aboard while the crew sees to the vehicle, or on its feet beside it.
    if (this.fetched && (aboard ? p.served : !q.ride && at(sites, q.x, q.z))) {
      this.done++;
      this.over({ type: 'delivered', men: count(q.alive), dist: 0, squad: q.id }, RESCUE.next);
      return;
    }
    if (!this.fetched && dist > RESCUE.giveUp) {
      this.sim.remove(q.id);
      this.over(null, 5);
      return;
    }
    this.status.call = p.can ? { x: q.x, y: q.y, z: q.z, men: count(q.alive), aboard } : null;
  }

  private over(e: TransportEvent | null, wait: number): void {
    if (e) this.events.push(e);
    this.squad = this.status.call = null;
    this.fetched = false;
    this.timer = wait;
  }

  /** Somewhere open to the sky, as far as the map alone can tell. Clearings are rare in a forest: a few places at a time. */
  private search(p: Rescuer): { x: number; z: number; wait: number } | null {
    for (let i = 0, looks = 0; i < RESCUE.tries && looks < RESCUE.looks; i++) {
      const a = this.rand() * Math.PI * 2, r = RESCUE.near + this.rand() * (RESCUE.far - RESCUE.near);
      const x = p.x + Math.sin(a) * r, z = p.z + Math.cos(a) * r;
      if (this.world.height(x, z) < 3 || this.world.density(x, z) > 0.002 || !this.flat(x, z)) continue;
      const road = this.world.roadAt(x, z);
      if (road && road.d < RESCUE.sky) continue;
      if (compoundsNear(this.world, x, z, RESCUE.compoundClear + 80).length || this.supplies(x, z, RESCUE.supplyClear).length) continue;
      looks++;
      if (!treeWithin(this.world, x, z, RESCUE.sky)) return { x, z, wait: 0 };
    }
    return null;
  }

  /** Roughly level, from a few heights round about. `clearing` looks properly. */
  private flat(x: number, z: number): boolean {
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4, y = this.world.height(x + Math.sin(a) * RESCUE.clearing, z + Math.cos(a) * RESCUE.clearing);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
    return lo > NAV.waterLine && hi - lo <= RESCUE.relief;
  }

  /** Try one place; the next if it will not do. */
  private look(p: Rescuer): void {
    if (!this.spot) {
      this.spot = this.search(p);
      if (!this.spot) return;
    }
    const s = this.spot, ok = this.clearing(s.x, s.z);
    if (ok === null && (s.wait += this.check) < 12) return;
    this.spot = null;
    if (!ok) return;
    const q = this.sim.add(0, s.x, s.z, this.rand() * Math.PI * 2);
    q.stranded = true;
    q.alive = (1 << (RESCUE.least + Math.floor(this.rand() * (RESCUE.most - RESCUE.least + 1)))) - 1;
    this.squad = q;
    this.events.push({ type: 'stranded', men: count(q.alive), dist: Math.hypot(s.x - p.x, s.z - p.z), squad: q.id });
  }

  /** Room to land all round here: open, dry and level. Null while the ground is not known. */
  private clearing(x: number, z: number): boolean | null {
    const nav = this.sim.nav, n = Math.ceil(RESCUE.clearing / NAV.cell), ix = Math.floor(x / NAV.cell), iz = Math.floor(z / NAV.cell);
    let lo = Infinity, hi = -Infinity, known = true;
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      if (Math.hypot(i, j) > n) continue;
      const o = nav.open(ix + i, iz + j);
      if (!o) return false;
      if (o < 0) {
        known = false;
        continue;
      }
      const y = nav.height(ix + i, iz + j);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
    return known ? hi - lo <= RESCUE.relief : null;
  }

  /** Friendly squads at a supply point get their lost soldiers back one by one. */
  private heal(dt: number, sites: readonly SupplySite[]): void {
    if ((this.mend += dt) < TRANSPORT.mend) return;
    this.mend = 0;
    for (const q of this.sim.squads) {
      if (q.team || q.remote || !q.alive || q.ride || q.target || count(q.alive) === SQUAD.size) continue;
      if (at(sites, q.x, q.z)) this.sim.revive(q);
    }
  }
}

const at = (sites: readonly SupplySite[], x: number, z: number): boolean => sites.some((s) => Math.hypot(s.x - x, s.z - z) < s.r + RESCUE.reach);
