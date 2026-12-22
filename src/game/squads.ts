import { SQUAD } from '../data/squads';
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
  /** One bit per soldier still standing. */
  alive: number;
  soldiers: Soldier[];
  /** Where it was told to go. */
  goal: { x: number; z: number } | null;
  /** The last order could not be carried out in full: there is no way there. */
  blocked: boolean;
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
}

const TAU = Math.PI * 2;
/** Look this many path cells ahead for a straight line to walk. */
const LOOKAHEAD = 14;
/** Metres covered in one full stride (two steps), walking and running. */
const STRIDE_WALK = 1.45;
const STRIDE_RUN = 2.5;
const TURN = 7;

const headingOf = (dx: number, dz: number) => Math.atan2(dx, -dz);
const turnBy = (from: number, to: number, most: number) => {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return from + Math.max(-most, Math.min(most, d));
};

export class SquadSim {
  readonly squads: Squad[] = [];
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
    const y = this.ground(x, z);
    const q: Squad = {
      id: this.nextId++, team, x, y, z, heading, state: 'hold', run: false, alive: (1 << SQUAD.size) - 1, goal: null, blocked: false,
      soldiers: Array.from({ length: SQUAD.size }, (_, k) => {
        const a = heading + (k / SQUAD.size) * TAU;
        const sx = x + Math.sin(a) * SQUAD.holdRadius, sz = z - Math.cos(a) * SQUAD.holdRadius;
        return { x: sx, y: this.ground(sx, sz), z: sz, heading: a, speed: 0, phase: k * 1.9, filed: false, s: 0 };
      }),
    };
    this.squads.push(q);
    this.walks.set(q.id, { job: null, path: [], at: 0, trail: [x, z, 0], walked: 0, start: 0, ring: [], beat: null });
    return q;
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
  }

  /** Send a squad somewhere. It sets off once the way is found (a moment later). */
  order(id: number, x: number, z: number, run = false): void {
    const w = this.walks.get(id);
    if (w) w.beat = null;
    this.send(id, x, z, run);
  }

  private send(id: number, x: number, z: number, run: boolean): void {
    const q = this.get(id), w = this.walks.get(id);
    if (!q || !w) return;
    if (w.job) w.job.cancelled = true;
    q.goal = { x, z };
    q.run = run;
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
    for (const q of this.squads) {
      const w = this.walks.get(q.id)!;
      this.advance(q, w, dt);
      this.place(q, w, dt);
    }
  }

  // ---- The squad ------------------------------------------------------------------------

  private advance(q: Squad, w: Walk, dt: number): void {
    const b = w.beat;
    if (b && !w.job && q.state === 'hold' && b.points.length && (b.wait -= dt) <= 0) {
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
        if (q.state === 'hold') {
          w.start = w.walked;
          w.trail.push(q.x, q.z, w.walked);
        }
        q.state = 'move';
        w.ring.length = 0;
      } else this.stop(q, w);
    }
    if (q.state !== 'move') return;
    let left = (q.run ? SQUAD.run : SQUAD.walk) * dt;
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
    w.ring.length = 0;
  }

  private stand(x: number, z: number): number {
    return this.nav.floor(x, z, this.ground(x, z));
  }

  // ---- Its soldiers -----------------------------------------------------------------------

  private place(q: Squad, w: Walk, dt: number): void {
    // Known ground only: the ring is laid out round whatever stands there.
    if (q.state === 'hold' && !w.ring.length && this.nav.tileAt(q.x, q.z)) this.layRing(q, w);
    const pace = q.run ? SQUAD.run : SQUAD.walk;
    let rank = 0, oldest = w.walked;
    for (let k = 0; k < q.soldiers.length; k++) {
      if (!(q.alive & (1 << k))) continue;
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
        const o = rank * 3;
        if (w.ring.length && this.nav.clearStep(m.x, m.z, w.ring[o], w.ring[o + 1], m.y)) m.filed = false;
        else this.follow(w, m, w.walked, most, rank);
      }
      if (m.filed) {
        tx = this.pt.x;
        tz = this.pt.z;
        face = headingOf(this.pt.dx, this.pt.dz);
        oldest = Math.min(oldest, m.s);
      } else if (q.state === 'hold' && w.ring.length) {
        const o = rank * 3;
        tx = w.ring[o];
        tz = w.ring[o + 1];
        face = w.ring[o + 2];
      } else if (q.state === 'move') oldest = Math.min(oldest, w.start);
      const dx = tx - m.x, dz = tz - m.z, d = Math.hypot(dx, dz);
      const go = Math.min(d, most);
      if (d > 1e-4) {
        m.x += (dx / d) * go;
        m.z += (dz / d) * go;
      }
      m.y = this.stand(m.x, m.z);
      const v = go / dt;
      m.speed += (v - m.speed) * Math.min(1, dt * 9);
      if (m.speed < 0.02) m.speed = 0;
      const runK = Math.max(0, Math.min(1, (m.speed - SQUAD.walk) / (SQUAD.run - SQUAD.walk)));
      m.phase = (m.phase + (go / (STRIDE_WALK + (STRIDE_RUN - STRIDE_WALK) * runK)) * TAU) % TAU;
      m.heading = turnBy(m.heading, d > 0.25 ? headingOf(dx, dz) : face, TURN * dt);
      rank++;
    }
    // Trail behind the last soldier is done with.
    const t = w.trail;
    let drop = 0;
    while (drop + 6 < t.length && t[drop + 5] < oldest - 1) drop += 3;
    if (drop) t.splice(0, drop);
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

  /** A ring round the squad's middle, drawn in where walls or water leave no room. */
  private layRing(q: Squad, w: Walk): void {
    const n = q.soldiers.length;
    for (let k = 0; k < n; k++) {
      const a = q.heading + (k / n) * TAU;
      // Not quite even: people are not chess pieces.
      const wobble = 1 + 0.16 * Math.sin(q.id * 5.3 + k * 2.7);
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
