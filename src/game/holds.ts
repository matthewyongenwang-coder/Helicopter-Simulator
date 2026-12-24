import { HOLD } from '../data/squads';
import type { Combat, CompoundState } from './combat';
import { present, type Squad, type SquadSim } from './squads';
import type { TransportEvent } from './transport';

/** Inside a compound's walls. */
export function inYard(c: CompoundState, x: number, z: number): boolean {
  const s = c.site, dx = x - s.x, dz = z - s.z, k = Math.cos(s.yaw), n = Math.sin(s.yaw);
  return Math.abs(dx * k - dz * n) < s.half && Math.abs(dx * n + dz * k) < s.half;
}

/**
 * Taking and keeping compounds, in singleplayer. Once one has fallen, a friendly squad that has
 * its yard to itself for a while takes it, and the enemy does not come back for as long as
 * there is a squad there. Combat reads `taking` and `held`; nothing else is stored.
 */
export class Holds {
  private events: TransportEvent[] = [];
  private timer = 0;

  constructor(private sim: SquadSim, private combat: Combat) {}

  takeEvents(): TransportEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  /** This squad is in the yard of a compound that is theirs, or about to be. */
  has(q: Squad): boolean {
    for (const c of this.combat.compounds.values()) if (c.taking > 0 && inYard(c, q.x, q.z)) return true;
    return false;
  }

  /** Compounds held now. */
  get count(): number {
    let n = 0;
    for (const c of this.combat.compounds.values()) if (c.held) n++;
    return n;
  }

  /** The compound a squad is taking nearest to a point, within `reach`. */
  near(x: number, z: number, reach: number): CompoundState | null {
    let best: CompoundState | null = null, d = reach;
    for (const c of this.combat.compounds.values()) {
      const e = c.taking > 0 && !c.held ? Math.hypot(c.site.x - x, c.site.z - z) : Infinity;
      if (e < d) {
        d = e;
        best = c;
      }
    }
    return best;
  }

  /** Where the player is, when they are there on foot. */
  man: { x: number; z: number } | null = null;

  update(dt: number): void {
    if ((this.timer += dt) < 0.25) return;
    const step = this.timer;
    this.timer = 0;
    for (const c of this.combat.compounds.values()) {
      if (!c.destroyed) continue;
      const s = c.site;
      // The player on foot counts like a squad.
      let ours = !!this.man && inYard(c, this.man.x, this.man.z), theirs = false, squad = 0;
      for (const q of this.sim.squads) {
        if (!present(q)) continue;
        if (q.team === this.combat.side) {
          if (inYard(c, q.x, q.z)) ours = !!(squad = q.id);
        }
        else theirs ||= Math.hypot(q.x - s.x, q.z - s.z) < s.half * 1.5 + 20;
      }
      if (c.held) {
        if (ours) continue;
        // Nobody left there: the enemy may come back, in the usual time.
        c.held = false;
        c.taking = 0;
        this.combat.rebuildLater(c);
        this.events.push({ type: 'abandoned', name: s.name });
      } else if (!ours) c.taking = 0;
      else if (!theirs && (c.taking = Math.min(1, c.taking + step / HOLD.take)) >= 1) {
        c.held = true;
        this.events.push({ type: 'captured', name: s.name, squad });
      }
    }
  }
}
