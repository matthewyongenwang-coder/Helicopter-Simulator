import { ROPE, SQUAD } from '../data/squads';
import { cabinOf, hangRopes, moveRopes, sideOf, type Footing } from './cabin';
import type { Rope, Squad, SquadSim } from './squads';
import type { Carrier } from './squadMatch';

/** What this game does to its own copy of a squad that another player's game decides about. */

/** Where it stands, or is to form up. */
interface Spot {
  x: number;
  z: number;
  heading: number;
}

/** Out of another player's vehicle: down ropes from a hover, else through its doors. The ropes, if any. `now`: that vehicle, as it moves. */
export function letOut(sim: SquadSim, ground: Footing, q: Squad, at: Spot, from: Carrier, now: () => Carrier): Rope[] {
  const cabin = cabinOf(now, sideOf(from, at.x, at.z));
  const ropes = from.heli && !from.onGround ? hangRopes(from, ground) : [];
  if (ropes.length) sim.ropeDown(q, at.x, at.z, at.heading, cabin, ropes);
  else sim.putOut(q, at.x, at.z, at.heading, cabin);
  return ropes;
}

/** Another player's ropes: they hang while the squad is on them, and fall when it is down or the helicopter leaves. */
export function mindRopes(sim: SquadSim, ground: Footing, ropes: Rope[], q: Squad | null, r: Carrier | null, dt: number): void {
  const D = q?.ride?.down;
  const off = !r || !r.alive || r.speed > ROPE.loose * 1.5 || r.agl > ROPE.tooHigh * 1.2;
  if (!D || off) for (const o of ropes) o.free = true;
  if (q && D && off) sim.breakOff(q);
  moveRopes(ropes, r, ground, dt);
}

/** Those not in `alive` go down here too, wherever in getting in or out they are. */
export function loseMen(sim: SquadSim, q: Squad, alive: number): void {
  const lost = q.alive & ~alive;
  for (let k = 0; k < SQUAD.size; k++) {
    if (!(lost & (1 << k))) continue;
    const m = q.soldiers[k];
    if (!sim.kill(q, k, m.x + Math.sin(m.heading) * 9, m.z - Math.cos(m.heading) * 9)) {
      q.alive &= ~(1 << k);
      q.inside &= q.alive;
    }
  }
}
