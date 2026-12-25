import { AID } from '../data/arms';
import type { SoldierData } from '../data/soldiers';
import { isFoot, VEHICLES, type VehicleSpec } from '../data/vehicles';
import type { Body } from '../sim/body';
import { present, type Squad } from './squads';

/** Another player, as far as help goes. */
export interface Helper {
  name: string;
  vehicle: string;
  team: 0 | 1;
  destroyed: boolean;
  x: number;
  y: number;
  z: number;
  /** Half the vehicle's width and length. */
  hx?: number;
  hz?: number;
  health?: number;
  heading?: number;
  vx?: number;
  vy?: number;
  vz?: number;
}

export interface AidScene {
  me: Body;
  spec: VehicleSpec;
  team: 0 | 1;
  riding: boolean;
  /** The others in a match, or null: outside one nobody is on anybody's side. */
  mates: Iterable<Helper> | null;
  /** Singleplayer: this side's squads, and empty vehicles standing about. */
  squads: readonly Squad[];
  revive: ((q: Squad) => boolean) | null;
  parked: readonly { data: VehicleSpec; sim: { body: Body } }[];
}

const skill = (id: string): SoldierData['skill'] => {
  const d = VEHICLES[id];
  return d && isFoot(d) ? d.skill : undefined;
};

/**
 * Medics and engineers. Whoever is hurt works out their own treatment from who stands near them,
 * so nothing has to be sent: every game already knows where everyone is and what they are.
 */
export class Aid {
  /** What is going on, for the player: null when nothing is. */
  text: string | null = null;
  private calm = 99;
  private last = 1;
  private work = 0;

  update(dt: number, s: AidScene): void {
    this.text = null;
    const me = s.me, p = me.pos;
    this.calm = me.health < this.last - 1e-6 ? 0 : this.calm + dt;
    this.last = me.health;
    if (me.destroyed || s.riding || dt <= 0) return;
    const foot = isFoot(s.spec), mine = foot ? (s.spec as SoldierData).skill : undefined;
    const near = (x: number, y: number, z: number, hull: number) => Math.hypot(x - p.x, z - p.z) - hull < AID.reach && Math.abs(y - p.y) < 6;

    // Hurt, with help at hand.
    if (me.health < 1 && this.calm > AID.calm && s.mates && (foot || me.vel.len() < AID.slow)) {
      const want = foot ? 'heal' : 'repair', hull = foot ? 0 : Math.max(s.spec.body.width, s.spec.body.length) / 2;
      for (const q of s.mates) {
        if (q.destroyed || q.team !== s.team || skill(q.vehicle) !== want || !near(q.x, q.y, q.z, hull)) continue;
        me.repair(Math.min(1 - me.health, (foot ? AID.heal : AID.repair) * dt));
        this.last = me.health;
        this.text = foot ? `${q.name} is patching you up` : `${q.name} is repairing the ${s.spec.name}`;
        return;
      }
    }

    if (mine === 'repair') {
      for (const v of s.parked) {
        const b = v.sim.body;
        if (b.destroyed || b.health >= 1 || !near(b.pos.x, b.pos.y, b.pos.z, v.data.body.length / 2)) continue;
        b.repair(Math.min(1 - b.health, AID.repair * dt));
        this.text = `Repairing the ${v.data.name}: ${Math.round(b.health * 100)}%`;
        return;
      }
      for (const q of s.mates ?? []) {
        const d = VEHICLES[q.vehicle];
        if ((q.health ?? 1) >= 0.995 || q.destroyed || q.team !== s.team || !d || isFoot(d) || !near(q.x, q.y, q.z, d.body.length / 2)) continue;
        this.text = `Repairing ${q.name}'s ${d.name}`;
        return;
      }
    }
    if (mine === 'heal' && s.revive) {
      for (const q of s.squads) {
        if (q.team !== s.team || q.stranded || q.ride || !present(q) || q.alive === (1 << q.soldiers.length) - 1 || !near(q.x, q.y, q.z, 3)) continue;
        this.work += dt;
        if (this.work >= AID.revive) {
          this.work = 0;
          s.revive(q);
        }
        this.text = `Getting a soldier back up: ${Math.floor((this.work / AID.revive) * 100)}%`;
        return;
      }
    }
    this.work = Math.max(0, this.work - dt);
  }
}
