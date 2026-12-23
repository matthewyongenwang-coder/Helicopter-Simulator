import { describe, expect, it } from 'vitest';
import { SOLDIERS } from '../../src/data/soldiers';
import { FlatEnvironment } from '../../src/sim/environment';
import { FOOT, type Soldier } from '../../src/sim/soldier';
import { Simulation } from '../../src/sim/simulation';
import { SurfaceKind, type SphereContact, type SurfaceHit } from '../../src/sim/types';

/** Flat ground with whatever a test puts on it: a height function, water, a wall across x. */
class Yard extends FlatEnvironment {
  at: (x: number, z: number) => number = () => 0;
  water = false;
  built = false;
  wallX = Infinity;
  override surface(x: number, z: number, y: number, out: SurfaceHit): void {
    const h = this.at(x, z), e = 0.1;
    out.height = h > y + 0.75 && h > 3 ? 0 : h;
    const dx = (this.at(x + e, z) - this.at(x - e, z)) / (2 * e), dz = (this.at(x, z + e) - this.at(x, z - e)) / (2 * e), l = Math.hypot(dx, 1, dz);
    if (this.built) { out.nx = out.nz = 0; out.ny = 1; out.kind = SurfaceKind.Structure; return; }
    out.nx = -dx / l; out.ny = 1 / l; out.nz = -dz / l;
    out.kind = this.water ? SurfaceKind.Water : SurfaceKind.Terrain;
  }
  collide(x: number, _y: number, _z: number, r: number, out: SphereContact): boolean {
    const d = x + r - this.wallX;
    if (d <= 0) return false;
    out.depth = d; out.nx = -1; out.ny = 0; out.nz = 0;
    return true;
  }
}

function man(at: Partial<{ x: number; y: number; z: number; heading: number; airborne: boolean }> = {}) {
  const env = new Yard();
  const sim = new Simulation(SOLDIERS.rifleman, env, { x: 0, y: 0, z: 0, ...at });
  return { sim, env, b: sim.body as Soldier };
}
const move = SOLDIERS.rifleman.move;

describe('a soldier on foot', () => {
  it('stands still until told otherwise', () => {
    const { sim, b } = man();
    sim.run(3);
    expect(b.feet).toBeCloseTo(0, 3);
    expect(b.tel.onGround).toBe(true);
    expect(b.vel.len()).toBeLessThan(0.01);
    expect(b.health).toBe(1);
  });

  it('walks where it looks, slower sideways, back and kneeling', () => {
    const { sim, b } = man();
    b.lookYaw = Math.PI / 2; // east
    sim.keyDown('KeyW');
    sim.run(2);
    expect(b.pos.x).toBeGreaterThan(6);
    expect(Math.abs(b.pos.z)).toBeLessThan(0.05);
    expect(b.vel.len()).toBeCloseTo(move.walk, 1);
    expect(b.steps).toBeGreaterThan(5);
    sim.keyUp('KeyW');
    sim.keyDown('KeyD'); // to the right of east is south
    sim.run(1);
    expect(b.vel.z).toBeGreaterThan(2.5);
    expect(b.vel.len()).toBeLessThan(move.walk);
    sim.keyUp('KeyD');
    sim.keyDown('KeyX');
    sim.keyDown('KeyW');
    sim.run(1);
    expect(b.kneel).toBe(1);
    expect(b.vel.len()).toBeCloseTo(move.kneelSpeed, 1);
    expect(b.height).toBeCloseTo(move.kneelHeight, 3);
  });

  it('sprints until out of breath, then gets it back', () => {
    const { sim, b } = man();
    sim.keyDown('KeyW');
    sim.keyDown('ShiftLeft');
    sim.run(3);
    expect(b.vel.len()).toBeCloseTo(move.sprint, 1);
    sim.run(FOOT.tire - 2);
    expect(b.vel.len()).toBeLessThan(move.sprint - 1);
    sim.keyUp('ShiftLeft');
    sim.run(FOOT.rest + 0.5);
    expect(b.stamina).toBe(1);
  });

  it('jumps over a low wall and no higher', () => {
    const { sim, b } = man();
    sim.keyDown('Space');
    let top = 0;
    sim.run(0.5, () => (top = Math.max(top, b.feet)));
    sim.keyUp('Space');
    sim.run(1);
    expect(top).toBeGreaterThan(0.8);
    expect(top).toBeLessThan(1.2);
    expect(b.tel.onGround).toBe(true);
    expect(b.health).toBe(1);
  });

  it('is hurt by a long fall and killed by a longer one', () => {
    const drop = (h: number) => {
      const { sim, env, b } = man();
      env.at = (x) => (x < 1 ? h : 0);
      b.pos.y = h + b.restHeight;
      b.lookYaw = Math.PI / 2;
      sim.keyDown('KeyW');
      sim.run(4);
      expect(b.pos.x).toBeGreaterThan(1);
      return b;
    };
    expect(drop(2.5).health).toBe(1);
    const hurt = drop(8);
    expect(hurt.health).toBeLessThan(0.7);
    expect(hurt.destroyed).toBe(false);
    expect(drop(18).destroyedReason).toBe('Fell');
  });

  it('walks up stairs and hills but not a cliff', () => {
    const stairs = man();
    stairs.env.built = true;
    stairs.env.at = (x) => Math.min(3, Math.max(0, Math.floor(x / 0.6)) * 0.3);
    stairs.b.lookYaw = Math.PI / 2;
    stairs.sim.keyDown('KeyW');
    stairs.sim.run(4);
    expect(stairs.b.feet).toBeCloseTo(3, 1);
    expect(stairs.b.health).toBe(1);
    const cliff = man();
    cliff.env.at = (x) => Math.max(0, (x - 3) * 2.2);
    cliff.b.lookYaw = Math.PI / 2;
    cliff.sim.keyDown('KeyW');
    cliff.sim.run(5);
    expect(cliff.b.feet).toBeLessThan(1.2);
  });

  it('stops at a wall and slides along it', () => {
    const { sim, env, b } = man();
    env.wallX = 5;
    b.lookYaw = Math.PI / 4; // north-east, into the wall
    sim.keyDown('KeyW');
    sim.keyDown('ShiftLeft');
    sim.run(4);
    expect(b.pos.x).toBeLessThan(5 - move.radius + 0.03);
    expect(b.pos.z).toBeLessThan(-10);
    expect(b.health).toBe(1);
  });

  it('swims: slowly, head above water', () => {
    const { sim, env, b } = man();
    env.water = true;
    sim.keyDown('KeyW');
    sim.run(3);
    expect(b.swimming).toBe(true);
    expect(b.eye).toBeGreaterThan(0.1);
    expect(b.feet).toBeCloseTo(-FOOT.swimDepth, 1);
    expect(b.vel.len()).toBeLessThan(FOOT.swim + 0.1);
    env.water = false;
    sim.run(1);
    expect(b.swimming).toBe(false);
    expect(b.feet).toBeCloseTo(0, 2);
  });

  it('comes down a rope unhurt', () => {
    const { sim, b } = man({ y: 12, airborne: true });
    expect(b.roped).toBe(true);
    sim.run(4);
    expect(b.roped).toBe(false);
    expect(b.tel.onGround).toBe(true);
    expect(b.health).toBe(1);
  });

  it('dies of its wounds and falls where it stood', () => {
    const { sim, b } = man();
    b.takeHit(0.6, 'Shot');
    expect(b.destroyed).toBe(false);
    b.takeHit(0.6, 'Shot by a rifle');
    sim.run(1);
    expect(b.destroyedReason).toBe('Shot by a rifle');
    expect(b.feet).toBeCloseTo(0, 2);
  });
});
