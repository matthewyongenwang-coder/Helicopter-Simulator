import { GARRISON, NAV, SQUAD } from '../data/squads';
import { localToWorld } from '../world/compounds';
import type { Combat, CompoundState } from './combat';
import type { SquadSim } from './squads';

/** One compound's soldiers: the squads that are out, or how many were left in each when they were put away. */
interface Garrison {
  out: number[] | null;
  left: number[];
}

/**
 * Enemy squads at the compounds, in singleplayer. They stand to as the player comes near
 * and are put away when the player has gone, keeping their losses. A compound that is rebuilt gets fresh ones.
 */
export class Garrisons {
  private held = new Map<string, Garrison>();
  private timer = 0;

  /** Other players here too: another game sees to this compound's soldiers (set by SquadShare). */
  manned: ((c: CompoundState) => boolean) | null = null;

  constructor(private sim: SquadSim, private combat: Combat) {}

  /** Forget them all (the squads themselves are cleared by the caller). */
  reset(): void {
    this.held.clear();
  }

  /** The enemy has moved back into a compound. Anyone still holding out there stays. */
  rebuilt(id: string): void {
    const g = this.held.get(id);
    if (g && (g.out ? !g.out.some((n) => this.sim.get(n)?.alive) : g.left.every((n) => !n))) this.held.delete(id);
  }

  update(dt: number, x: number, z: number): void {
    if ((this.timer -= dt) > 0) return;
    this.timer = 0.5;
    for (const c of this.combat.active) {
      const g = this.held.get(c.site.id);
      if (c.dist > GARRISON.near || g?.out) continue;
      // A ruin nobody has seen defended stays empty until it is rebuilt.
      if (!g && c.destroyed) continue;
      if (this.manned?.(c)) continue;
      const squads = g?.left ?? Array.from({ length: c.site.half >= GARRISON.largeHalf ? 2 : 1 }, () => SQUAD.size);
      const out = this.stand(c, squads);
      if (out) this.held.set(c.site.id, { out, left: squads });
    }
    for (const [id, g] of this.held) {
      const c = this.combat.compounds.get(id);
      if (!g.out || !c || Math.hypot(c.site.x - x, c.site.z - z) < GARRISON.far) continue;
      // Another player's game has taken them on: how they are doing is known there.
      if (g.out.some((n) => this.sim.get(n)?.remote)) {
        this.held.delete(id);
        continue;
      }
      g.left = g.out.map((n, i) => {
        // Never sent out: already lost, or nowhere for them to stand.
        if (n < 0) return g.left[i];
        const q = this.sim.get(n);
        if (!q) return 0;
        const left = q.soldiers.filter((_, k) => q.alive & (1 << k)).length;
        this.sim.remove(n);
        return left;
      });
      g.out = null;
    }
  }

  /** Put the squads out: the first walks a beat inside the walls and out at the gate, the second goes round the outside. Null while the ground there is not known. */
  private stand(c: CompoundState, squads: number[]): number[] | null {
    const s = c.site, nav = this.sim.nav, h = s.half;
    const at = (lx: number, lz: number) => {
      const [x, z] = localToWorld(s.x, s.z, s.yaw, lx, lz);
      return { x, z, open: nav.open(Math.floor(x / NAV.cell), Math.floor(z / NAV.cell)) };
    };
    // The gate is in the middle of the +z wall.
    const g = h * 0.3, o = h + 16;
    const beats = [
      [at(0, h - 4), at(-g, g), at(-g, -g), at(g, -g), at(g, g), at(0, h + 14)],
      [at(o, o), at(o, -o), at(-o, -o), at(-o, o)],
    ];
    if (beats.some((b) => b.some((p) => p.open < 0))) return null;
    return squads.map((n, i) => {
      const beat = beats[i % beats.length].filter((p) => p.open);
      if (!n || !beat.length) return -1;
      const q = this.sim.add(1, beat[0].x, beat[0].z, s.yaw + Math.PI);
      q.alive = (1 << n) - 1;
      q.skill = GARRISON.skill;
      if (beat.length > 1) this.sim.patrol(q.id, beat.slice(1).concat(beat[0]), 10);
      return q.id;
    });
  }
}
