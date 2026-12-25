import { ASSAULT, FIRE, NAV } from '../data/squads';
import type { Combat, CompoundState, PartState } from './combat';
import { aimAt } from './squadFight';
import { inYard } from './holds';
import type { Squad, SquadSim } from './squads';
import type { TransportEvent } from './transport';

type Goal = PartState | Squad | CompoundState;

interface Plan {
  /** Doing nothing for this long. */
  idle: number;
  /** The compound the player was last told it is attacking. */
  told: string;
  /** Compounds there is no way to on foot from where they were put down. */
  shut: Set<string>;
  /** What it was last sent to deal with, and what it could not get at (until when). */
  goal: Goal | null;
  tried: Map<Goal, number>;
}

/**
 * Friendly squads near a live compound attack it without being told. This only says where to go
 * next: from one gun to the next, then the buildings, until the compound falls, then after
 * whoever is left of the garrison, then into the yard to take it. The shooting is
 * SquadFight's, and they stop for it by themselves. A squad with something else to do (a beat, a ride to catch) is left alone.
 */
export class Assault {
  private plans = new Map<number, Plan>();
  private events: TransportEvent[] = [];
  private timer = 0;
  private time = 0;

  constructor(private sim: SquadSim, private combat: Combat) {}

  takeEvents(): TransportEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  update(dt: number): void {
    this.time += dt;
    if ((this.timer += dt) < 0.5) return;
    const step = this.timer;
    this.timer = 0;
    for (const id of this.plans.keys()) if (!this.sim.get(id)) this.plans.delete(id);
    for (const q of this.sim.squads) {
      if (q.team !== this.combat.side || !q.alive || q.stranded || q.remote) continue;
      let p = this.plans.get(q.id);
      if (!p) this.plans.set(q.id, (p = { idle: 0, told: '', shut: new Set(), goal: null, tried: new Map() }));
      const c = this.nearest(q, p);
      q.eager = !!c;
      if (!c) continue;
      if (q.target || (q.state === 'move' && q.jog && p.goal)) this.under(q, c, p);
      p.idle = this.sim.idle(q) ? p.idle + step : 0;
      if (p.idle >= ASSAULT.settle) this.next(q, c, p);
    }
  }

  /** On the way, or already shooting: say so, or give up if the way only leads to a shore (a lake between, say). */
  private under(q: Squad, c: CompoundState, p: Plan): void {
    const end = q.blocked && !q.target ? this.sim.bound(q) : null;
    if (end && Math.hypot(c.site.x - end.x, c.site.z - end.z) > c.site.half * 1.5 + 40) {
      this.sim.halt(q.id);
      p.goal = null;
      p.shut.add(c.site.id);
      this.events.push({ type: 'cutOff', name: c.site.name, squad: q.id });
    } else if (p.told !== c.site.id && !c.destroyed) {
      p.told = c.site.id;
      this.events.push({ type: 'attacking', name: c.site.name, squad: q.id });
    }
  }

  /**
   * The compound this squad is close enough to go for: one still standing, a ruin with enemies left
   * in it, or one nobody has taken yet. Whoever holds one stays there.
   */
  private nearest(q: Squad, p: Plan): CompoundState | null {
    let best: CompoundState | null = null, d: number = ASSAULT.reach;
    const mine = this.combat.active.find((c) => c.held && inYard(c, q.x, q.z));
    if (mine) return this.holdouts(mine).length ? mine : null;
    for (const c of this.combat.active) {
      const e = Math.hypot(c.site.x - q.x, c.site.z - q.z) - c.site.half;
      if (e < d && !p.shut.has(c.site.id) && (!c.destroyed || !c.held || this.holdouts(c).length)) {
        d = e;
        best = c;
      }
    }
    return best;
  }

  private holdouts(c: CompoundState): Squad[] {
    return this.sim.squads.filter((o) => o.team !== this.combat.side && o.alive && Math.hypot(o.x - c.site.x, o.z - c.site.z) < c.site.half * 1.5 + 20);
  }

  private next(q: Squad, c: CompoundState, p: Plan): void {
    // Sent there and still nothing to shoot at: it cannot be got at from there.
    if (p.goal) p.tried.set(p.goal, this.time + ASSAULT.retry);
    p.goal = null;
    const far = (x: number, z: number) => Math.hypot(x - q.x, z - q.z);
    const open = (k: Goal) => (p.tried.get(k) ?? 0) <= this.time;
    const go = (goal: Goal, x: number, z: number) => {
      p.goal = goal;
      p.idle = 0;
      this.sim.order(q.id, x, z, false, true);
    };
    if (c.destroyed) {
      const left = this.holdouts(c).filter(open).sort((a, b) => far(a.x, a.z) - far(b.x, b.z))[0];
      if (left) go(left, left.x, left.z);
      else if (!c.held && !inYard(c, q.x, q.z) && open(c)) {
        const at = this.yard(c);
        if (!at) return;
        go(c, at.x, at.z);
        if (p.told !== `${c.site.id} yard`) this.events.push({ type: 'securing', name: c.site.name, squad: q.id });
        p.told = `${c.site.id} yard`;
      }
      return;
    }
    const parts = c.parts.filter((k) => !k.dead && open(k)).sort((a, b) => +!a.type.weapon - +!b.type.weapon || far(a.cx, a.cz) - far(b.cx, b.cz));
    for (const k of parts) {
      const at = this.post(q, k);
      // The ground there is still on its way.
      if (at === 'wait') return;
      if (at) {
        go(k, at.x, at.z);
        return;
      }
      p.tried.set(k, this.time + ASSAULT.retry);
    }
  }

  /** Open ground nearest the middle of a compound; null while it is not known, or there is none. */
  private yard(c: CompoundState): { x: number; z: number } | null {
    const ix = Math.floor(c.site.x / NAV.cell), iz = Math.floor(c.site.z / NAV.cell), most = Math.floor((c.site.half * 0.7) / NAV.cell);
    let best: { x: number; z: number } | null = null, d = Infinity;
    for (let j = -most; j <= most; j++) for (let i = -most; i <= most; i++) {
      const o = this.sim.nav.open(ix + i, iz + j), e = Math.hypot(i, j);
      if (o < 0) return null;
      if (o && e < d) {
        d = e;
        best = { x: (ix + i + 0.5) * NAV.cell, z: (iz + j + 0.5) * NAV.cell };
      }
    }
    return best;
  }

  /** The nearest open ground with a clear view of a target. */
  private post(q: Squad, k: PartState): { x: number; z: number } | 'wait' | null {
    const nav = this.sim.nav, aim = aimAt(k), size = Math.max(k.type.hx, k.type.hz);
    const spots: { x: number; z: number; d: number }[] = [];
    for (const r of ASSAULT.stand) {
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const ix = Math.floor((k.cx + Math.sin(a) * (size + r)) / NAV.cell), iz = Math.floor((k.cz + Math.cos(a) * (size + r)) / NAV.cell);
        const o = nav.open(ix, iz);
        if (o < 0) return 'wait';
        const x = (ix + 0.5) * NAV.cell, z = (iz + 0.5) * NAV.cell;
        if (o) spots.push({ x, z, d: Math.hypot(x - q.x, z - q.z) });
      }
    }
    spots.sort((a, b) => a.d - b.d);
    return spots.find((s) => this.combat.sight(s.x, this.sim.stand(s.x, s.z) + FIRE.eye, s.z, aim.x, aim.y, aim.z, k)) ?? null;
  }
}
