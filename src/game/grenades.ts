import { GRENADES } from '../data/arms';
import { G } from '../sim/math';
import { newSolidHit, type SolidHit } from './colliders';

export interface Grenade {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Seconds until it goes off. */
  fuse: number;
  smoke: boolean;
  /** Thrown by another player: their game does the harm. */
  remote: boolean;
  /** Lying still, and how far it has rolled over, for drawing. */
  still: boolean;
  spin: number;
}

/** A smoke grenade's cloud: nobody sees through it while it is thick. */
export interface Cloud {
  x: number;
  y: number;
  z: number;
  age: number;
}

/** What grenades bounce off. */
export interface Ground {
  surface(x: number, z: number): number;
  /** Something solid between two points; its face in `out` when it has one (else a wall across the way). */
  wall(ax: number, ay: number, az: number, bx: number, by: number, bz: number, out: SolidHit): 'face' | 'across' | null;
}

export type GrenadeEvent = { type: 'clink' | 'burst' | 'smoke'; g: Grenade };

const R = 0.05;

/** Grenades in flight and the smoke they leave. */
export class Grenades {
  readonly list: Grenade[] = [];
  readonly clouds: Cloud[] = [];
  private hit = newSolidHit();
  private events: GrenadeEvent[] = [];

  constructor(private ground: Ground) {}

  throw(g: Omit<Grenade, 'still' | 'spin'>): void {
    this.list.push({ ...g, still: false, spin: 0 });
    if (this.list.length > 60) this.list.shift();
  }

  clear(): void {
    this.list.length = this.clouds.length = this.events.length = 0;
  }

  update(dt: number): GrenadeEvent[] {
    // Fixed small steps, so a grenade lands in the same place in every player's game.
    for (let n = 0; n < this.list.length; n++) {
      const g = this.list[n];
      for (let t = dt; t > 1e-6 && !g.still; t -= 1 / 60) this.fly(g, Math.min(t, 1 / 60));
      g.fuse -= dt;
      if (g.fuse > 0) continue;
      this.list.splice(n--, 1);
      this.events.push({ type: g.smoke ? 'smoke' : 'burst', g });
      if (g.smoke) this.clouds.push({ x: g.x, y: g.y, z: g.z, age: 0 });
    }
    for (const c of this.clouds) c.age += dt;
    while (this.clouds.length && (this.clouds[0].age > GRENADES.cloud.life || this.clouds.length > 16)) this.clouds.shift();
    const e = this.events;
    this.events = [];
    return e;
  }

  private fly(g: Grenade, dt: number): void {
    const { x, y, z } = g;
    g.vy -= G * dt;
    g.spin += Math.hypot(g.vx, g.vy, g.vz) * dt * 2.4;
    g.x += g.vx * dt;
    g.y += g.vy * dt;
    g.z += g.vz * dt;
    const h = this.hit, w = this.ground.wall(x, y, z, g.x, g.y, g.z, h);
    if (w === 'face') {
      g.x = h.x + h.nx * R;
      g.y = h.y + h.ny * R;
      g.z = h.z + h.nz * R;
      this.bounce(g, h.nx, h.ny, h.nz);
    } else if (w === 'across') {
      // A wall with no face to go by: back the way it came, and down.
      Object.assign(g, { x, y, z, vx: -g.vx * GRENADES.bounce, vz: -g.vz * GRENADES.bounce });
    }
    const s = this.ground.surface(g.x, g.z);
    if (g.y > s + R) return;
    if (s <= 0.01) {
      // Into the water: it sinks.
      g.still = true;
      g.y = -0.4;
      return;
    }
    g.y = s + R;
    const e = 0.4, dx = (this.ground.surface(g.x + e, g.z) - this.ground.surface(g.x - e, g.z)) / (2 * e), dz = (this.ground.surface(g.x, g.z + e) - this.ground.surface(g.x, g.z - e)) / (2 * e), l = Math.hypot(dx, 1, dz);
    this.bounce(g, -dx / l, 1 / l, -dz / l);
  }

  private bounce(g: Grenade, nx: number, ny: number, nz: number): void {
    const into = g.vx * nx + g.vy * ny + g.vz * nz;
    if (into >= 0) return;
    const k = GRENADES.rub, b = GRENADES.bounce;
    if (into < -1.2) this.events.push({ type: 'clink', g });
    g.vx = (g.vx - into * nx) * k - into * b * nx;
    g.vy = (g.vy - into * ny) * k - into * b * ny;
    g.vz = (g.vz - into * nz) * k - into * b * nz;
    if (ny > 0.7 && Math.hypot(g.vx, g.vy, g.vz) < 0.7) {
      g.still = true;
      g.vx = g.vy = g.vz = 0;
    }
  }

  /** How thick a cloud is, 0 to 1. */
  static thick(c: Cloud): number {
    const C = GRENADES.cloud;
    return Math.min(1, c.age / C.grow, Math.max(0, (C.life - c.age) / 5));
  }

  /** Smoke hides one of these points from the other. */
  veiled(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const C = GRENADES.cloud;
    for (const c of this.clouds) {
      const k = Grenades.thick(c);
      if (k < 0.5) continue;
      const cy = c.y + C.height * 0.4, dx = bx - ax, dy = by - ay, dz = bz - az, l = dx * dx + dy * dy + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((c.x - ax) * dx + (cy - ay) * dy + (c.z - az) * dz) / l));
      // Flatter than it is wide.
      if (Math.hypot(ax + dx * t - c.x, (ay + dy * t - cy) * 1.3, az + dz * t - c.z) < C.radius * 0.75 * k) return true;
    }
    return false;
  }
}
