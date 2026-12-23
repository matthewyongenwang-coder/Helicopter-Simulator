import { SPOT } from '../data/squads';
import type { Combat } from './combat';
import { present, type Squad, type SquadSim } from './squads';

/** Enemy squads the player can see from where they are: close enough, with nothing in between. */
export class Spotting {
  /** The nearest first. */
  readonly seen: { q: Squad; dist: number }[] = [];
  private last = new Map<number, number>();
  private now = 0;
  private wait = 0;

  constructor(private sim: SquadSim, private combat: Pick<Combat, 'sight' | 'side'>) {}

  update(dt: number, x: number, y: number, z: number, alive: boolean): void {
    this.now += dt;
    this.wait -= dt;
    if (this.wait <= 0) {
      this.wait = SPOT.look;
      for (const q of this.sim.squads) {
        if (!alive || q.team === this.combat.side || !present(q) || Math.hypot(q.x - x, q.y - y, q.z - z) > SPOT.range) continue;
        if (this.combat.sight(x, y, z, q.x, q.y + 1.2, q.z)) this.last.set(q.id, this.now);
      }
    }
    this.seen.length = 0;
    for (const [id, at] of this.last) {
      const q = this.sim.get(id);
      if (!alive || !q || !present(q) || this.now - at > SPOT.keep) this.last.delete(id);
      else this.seen.push({ q, dist: Math.hypot(q.x - x, q.y - y, q.z - z) });
    }
    this.seen.sort((a, b) => a.dist - b.dist);
  }
}
