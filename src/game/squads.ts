import { ASSAULT, FIRE, ROPE, SQUAD, TRANSPORT } from '../data/squads';
import type { PathJob, SquadNav } from './squadNav';

/**
 * Infantry squads. The squad is what gives and takes orders and finds its way; its
 * soldiers follow. On the move they go in file along the ground the squad has just
 * walked, so nobody cuts a corner through a building; standing, they spread out in
 * a ring and face outward. No drawing here: SquadView draws what this holds.
 */

export interface Soldier {
  x: number;
  y: number;
  z: number;
  /** Facing, measured like the game's headings (0 = −z, clockwise from above). */
  heading: number;
  /** Speed over the ground now, m/s, and where they are in their stride, rad. */
  speed: number;
  phase: number;
  /** Following the squad's trail (at distance `s` along it), or out at their place in the ring. */
  filed: boolean;
  s: number;
}

export type SquadState = 'hold' | 'move';

export interface Squad {
  id: number;
  team: 0 | 1;
  x: number;
  y: number;
  z: number;
  heading: number;
  state: SquadState;
  run: boolean;
  /** At a jog: quicker than a walk, but unlike a run they still stop to fight. */
  jog: boolean;
  /** One bit per soldier still standing. */
  alive: number;
  soldiers: Soldier[];
  /** Where it was told to go. */
  goal: { x: number; z: number } | null;
  /** The last order could not be carried out in full: there is no way there. */
  blocked: boolean;
  /**
   * What the squad is shooting at (SquadFight keeps it up to date), or null. Soldiers turn to
   * it, and a squad that was walking stops until it is gone. `ground`: another squad, a vehicle, or part of a compound.
   */
  target: { x: number; y: number; z: number; ground: boolean } | null;
  /** Getting into a vehicle or out of it, or null; and one bit per soldier who is inside. */
  ride: { way: 'in' | 'out'; cabin: Cabin; wait: number; down?: Descent } | null;
  inside: number;
  /** One bit per soldier on a rope between the vehicle and the ground. */
  roped: number;
  /** Cut off somewhere, waiting to be fetched (Rescues): they do nothing else. */
  stranded: boolean;
  /** Off to attack something: they close in, and stop only for enemies who are near (Assault keeps it up to date). */
  eager: boolean;
  /** How well they shoot at other squads, 1 being usual. */
  skill: number;
  /** Another player's game decides about it (a shared singleplayer world, see SquadShare): here it only follows. */
  remote: boolean;
}

/** A rope from a helicopter to the ground (Transport moves it): its top end, its foot, and how much of it is out (0–1). */
export interface Rope {
  x: number;
  y: number;
  z: number;
  fx: number;
  fy: number;
  fz: number;
  out: number;
  /** Someone can stand at its foot. */
  open: boolean;
  /** The side it hangs on, 1 right or −1 left, and which way someone on it faces: toward the hull. */
  side: number;
  face: number;
  /** Let go: it falls, this fast. */
  free: boolean;
  v: number;
}

/** A squad on its way down ropes: who is on which, and how far down. `cut`: the helicopter has let go, and nobody else follows. */
export interface Descent {
  ropes: Rope[];
  turn: number;
  cut: boolean;
  on: { k: number; rope: Rope; down: number }[];
}

/** The vehicle a squad gets into or out of, as its soldiers need it. */
export interface Cabin {
  /** Where someone at (x, z) runs next on the way in, round the hull if need be. `door`: that is the door itself. */
  toward(x: number, z: number): { x: number; z: number; door: boolean };
  /** Where someone stepping out stands. */
  exit(): { x: number; z: number };
}

/** The soldiers who can be seen, shoot and be shot: alive, and not inside a vehicle. */
export const present = (q: Squad): number => q.alive & ~q.inside;

/** A soldier who has been hit, lying where they fell. */
export interface Fallen {
  x: number;
  y: number;
  z: number;
  heading: number;
  team: 0 | 1;
  /** Seconds since they were hit. */
  age: number;
  /** Where the ground is under their head once they are down, relative to their feet. */
  slope: number;
  /** How far above the ground they were (on a rope). */
  drop: number;
  /** Falling on their back (1) or their face (−1); how far a blast throws them, m. */
  way: 1 | -1;
  dx: number;
  dz: number;
  phase: number;
  look: number;
  /** Their place in the squad, which says what class they were. */
  k: number;
}

/** Standing guard, every other soldier takes a knee. */
export function kneels(q: Squad, k: number): boolean {
  const m = q.soldiers[k];
  return !q.ride && q.state === 'hold' && !m.filed && m.speed < 0.05 && (k & 1) === 1;
}

interface Walk {
  job: PathJob | null;
  /** The way (x, z pairs), the pair being walked to, and whether the walk has begun. */
  path: number[];
  at: number;
  /** Ground covered: x, z and distance walked, oldest first. */
  trail: number[];
  walked: number;
  /** Distance walked when this walk began: soldiers join the file from there. */
  start: number;
  /** Places in the ring (x, z, heading each), worked out when the squad stops; empty until then. */
  ring: number[];
  /** Points walked round in turn, and the pause at each. */
  beat: { points: { x: number; z: number }[]; next: number; wait: number; pause: number } | null;
  /** Stopped to fight on the way somewhere, and how long it has been quiet since. */
  paused: boolean;
  calm: number;
  /** The bearing the squad is drawn up in line across, or null for a ring. */
  front: number | null;
}

const TAU = Math.PI * 2;
/** Look this many path cells ahead for a straight line to walk. */
const LOOKAHEAD = 14;
/** Metres covered in one full stride (two steps), walking and running. */
const STRIDE_WALK = 1.45;
const STRIDE_RUN = 2.5;
const TURN = 7;

const freshWalk = (x: number, z: number): Walk => ({ job: null, path: [], at: 0, trail: [x, z, 0], walked: 0, start: 0, ring: [], beat: null, paused: false, calm: 0, front: null });

const paceOf = (q: Squad) => (q.run ? SQUAD.run : q.jog ? ASSAULT.jog : SQUAD.walk);
const headingOf = (dx: number, dz: number) => Math.atan2(dx, -dz);
const turnBy = (from: number, to: number, most: number) => {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return from + Math.max(-most, Math.min(most, d));
};

export class SquadSim {
  readonly squads: Squad[] = [];
  readonly fallen: Fallen[] = [];
  private walks = new Map<number, Walk>();
  private nextId = 1;
  private pt = { x: 0, z: 0, dx: 0, dz: -1 };

  /** `ground`: the height of the land at a point, craters included. */
  constructor(readonly nav: SquadNav, private ground: (x: number, z: number) => number) {}

  get(id: number): Squad | null {
    return this.squads.find((q) => q.id === id) ?? null;
  }

  /** A full squad, standing at a point. */
  add(team: 0 | 1, x: number, z: number, heading: number): Squad {
    const q = this.make(team, x, z, heading);
    this.squads.push(q);
    this.walks.set(q.id, freshWalk(x, z));
    return q;
  }

  private make(team: 0 | 1, x: number, z: number, heading: number): Squad {
    const y = this.ground(x, z);
    return {
      id: this.nextId++, team, x, y, z, heading, state: 'hold', run: false, jog: false, alive: (1 << SQUAD.size) - 1, goal: null, blocked: false, target: null, ride: null, inside: 0, roped: 0, stranded: false, eager: false, skill: 1, remote: false,
      soldiers: Array.from({ length: SQUAD.size }, (_, k) => {
        const a = heading + (k / SQUAD.size) * TAU;
        const sx = x + Math.sin(a) * SQUAD.holdRadius, sz = z - Math.cos(a) * SQUAD.holdRadius;
        return { x: sx, y: this.ground(sx, sz), z: sz, heading: a, speed: 0, phase: k * 1.9, filed: false, s: 0 };
      }),
    };
  }

  /** One more soldier back on their feet, beside the others. False if nobody is missing. */
  revive(q: Squad): boolean {
    const k = q.soldiers.findIndex((_, i) => !(q.alive & (1 << i)));
    if (k < 0) return false;
    const bit = 1 << k;
    q.alive |= bit;
    if (q.inside) q.inside |= bit;
    Object.assign(q.soldiers[k], { x: q.x, y: q.y, z: q.z, speed: 0, filed: false, s: 0 });
    return true;
  }

  /** These soldiers are on their feet after all (another player's game knows better). */
  restore(q: Squad, mask: number): void {
    q.soldiers.forEach((m, k) => {
      if (!(mask & ~q.alive & (1 << k))) return;
      q.alive |= 1 << k;
      Object.assign(m, { x: q.x, y: this.stand(q.x, q.z), z: q.z, speed: 0, filed: false, s: 0 });
    });
  }

  remove(id: number): void {
    const w = this.walks.get(id);
    if (w?.job) w.job.cancelled = true;
    this.walks.delete(id);
    const k = this.squads.findIndex((q) => q.id === id);
    if (k >= 0) this.squads.splice(k, 1);
  }

  clear(): void {
    for (const q of [...this.squads]) this.remove(q.id);
    this.fallen.length = 0;
  }

  /**
   * Soldier `k` is put out of action by something from (fromX, fromZ), which throws them `push`
   * metres. A squad with nobody left is gone at the next update.
   */
  kill(q: Squad, k: number, fromX: number, fromZ: number, push = 0): boolean {
    if (!(present(q) & (1 << k))) return false;
    const m = q.soldiers[k], roped = !!(q.roped & (1 << k));
    q.alive &= ~(1 << k);
    q.roped &= q.alive;
    const ax = m.x - fromX, az = m.z - fromZ, d = Math.hypot(ax, az) || 1;
    // Hit from the front they go over backward, from behind on to their face.
    const way = ax * Math.sin(m.heading) - az * Math.cos(m.heading) <= 0 ? 1 : -1;
    let dx = (ax / d) * push, dz = (az / d) * push;
    if (push && !this.nav.clearStep(m.x, m.z, m.x + dx, m.z + dz, m.y)) dx = dz = 0;
    const x = m.x + dx, z = m.z + dz, y = this.stand(x, z);
    const hx = x - Math.sin(m.heading) * 1.7 * way, hz = z + Math.cos(m.heading) * 1.7 * way;
    const slope = Math.max(-0.9, Math.min(0.9, this.stand(hx, hz) - y));
    this.fallen.push({ x: m.x, y, z: m.z, heading: m.heading, team: q.team, age: 0, slope, drop: roped ? Math.max(0, m.y - y) : 0, way, dx, dz, phase: m.phase, look: ((q.id * 13 + k * 5) % 32) / 32, k });
    if (this.fallen.length > FIRE.maxBodies) this.fallen.shift();
    return true;
  }

  /** Send a squad somewhere. It sets off once the way is found (a moment later). */
  order(id: number, x: number, z: number, run = false, jog = false): void {
    const w = this.walks.get(id);
    if (w) w.beat = null;
    this.send(id, x, z, run, jog);
  }

  /** Standing about with nothing to do: no order, no beat to walk, nobody to fight. */
  idle(q: Squad): boolean {
    const w = this.walks.get(q.id);
    return !!w && q.state === 'hold' && !q.target && !q.ride && !w.job && !w.beat && !w.paused;
  }

  /** Where the way it is walking ends, or null. */
  bound(q: Squad): { x: number; z: number } | null {
    const p = this.walks.get(q.id)?.path;
    return p?.length ? { x: p[p.length - 2], z: p[p.length - 1] } : null;
  }

  /** Where it is on its way to, stopped to fight or not, or null. */
  going(q: Squad): { x: number; z: number } | null {
    const w = this.walks.get(q.id);
    return w && (w.job || w.paused || q.state === 'move') ? q.goal : null;
  }

  private send(id: number, x: number, z: number, run: boolean, jog = false): void {
    const q = this.get(id), w = this.walks.get(id);
    if (!q || !w || q.ride) return;
    if (w.job) w.job.cancelled = true;
    q.goal = { x, z };
    q.run = run;
    q.jog = jog;
    q.blocked = false;
    w.job = this.nav.find(q.x, q.z, x, z);
  }

  /** Stop here. */
  halt(id: number): void {
    const q = this.get(id), w = this.walks.get(id);
    if (!q || !w) return;
    if (w.job) w.job.cancelled = true;
    w.job = null;
    w.beat = null;
    this.stop(q, w);
  }

  /** Walk round these points in turn, standing a while at each. */
  patrol(id: number, points: { x: number; z: number }[], pause = 8): void {
    const w = this.walks.get(id);
    if (w) w.beat = { points, next: 0, wait: 0, pause };
  }

  update(dt: number): void {
    this.nav.update();
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    for (const f of this.fallen) f.age += dt;
    while (this.fallen.length && this.fallen[0].age > FIRE.bodyTime) this.fallen.shift();
    for (let k = this.squads.length - 1; k >= 0; k--) if (!this.squads[k].alive) this.remove(this.squads[k].id);
    for (const q of this.squads) {
      const w = this.walks.get(q.id)!;
      if (q.ride?.way === 'in') {
        this.climbIn(q, q.ride, dt);
        continue;
      }
      if (q.ride?.down) this.descend(q, q.ride.down, dt);
      else if (q.ride) this.climbOut(q, q.ride, dt);
      this.advance(q, w, dt);
      this.place(q, w, dt);
    }
  }

  // ---- In and out of vehicles -------------------------------------------------------------

  /** Everyone runs for the vehicle and climbs in. Once all are inside, `takeAway` lifts them out of the world. */
  board(q: Squad, cabin: Cabin): void {
    this.halt(q.id);
    q.target = null;
    q.ride = { way: 'in', cabin, wait: 0 };
    for (const m of q.soldiers) m.filed = false;
  }

  /** The squad is aboard: it is no longer anywhere on the ground. */
  takeAway(q: Squad): void {
    q.ride = null;
    q.inside = q.alive;
    this.remove(q.id);
  }

  /** A squad that was aboard gets out, one soldier after another, and forms up round (x, z). */
  putOut(q: Squad, x: number, z: number, heading: number, cabin: Cabin): void {
    Object.assign(q, { x, y: this.stand(x, z), z, heading, state: 'hold', run: true, goal: null, blocked: false, target: null, inside: q.alive, roped: 0 });
    q.ride = { way: 'out', cabin, wait: 0 };
    this.squads.push(q);
    this.walks.set(q.id, freshWalk(x, z));
  }

  /** A squad aboard a hovering helicopter goes down these ropes and forms up round (x, z). */
  ropeDown(q: Squad, x: number, z: number, heading: number, cabin: Cabin, ropes: Rope[]): void {
    this.putOut(q, x, z, heading, cabin);
    q.ride!.down = { ropes, turn: 0, cut: false, on: [] };
  }

  /**
   * The ropes are let go. Whoever is on one goes on down it; whoever has not left yet stays in
   * the cabin (or is `lost` with it) as a squad of their own, which is returned.
   */
  cutLoose(q: Squad, lost = false): Squad | null {
    const D = q.ride?.down, left = q.alive & q.inside;
    q.inside = 0;
    if (D) D.cut = true;
    if (!left) return null;
    q.alive &= ~left;
    if (lost) return null;
    if (!q.alive) {
      // Nobody had gone yet: the same squad, back in its seats.
      q.alive = left;
      this.takeAway(q);
      return q;
    }
    const rest = this.make(q.team, q.x, q.z, q.heading);
    rest.alive = rest.inside = left;
    return rest;
  }

  /** One after another they take hold of a rope and slide down it. */
  private descend(q: Squad, D: Descent, dt: number): void {
    const r = q.ride!;
    r.wait -= dt;
    if (!D.cut && r.wait <= 0) {
      const k = q.soldiers.findIndex((_, i) => q.alive & q.inside & (1 << i));
      const ready = D.ropes.filter((o) => o.out >= 1 && o.open);
      if (k >= 0 && ready.length) {
        const rope = ready[D.turn++ % ready.length];
        q.inside &= ~(1 << k);
        q.roped |= 1 << k;
        Object.assign(q.soldiers[k], { heading: rope.face, speed: 0, filed: false, s: 0 });
        D.on.push({ k, rope, down: 0 });
        r.wait = ROPE.gap / ready.length;
      }
    }
    D.on = D.on.filter((e) => {
      if (!(q.roped & (1 << e.k))) return false;
      const m = q.soldiers[e.k], o = e.rope, floor = this.stand(o.fx, o.fz);
      const fresh = e.down === 0;
      if (o.free) m.y -= ROPE.drop * dt;
      else {
        // They let themselves go gently at first, and brake just above the ground.
        const left = o.y - 1.95 - e.down - floor;
        e.down += Math.min(ROPE.slide, 2 + e.down * 4, 2.2 + Math.max(0, left) * 2.2) * dt;
        m.y = o.y - 1.95 - e.down;
      }
      if (!o.free || fresh) {
        const u = Math.max(0, Math.min(1, (o.y - m.y - 1.6) / Math.max(1, o.y - floor)));
        m.x = o.x + (o.fx - o.x) * u - Math.sin(o.face) * 0.2;
        m.z = o.z + (o.fz - o.z) * u + Math.cos(o.face) * 0.2;
      }
      const down = this.stand(m.x, m.z);
      if (m.y > down + 0.03) return true;
      m.y = down;
      q.roped &= ~(1 << e.k);
      return false;
    });
    if (!D.on.length && (D.cut || !(q.alive & q.inside))) q.ride = null;
  }

  /** The vehicle is leaving, or gone: whoever is inside is outside again (or lost with it), and the squad stands where it was to form up. */
  breakOff(q: Squad, lost = false): void {
    if (!q.ride) return;
    if (lost) {
      q.alive &= ~q.inside;
      q.inside = 0;
    }
    q.soldiers.forEach((m, k) => {
      if (q.inside & (1 << k)) this.stepOut(q, k, q.ride!.cabin);
      else if (q.roped & (1 << k)) m.y = this.stand(m.x, m.z);
    });
    q.roped = 0;
    q.ride = null;
    const w = this.walks.get(q.id);
    if (w) w.ring.length = 0;
  }

  private stepOut(q: Squad, k: number, cabin: Cabin): void {
    const m = q.soldiers[k], at = cabin.exit();
    q.inside &= ~(1 << k);
    Object.assign(m, { x: at.x, y: this.stand(at.x, at.z), z: at.z, heading: headingOf(q.x - at.x, q.z - at.z), speed: 0, filed: false, s: 0 });
  }

  private climbOut(q: Squad, r: NonNullable<Squad['ride']>, dt: number): void {
    if ((r.wait -= dt) > 0) return;
    r.wait = TRANSPORT.door;
    const k = q.soldiers.findIndex((_, i) => q.alive & q.inside & (1 << i));
    if (k >= 0) this.stepOut(q, k, r.cabin);
    if (!(q.alive & q.inside)) q.ride = null;
  }

  private climbIn(q: Squad, r: NonNullable<Squad['ride']>, dt: number): void {
    r.wait -= dt;
    // Nearest the door goes first; the rest queue up behind.
    const line: { k: number; d: number; x: number; z: number }[] = [];
    for (let k = 0; k < q.soldiers.length; k++) {
      if (!(present(q) & (1 << k))) continue;
      const m = q.soldiers[k], p = r.cabin.toward(m.x, m.z);
      if (p.door) line.push({ k, d: Math.hypot(p.x - m.x, p.z - m.z), x: p.x, z: p.z });
      else this.stepTo(m, p.x, p.z, TRANSPORT.hurry * dt, headingOf(p.x - m.x, p.z - m.z), dt);
    }
    line.sort((a, b) => a.d - b.d);
    line.forEach((e, i) => {
      const m = q.soldiers[e.k], most = Math.min(TRANSPORT.hurry * dt, Math.max(0, e.d - 0.4 - i * 0.95));
      this.stepTo(m, e.x, e.z, most, headingOf(e.x - m.x, e.z - m.z), dt);
      if (i || e.d > 0.6 || r.wait > 0) return;
      q.inside |= 1 << e.k;
      r.wait = TRANSPORT.door;
    });
  }

  // ---- The squad ------------------------------------------------------------------------

  private advance(q: Squad, w: Walk, dt: number): void {
    // Told to run, they run, whoever is shooting.
    const running = q.run && (q.state === 'move' || !!w.job);
    if (q.target && !running) {
      // Stand and fight; the way they were going keeps until it is over.
      if (q.state === 'move') {
        q.state = 'hold';
        w.paused = true;
        w.ring.length = 0;
      }
      w.calm = 0;
      // Against something on the ground they draw up in line across the way to it.
      const face = q.target.ground ? headingOf(q.target.x - q.x, q.target.z - q.z) : null;
      if (face !== null && (w.front === null || Math.abs(turnBy(0, face - w.front, Math.PI)) > 0.7)) {
        w.front = face;
        w.ring.length = 0;
      }
      return;
    }
    w.calm += dt;
    if (!running && w.calm < FIRE.calm && (w.front !== null || w.paused)) return;
    if (w.front !== null) {
      w.front = null;
      w.ring.length = 0;
    }
    if (w.paused && !w.job) {
      w.paused = false;
      this.setOff(q, w);
    }
    const b = w.beat;
    if (b && !w.job && !w.paused && q.state === 'hold' && b.points.length && (b.wait -= dt) <= 0) {
      const p = b.points[b.next];
      b.next = (b.next + 1) % b.points.length;
      b.wait = b.pause;
      this.send(q.id, p.x, p.z, false);
    }
    if (w.job && w.job.state !== 'busy') {
      const j = w.job;
      w.job = null;
      q.blocked = j.state === 'failed' || j.partial;
      if (j.state === 'done') {
        w.path = j.points;
        // The last few metres to the exact spot, when it can be stood on.
        const n = w.path.length, g = q.goal!;
        if (!j.partial && this.nav.clear(w.path[n - 2], w.path[n - 1], g.x, g.z)) w.path.push(g.x, g.z);
        w.at = -2;
        this.pick(q, w);
        w.paused = false;
        this.setOff(q, w);
      } else this.stop(q, w);
    }
    if (q.state !== 'move') return;
    let left = paceOf(q) * dt;
    while (left > 0) {
      const tx = w.path[w.at], tz = w.path[w.at + 1];
      const dx = tx - q.x, dz = tz - q.z, d = Math.hypot(dx, dz);
      if (d > left) {
        q.x += (dx / d) * left;
        q.z += (dz / d) * left;
        w.walked += left;
        q.heading = turnBy(q.heading, headingOf(dx, dz), TURN * dt);
        break;
      }
      q.x = tx;
      q.z = tz;
      w.walked += d;
      left -= d;
      if (w.at + 2 >= w.path.length) {
        this.stop(q, w);
        break;
      }
      this.pick(q, w);
    }
    // The newest point of the trail moves with the squad; every so often it is left behind for good.
    const t = w.trail, n = t.length;
    if (n >= 6 && t[n - 1] - t[n - 4] < 0.6) t.length = n - 3;
    t.push(q.x, q.z, w.walked);
    q.y = this.stand(q.x, q.z);
  }

  /** Take the way in `path`: from standing, the soldiers fall into file as the squad draws away. */
  private setOff(q: Squad, w: Walk): void {
    if (q.state === 'hold') {
      w.start = w.walked;
      w.trail.push(q.x, q.z, w.walked);
    }
    q.state = 'move';
    w.ring.length = 0;
  }

  /** Choose the next point to walk to: the furthest along the way with nothing in between. */
  private pick(q: Squad, w: Walk): void {
    const last = w.path.length - 2, next = Math.min(last, w.at + 2);
    for (let k = Math.min(last, w.at + 2 * LOOKAHEAD); k > next; k -= 2) {
      if (this.nav.clear(q.x, q.z, w.path[k], w.path[k + 1])) {
        w.at = k;
        return;
      }
    }
    w.at = next;
  }

  private stop(q: Squad, w: Walk): void {
    q.state = 'hold';
    w.path = [];
    w.paused = false;
    w.ring.length = 0;
  }

  /** The height a soldier stands at here. */
  stand(x: number, z: number): number {
    return this.nav.floor(x, z, this.ground(x, z));
  }

  // ---- Its soldiers -----------------------------------------------------------------------

  private place(q: Squad, w: Walk, dt: number): void {
    // Known ground only: the ring is laid out round whatever stands there.
    if (q.state === 'hold' && !w.ring.length && this.nav.tileAt(q.x, q.z)) this.layRing(q, w);
    const pace = paceOf(q);
    let rank = 0, oldest = w.walked;
    for (let k = 0; k < q.soldiers.length; k++) {
      if (!(present(q) & ~q.roped & (1 << k))) continue;
      const m = q.soldiers[k], back = rank * SQUAD.spacing;
      const most = pace * SQUAD.catchUp * dt;
      let tx = m.x, tz = m.z, face = m.heading;
      if (q.state === 'move') {
        // Each falls in behind the one in front, once there is trail enough to stand on.
        if (!m.filed && w.walked - w.start >= back) {
          m.filed = true;
          m.s = w.start;
        }
        if (m.filed) this.follow(w, m, w.walked - back, most, rank);
      } else if (m.filed) {
        const o = k * 3;
        if (w.ring.length && this.nav.clearStep(m.x, m.z, w.ring[o], w.ring[o + 1], m.y)) m.filed = false;
        else this.follow(w, m, w.walked, most, rank);
      }
      if (m.filed) {
        tx = this.pt.x;
        tz = this.pt.z;
        face = headingOf(this.pt.dx, this.pt.dz);
        oldest = Math.min(oldest, m.s);
      } else if (q.state === 'hold' && w.ring.length) {
        // Places go by soldier, so a gap stays a gap when one is lost.
        const o = k * 3;
        tx = w.ring[o];
        tz = w.ring[o + 1];
        face = q.target ? headingOf(q.target.x - m.x, q.target.z - m.z) : w.ring[o + 2];
      } else if (q.state === 'move') oldest = Math.min(oldest, w.start);
      this.stepTo(m, tx, tz, most, face, dt);
      rank++;
    }
    // Trail behind the last soldier is done with.
    const t = w.trail;
    let drop = 0;
    while (drop + 6 < t.length && t[drop + 5] < oldest - 1) drop += 3;
    if (drop) t.splice(0, drop);
  }

  /** One soldier goes up to `most` metres toward a point, in step, and turns to `face` once there. */
  private stepTo(m: Soldier, tx: number, tz: number, most: number, face: number, dt: number): void {
    const dx = tx - m.x, dz = tz - m.z, d = Math.hypot(dx, dz);
    const go = Math.min(d, most);
    if (d > 1e-4) {
      m.x += (dx / d) * go;
      m.z += (dz / d) * go;
    }
    m.y = this.stand(m.x, m.z);
    m.speed += (go / dt - m.speed) * Math.min(1, dt * 9);
    if (m.speed < 0.02) m.speed = 0;
    const runK = Math.max(0, Math.min(1, (m.speed - SQUAD.walk) / (SQUAD.run - SQUAD.walk)));
    m.phase = (m.phase + (go / (STRIDE_WALK + (STRIDE_RUN - STRIDE_WALK) * runK)) * TAU) % TAU;
    m.heading = turnBy(m.heading, d > 0.25 ? headingOf(dx, dz) : face, TURN * dt);
  }

  /** Move a soldier's place on the trail up toward `want`, and work out where that is (into `pt`). */
  private follow(w: Walk, m: Soldier, want: number, most: number, rank: number): void {
    this.along(w, m.s);
    if (Math.hypot(this.pt.x - m.x, this.pt.z - m.z) < 1.5) m.s = Math.min(Math.max(m.s, want), m.s + most);
    this.along(w, m.s);
    const side = (rank & 1 ? 1 : -1) * SQUAD.stagger;
    const p = this.pt, x = p.x - p.dz * side, z = p.z + p.dx * side;
    // A step to the side, unless a wall (or the edge of a bridge) is in the way.
    if (this.nav.clearStep(p.x, p.z, x, z, this.stand(p.x, p.z))) {
      p.x = x;
      p.z = z;
    }
  }

  /** The point a distance along the trail, and the way it runs there. */
  private along(w: Walk, s: number): void {
    const t = w.trail, p = this.pt;
    let i = t.length - 3;
    while (i > 0 && t[i + 2] > s) i -= 3;
    const j = Math.min(t.length - 3, i + 3);
    const span = t[j + 2] - t[i + 2], u = span > 1e-6 ? Math.max(0, Math.min(1, (s - t[i + 2]) / span)) : 0;
    p.x = t[i] + (t[j] - t[i]) * u;
    p.z = t[i + 1] + (t[j + 1] - t[i + 1]) * u;
    const a = j > i ? i : Math.max(0, i - 3), b = j > i ? j : i;
    const dx = t[b] - t[a], dz = t[b + 1] - t[a + 1], d = Math.hypot(dx, dz);
    if (d > 1e-6) {
      p.dx = dx / d;
      p.dz = dz / d;
    }
  }

  /**
   * A ring round the squad's middle, or a line across the way to an enemy on the ground, drawn
   * in where walls or water leave no room.
   */
  private layRing(q: Squad, w: Walk): void {
    const n = q.soldiers.length;
    for (let k = 0; k < n; k++) {
      // Not quite even: people are not chess pieces.
      const wobble = 1 + 0.16 * Math.sin(q.id * 5.3 + k * 2.7);
      if (w.front !== null) {
        // Right and left of the middle by turns, the ends a little further back.
        const side = (k & 1 ? -1 : 1) * ((k >> 1) + 0.5) * SQUAD.lineSpacing * wobble, back = 0.12 * Math.abs(side) + 0.9 * (wobble - 1) * 5;
        const c = Math.cos(w.front), s = Math.sin(w.front);
        let x = q.x, z = q.z;
        for (const f of [1, 0.75, 0.5, 0.28]) {
          const ax = q.x + (c * side - s * back) * f, az = q.z + (s * side + c * back) * f;
          if (!this.nav.clearStep(q.x, q.z, ax, az, this.stand(q.x, q.z))) continue;
          x = ax;
          z = az;
          break;
        }
        w.ring.push(x, z, w.front);
        continue;
      }
      const a = q.heading + (k / n) * TAU;
      let r = 0;
      for (const f of [1, 0.75, 0.5, 0.28]) {
        const R = SQUAD.holdRadius * wobble * f;
        if (!this.nav.clearStep(q.x, q.z, q.x + Math.sin(a) * R, q.z - Math.cos(a) * R, this.stand(q.x, q.z))) continue;
        r = R;
        break;
      }
      w.ring.push(q.x + Math.sin(a) * r, q.z - Math.cos(a) * r, a + 0.35 * Math.sin(q.id + k * 4.1));
    }
  }
}
