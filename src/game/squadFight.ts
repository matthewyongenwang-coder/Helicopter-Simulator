import { ON_FOOT } from '../data/arms';
import { ASSAULT, FIRE, roleIn, SQUAD } from '../data/squads';
import { PartKind } from '../world/compounds';
import { Owner, struckAt, type Combat, type CompoundState, type PartState, type PlayerState, type Struck, type Troops } from './combat';
import { kneels, present, type Soldier, type Squad, type SquadSim } from './squads';

/**
 * Squads in the shooting war. They pick something to shoot at, their rifles and the
 * launcher put rounds in the air like every other gun, and squads wear each other down
 * at a set rate, with tracers for show. The other way round, this is where combat asks
 * whether a round or a blast has caught a soldier. No drawing here.
 */

const G = 9.81;

/** How each soldier of a squad shoots, by their place in it. */
const RIFLES = Array.from({ length: SQUAD.size }, (_, k) => ({ ...FIRE.rifle, ...FIRE.by[roleIn(k)] }));

interface SoldierGun {
  cool: number;
  burst: number;
  shot: number;
  bx: number;
  by: number;
  bz: number;
}

interface Fighter {
  look: number;
  /** The squad being fought, or null (the player, or nobody). */
  foe: Squad | null;
  /** The gun or building of a compound being shot at, or null. */
  part: { c: CompoundState; q: PartState } | null;
  /** The player's ground vehicle is within the launcher's reach and in view. */
  vehicle: boolean;
  /** Until the launcher is ready again. */
  rocket: number;
  guns: SoldierGun[];
  /** Harm done to the other squad since it last lost someone, and how much the next one takes. */
  harm: number;
  next: number;
  /** Harm a compound's guns have done to this one since they last put someone down, and how much the next one takes. */
  raked: number;
  toll: number;
  /** Nobody in the squad is further than this from its middle. */
  reach: number;
}

export class SquadFight implements Troops {
  private fighters = new Map<number, Fighter>();
  private rounds = 0;
  /**
   * In a match one game decides how squads wear each other down (the one running the match);
   * in the others the shooting between them is only for show.
   */
  referee = true;
  /** Soldiers the player here has hit since these were last taken: squad and a mask of them. */
  readonly hits = new Map<number, number>();
  /** What the player's rounds have done so far to soldiers still standing. */
  private wounds = new WeakMap<Soldier, number>();

  constructor(private sim: SquadSim, private combat: Combat, private rand: () => number = Math.random) {}

  private of(q: Squad): Fighter {
    let f = this.fighters.get(q.id);
    if (!f) {
      f = {
        look: this.rand() * FIRE.look, foe: null, part: null, vehicle: false, rocket: FIRE.launcher.aim, harm: 0, next: this.toll(), raked: 0, toll: this.toll(), reach: SQUAD.size * SQUAD.spacing,
        guns: q.soldiers.map(() => ({ cool: 0.3 + this.rand() * 1.2, burst: 0, shot: 0, bx: 0, by: 0, bz: 0 })),
      };
      this.fighters.set(q.id, f);
    }
    return f;
  }

  /** Harm it takes to lose one soldier: one on average, more or less by luck. */
  private toll(): number {
    return 0.4 + 1.2 * this.rand();
  }

  // ---- Shooting -------------------------------------------------------------------------

  update(dt: number, p: PlayerState): void {
    if (this.fighters.size > this.sim.squads.length + 16) {
      for (const id of this.fighters.keys()) if (!this.sim.get(id)) this.fighters.delete(id);
    }
    for (const q of this.sim.squads) {
      if (!q.alive) continue;
      const f = this.of(q);
      let r = 0;
      for (let k = 0; k < q.soldiers.length; k++) if (present(q) & (1 << k)) r = Math.max(r, Math.hypot(q.soldiers[k].x - q.x, q.soldiers[k].z - q.z));
      f.reach = r;
      if (q.ride) {
        // Climbing in or out, nobody shoots; look round straight after.
        q.target = f.foe = f.part = null;
        f.vehicle = false;
        f.look = 0;
        continue;
      }
      if ((f.look -= dt) <= 0) {
        f.look = FIRE.look * (0.8 + 0.4 * this.rand());
        this.choose(q, f, p);
      }
      const t = q.target;
      if (t) {
        const at = f.foe ?? p;
        t.x = at.x;
        t.y = at.y + (f.foe ? 1 : 0);
        t.z = at.z;
        if (f.part) {
          Object.assign(t, aimAt(f.part.q));
          this.batter(q, f, f.part, dt);
          this.rifles(q, f, dt, t.x, t.y, t.z, null, p);
        } else if (f.foe) {
          this.wear(q, f, f.foe, dt);
          this.rifles(q, f, dt, t.x, t.y, t.z, null, p);
        } else {
          if (!f.vehicle) this.rifles(q, f, dt, t.x, t.y, t.z, p, p);
          this.combat.threats.push(Math.atan2(q.x - p.x, q.z - p.z));
        }
      }
      f.rocket -= dt;
      if (f.part) {
        if (f.rocket <= 0) this.rocket(q, f, aimAt(f.part.q), null, f.part.q);
      } else if (!f.vehicle || !p.alive) f.rocket = Math.max(f.rocket, FIRE.launcher.aim);
      else if (f.rocket <= 0) this.rocket(q, f, p, p);
    }
  }

  /** What to shoot at: the player if they are an enemy, or the nearest enemy squad, whichever is closer and in view. The player's own squads take on compounds when there is neither. */
  private choose(q: Squad, f: Fighter, p: PlayerState): void {
    f.foe = f.part = null;
    f.vehicle = false;
    // On the run nobody stops to shoot.
    if (q.run && q.state === 'move') {
      q.target = null;
      return;
    }
    const ex = q.x, ey = q.y + FIRE.eye, ez = q.z;
    let best = Infinity, ground = true;
    if (p.alive && q.team !== this.combat.side) {
      const d = Math.hypot(p.x - ex, p.y - ey, p.z - ez);
      const range = p.ground ? FIRE.launcher.range : FIRE.rifle.range * this.combat.perk.spotRange;
      if (d < range && this.combat.sight(ex, ey, ez, p.x, p.y, p.z)) {
        best = d;
        f.vehicle = !!p.ground;
        // Someone on foot is shot at with rifles, but turned to and knelt for like anyone else on the ground.
        ground = f.vehicle || !!p.foot;
      }
    }
    // One walking somewhere, or with a compound to attack, only stops for a squad that is close.
    const reach = Math.min(best, q.state === 'move' || q.eager ? FIRE.squad.halt : FIRE.rifle.range);
    let foe: Squad | null = null, fd = reach;
    for (const o of this.sim.squads) {
      if (o.team === q.team || !present(o)) continue;
      const d = Math.hypot(o.x - ex, o.y - q.y, o.z - ez);
      if (d < fd && this.combat.sight(ex, ey, ez, o.x, o.y + FIRE.kneelEye, o.z)) {
        fd = d;
        foe = o;
      }
    }
    if (foe) {
      f.foe = foe;
      ground = true;
    }
    if (!foe && q.team === this.combat.side && (f.part = this.partInView(ex, ey, ez))) q.target = { ...aimAt(f.part.q), ground: true };
    else if (!foe && best === Infinity) q.target = null;
    else {
      const t = q.target ?? (q.target = { x: 0, y: 0, z: 0, ground });
      t.ground = ground;
      const at = foe ?? p;
      t.x = at.x;
      t.y = at.y;
      t.z = at.z;
    }
  }

  /** The nearest part of a compound worth shooting at from here: the guns first, then the rest. */
  private partInView(x: number, y: number, z: number): Fighter['part'] {
    const near: { c: CompoundState; q: PartState; d: number }[] = [];
    for (const c of this.combat.active) {
      if (c.destroyed || Math.hypot(c.site.x - x, c.site.z - z) > c.site.half * 1.5 + ASSAULT.engage) continue;
      for (const q of c.parts) {
        const d = Math.hypot(q.cx - x, q.cz - z);
        if (!q.dead && d < ASSAULT.engage) near.push({ c, q, d: q.type.weapon ? d : d + ASSAULT.engage });
      }
    }
    near.sort((a, b) => a.d - b.d);
    for (const n of near) {
      const a = aimAt(n.q);
      if (this.combat.sight(x, y, z, a.x, a.y, a.z, n.q)) return { c: n.c, q: n.q };
    }
    return null;
  }

  /** Rifles on a gun or a building: crews and thin metal soon give way, walls hardly at all. */
  private batter(q: Squad, f: Fighter, at: NonNullable<Fighter['part']>, dt: number): void {
    // Another player's squad: what it does to the compound, their game says.
    if (q.remote) return;
    const k = at.q.def.kind, solid = k === PartKind.Command || k === PartKind.Barracks;
    this.combat.damagePart(at.c, at.q, count(present(q)) * ASSAULT.rifle * (solid ? ASSAULT.solid : 1) * dt, false);
    if (at.q.dead) {
      f.part = null;
      f.look = 0;
      q.target = null;
    }
  }

  /** One squad wears another down. */
  private wear(q: Squad, f: Fighter, foe: Squad, dt: number): void {
    if (!foe.alive) {
      f.foe = null;
      f.look = 0;
      q.target = null;
      return;
    }
    // Another player's squad loses people in their game, and that tells this one.
    if (!this.referee || foe.remote) return;
    const d = Math.hypot(foe.x - q.x, foe.z - q.z), S = FIRE.squad;
    const near = Math.max(0, Math.min(1, (FIRE.rifle.range - d) / (FIRE.rifle.range - S.near)));
    f.harm += count(present(q)) * q.skill * S.kills * near * (foe.state === 'hold' ? S.dugIn : 1) * dt;
    if (f.harm < f.next) return;
    f.harm -= f.next;
    f.next = this.toll();
    this.pickOff(foe, q.x, q.z);
  }

  /** Someone in the squad goes down. */
  private pickOff(q: Squad, fromX: number, fromZ: number): void {
    let n = Math.floor(this.rand() * count(present(q)));
    for (let k = 0; k < q.soldiers.length; k++) {
      if (!(present(q) & (1 << k)) || n-- > 0) continue;
      this.down(q, k, fromX, fromZ, 0, false);
      break;
    }
  }

  // ---- A compound's guns on friendly squads ----------------------------------------------

  prey(gun: PartState, reach: number): { id: number; d: number } | null {
    let best: { id: number; d: number } | null = null;
    for (const q of this.sim.squads) {
      if (q.team !== this.combat.side || !present(q)) continue;
      const d = Math.hypot(q.x - gun.mx, q.y - gun.my, q.z - gun.mz);
      if (d < (best?.d ?? reach) && this.combat.sight(gun.mx, gun.my, gun.mz, q.x, q.y + 1, q.z, gun)) best = { id: q.id, d };
    }
    return best;
  }

  at(id: number): { x: number; y: number; z: number } | null {
    const q = this.sim.get(id);
    return q && present(q) ? { x: q.x, y: q.y + 1, z: q.z } : null;
  }

  rake(id: number, harm: number, fromX: number, fromZ: number): void {
    const q = this.sim.get(id);
    if (!q || q.remote) return;
    const f = this.of(q);
    f.raked += harm * (q.state === 'hold' ? FIRE.squad.dugIn : 1);
    if (f.raked < f.toll) return;
    f.raked -= f.toll;
    f.toll = this.toll();
    this.pickOff(q, fromX, fromZ);
  }

  /** Everyone who has settled and faces the target fires in short bursts. `at`: a real target to lead and hit; null for show. */
  private rifles(q: Squad, f: Fighter, dt: number, tx: number, ty: number, tz: number, at: PlayerState | null, me: PlayerState): void {
    if (!at && Math.hypot(q.x - me.x, q.z - me.z) > FIRE.showRange) return;
    for (let k = 0; k < q.soldiers.length; k++) {
      if (!(present(q) & (1 << k))) continue;
      const g = f.guns[k], m = q.soldiers[k], R = RIFLES[k];
      g.cool -= dt;
      if (g.burst <= 0) {
        if (g.cool > 0 || m.speed > 0.3) continue;
        const off = Math.atan2(tx - m.x, -(tz - m.z)) - m.heading;
        if (Math.cos(off) < 0.95) continue;
        g.burst = R.burstMin + Math.floor(this.rand() * (R.burstMax - R.burstMin + 1));
        g.shot = 0;
        const b = R.bias + (at ? R.biasPerSpeed * Math.hypot(at.vx, at.vy, at.vz) : 0);
        g.bx = this.gauss() * b;
        g.by = this.gauss() * b;
        g.bz = this.gauss() * b;
      }
      g.shot -= dt;
      while (g.shot <= 0 && g.burst > 0) {
        this.shoot(q, k, tx, ty, tz, R.speed, R.spread, g, at, false, R.damage);
        g.burst--;
        g.shot += 1 / R.rate;
      }
      if (g.burst <= 0) g.cool = R.pauseMin + this.rand() * (R.pauseMax - R.pauseMin);
    }
  }

  private rocket(q: Squad, f: Fighter, to: { x: number; y: number; z: number }, at: PlayerState | null, part?: PartState): void {
    // Whoever is left picks the launcher up. They must be standing still and facing the right way.
    for (let k = 0; k < q.soldiers.length; k++) {
      const m = q.soldiers[k];
      if (!(present(q) & (1 << k)) || m.speed > 0.3) continue;
      const L = FIRE.launcher, y = m.y + (kneels(q, k) ? FIRE.kneelEye : FIRE.eye);
      // The way must be clear for this soldier too, not only from the middle of the squad.
      if (!this.combat.sight(m.x, y, m.z, to.x, to.y, to.z, part)) continue;
      this.shoot(q, k, to.x, to.y, to.z, L.speed, L.spread, null, at, true);
      f.rocket = L.reload * (0.9 + 0.2 * this.rand());
      return;
    }
    f.rocket = 0.5;
  }

  /** One round (or a rocket) from soldier `k`, led on a target that moves and held off for the drop. */
  private shoot(q: Squad, k: number, tx: number, ty: number, tz: number, speed: number, spread: number, bias: SoldierGun | null, at: PlayerState | null, rocket: boolean, damage = 0): void {
    const m = q.soldiers[k], c = this.combat;
    let ox = m.x, oz = m.z;
    const oy = m.y + (kneels(q, k) ? FIRE.kneelEye : FIRE.eye) - 0.05;
    const flat = Math.hypot(tx - ox, tz - oz) || 1;
    ox += ((tx - ox) / flat) * 0.8;
    oz += ((tz - oz) / flat) * 0.8;
    let t = Math.hypot(tx - ox, ty - oy, tz - oz) / speed, x = tx, y = ty, z = tz;
    for (let i = 0; i < 3; i++) {
      x = tx + (at ? at.vx * t : 0);
      y = ty + (at ? at.vy * t : 0);
      z = tz + (at ? at.vz * t : 0);
      t = Math.hypot(x - ox, y - oy, z - oz) / speed;
    }
    let dx = x - ox, dy = y + 0.5 * G * t * t - oy, dz = z - oz;
    const l = Math.hypot(dx, dy, dz) || 1;
    dx = dx / l + (bias?.bx ?? 0) + this.gauss() * spread;
    dy = dy / l + (bias?.by ?? 0) + this.gauss() * spread;
    dz = dz / l + (bias?.bz ?? 0) + this.gauss() * spread;
    const n = Math.hypot(dx, dy, dz);
    dx /= n;
    dy /= n;
    dz /= n;
    const R = FIRE.rifle, L = FIRE.launcher;
    c.bullets.push({
      x: ox, y: oy, z: oz, vx: dx * speed, vy: dy * speed, vz: dz * speed,
      life: rocket ? L.life : (R.range * 1.4) / speed, owner: rocket ? Owner.Rocket : Owner.Rifle, damage: !rocket ? damage : at ? L.damage : q.remote ? 0 : ASSAULT.rocket, splash: 0,
      pen: rocket ? L.pen : R.pen, tracer: rocket || this.rounds++ % R.tracerEvery === 0, nearMissed: !at, shell: rocket || undefined, show: !at || undefined,
      team: q.team,
    });
    const me = c.player;
    const dist = me ? Math.hypot(ox - me.x, oy - me.y, oz - me.z) : 1000;
    if (rocket) c.events.push({ type: 'rocketFire', x: ox, y: oy, z: oz, dx, dy, dz });
    else c.events.push({ type: 'enemyFire', x: ox, y: oy, z: oz, kind: Owner.Rifle, dist });
  }

  // ---- Being shot at -----------------------------------------------------------------------

  /** The first soldier who is not on `side` that a round flying a → b passes through. */
  struck(ax: number, ay: number, az: number, bx: number, by: number, bz: number, side: 0 | 1): Struck | null {
    let best: Struck | null = null;
    const dx = bx - ax, dy = by - ay, dz = bz - az, ll = dx * dx + dz * dz;
    for (const q of this.sim.squads) {
      if (q.team === side || !q.alive) continue;
      const r = this.of(q).reach + 1;
      // Quick reject: the squad is nowhere near this step.
      const u = ll > 0 ? Math.max(0, Math.min(1, ((q.x - ax) * dx + (q.z - az) * dz) / ll)) : 0;
      if (Math.hypot(ax + dx * u - q.x, az + dz * u - q.z) > r) continue;
      for (let k = 0; k < q.soldiers.length; k++) {
        if (!(present(q) & (1 << k))) continue;
        const m = q.soldiers[k];
        const t = upright(ax - m.x, ay - m.y, az - m.z, dx, dy, dz, FIRE.body, kneels(q, k) ? FIRE.kneelHeight : FIRE.height);
        if (t < (best?.t ?? Infinity)) best = { t, squad: q.id, k, zone: struckAt(m.x, m.y, m.z, kneels(q, k) ? FIRE.kneelHeight : FIRE.height, ax, ay, az, bx, by, bz) };
      }
    }
    return best;
  }

  /** The player's round hit this soldier, coming from (fromX, fromZ): enough of them, or one good one, and they go down. */
  hit(s: Struck, fromX: number, fromZ: number, harm: number): void {
    const q = this.sim.get(s.squad);
    if (!q) return;
    const m = q.soldiers[s.k], had = this.wounds.get(m) ?? 0;
    if (had + harm < ON_FOOT.squadHealth) {
      this.wounds.set(m, had + harm);
      this.combat.events.push({ type: 'hitConfirm', kill: false });
      return;
    }
    this.wounds.delete(m);
    this.down(q, s.k, fromX, fromZ, 0.4, true);
  }

  /** The player's side set this blast off: everyone else in the open inside it goes down. */
  blast(x: number, y: number, z: number, damage: number, radius: number): void {
    const far = radius * FIRE.lethal;
    for (const q of this.sim.squads) {
      if (q.team === this.combat.side || !q.alive) continue;
      if (Math.hypot(q.x - x, q.z - z) > this.of(q).reach + far + 1) continue;
      for (let k = 0; k < q.soldiers.length; k++) {
        if (!(present(q) & (1 << k))) continue;
        const m = q.soldiers[k];
        const h = kneels(q, k) ? FIRE.kneelHeight : FIRE.height;
        const cy = Math.max(m.y, Math.min(m.y + h, y));
        const d = Math.hypot(m.x - x, cy - y, m.z - z);
        if (d >= far || damage * Math.pow(1 - d / radius, 0.8) < FIRE.toughness) continue;
        // A wall between them and the burst saves them (chest to burst, both clear of the ground).
        if (this.combat.blocked(x, y + 0.4, z, m.x, m.y + h * 0.65, m.z)) continue;
        this.down(q, k, x, z, Math.min(3.5, 0.5 + radius * 0.12) * (1 - d / radius), true);
      }
    }
  }

  /** The nearest soldier not on the player's side within `reach` of a point: how far. */
  nearest(x: number, y: number, z: number, reach: number): number {
    let best = Infinity;
    for (const q of this.sim.squads) {
      if (q.team === this.combat.side || !q.alive || Math.hypot(q.x - x, q.z - z) > this.of(q).reach + reach) continue;
      for (let k = 0; k < q.soldiers.length; k++) {
        const m = q.soldiers[k];
        if (present(q) & (1 << k)) best = Math.min(best, Math.hypot(m.x - x, m.y - y, m.z - z));
      }
    }
    return best < reach ? best : Infinity;
  }

  private down(q: Squad, k: number, fromX: number, fromZ: number, push: number, byPlayer: boolean): void {
    if (!this.sim.kill(q, k, fromX, fromZ, push)) return;
    const m = q.soldiers[k];
    if (byPlayer) {
      this.combat.events.push({ type: 'hitConfirm', kill: true });
      this.hits.set(q.id, (this.hits.get(q.id) ?? 0) | (1 << k));
    }
    this.combat.events.push({ type: 'soldierDown', x: m.x, y: m.y, z: m.z, team: q.team, byPlayer, last: !q.alive });
  }

  /** Roughly normal noise, cheap. */
  private gauss(): number {
    return (this.rand() + this.rand() + this.rand() - 1.5) * 1.15;
  }
}

/** Where to shoot at a part of a compound: its gun, or the upper half of its walls. */
export function aimAt(q: PartState): { x: number; y: number; z: number } {
  return { x: q.cx, y: q.type.weapon ? q.my : q.cy + q.type.hy * 0.4, z: q.cz };
}

/** Soldiers in an alive mask. */
export function count(mask: number): number {
  let n = 0;
  for (; mask; mask &= mask - 1) n++;
  return n;
}

/**
 * Where along a step (0–1) it enters an upright cylinder standing on the origin, or Infinity.
 * (ax, ay, az) is the start of the step and (dx, dy, dz) the step.
 */
function upright(ax: number, ay: number, az: number, dx: number, dy: number, dz: number, r: number, h: number): number {
  let t0 = 0, t1 = 1;
  const a = dx * dx + dz * dz, c = ax * ax + az * az - r * r;
  if (a < 1e-9) {
    if (c > 0) return Infinity;
  } else {
    const b = ax * dx + az * dz, disc = b * b - a * c;
    if (disc < 0) return Infinity;
    const s = Math.sqrt(disc);
    t0 = Math.max(t0, (-b - s) / a);
    t1 = Math.min(t1, (-b + s) / a);
  }
  if (Math.abs(dy) < 1e-9) {
    if (ay < 0 || ay > h) return Infinity;
  } else {
    const u = -ay / dy, v = (h - ay) / dy;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
  }
  return t0 <= t1 ? t0 : Infinity;
}
