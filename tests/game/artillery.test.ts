import { describe, expect, it } from 'vitest';
import { LOADOUTS } from '../../src/data/weapons';
import { Combat, compoundHealth, type CombatEvent, type CombatInput, type PlayerState } from '../../src/game/combat';
import { compoundsNear, type CompoundSite } from '../../src/world/compounds';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

const world = new World(424242);
const site = compoundsNear(world, 0, 0, 30000)[0] as CompoundSite;
const A = LOADOUTS.rocket.artillery!;

/** The launcher on dry ground `dist` metres from the compound (the first bearing that is not water). */
function setup(dist: number) {
  const combat = new Combat(world, { hit: () => {} }, rng(3));
  combat.home = { x: site.x + 50000, z: site.z };
  combat.arm('rocket');
  let x = site.x, z = site.z + dist;
  for (let a = 0; a < Math.PI * 2; a += Math.PI / 18) {
    x = site.x + Math.sin(a) * dist;
    z = site.z + Math.cos(a) * dist;
    if (world.height(x, z) > 3) break;
  }
  const p: PlayerState = { x, y: world.height(x, z) + 2, z, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 4, agl: 2, alive: true, fragility: 1 };
  return { combat, p };
}

/** Pod raised 45° toward the target, laid (or not). */
function input(p: PlayerState, laid: boolean): CombatInput {
  const e = Math.SQRT1_2, d = Math.hypot(site.x - p.x, site.z - p.z) || 1;
  const hx = (site.x - p.x) / d, hz = (site.z - p.z) / d;
  return {
    gun: false, missile: false, flares: false,
    ray: { ox: p.x, oy: p.y + 2, oz: p.z, dx: hx, dy: 0, dz: hz },
    barrel: { x: p.x + hx * 3, y: p.y + 3, z: p.z + hz * 3, dx: hx * e, dy: e, dz: hz * e },
    artyLaid: laid,
  };
}

function run(combat: Combat, p: PlayerState, seconds: number, laid = true): CombatEvent[] {
  const all: CombatEvent[] = [];
  for (let t = 0; t < seconds; t += 1 / 60) {
    combat.update(1 / 60, p, input(p, laid), true);
    all.push(...combat.takeEvents());
  }
  return all;
}

describe('rocket artillery', () => {
  it('will not fire inside its minimum range, for either round', () => {
    const { combat, p } = setup(A.rocket.minRange + 3000);
    run(combat, p, 0.1);
    combat.setArtyTarget(p.x + 1, p.z - A.rocket.minRange * 0.6);
    expect(combat.artyCheck('rocket', p.x + 1, p.z - A.rocket.minRange * 0.6).ok).toBe(false);
    expect(combat.fireArty('rocket', 6)).toBe(false);
    // Past the rockets' minimum but inside the heavy missile's.
    const mid = (A.rocket.minRange + A.heavy.minRange) / 2;
    combat.setArtyTarget(p.x, p.z - mid);
    expect(combat.artyCheck('rocket', p.x, p.z - mid).ok).toBe(true);
    expect(combat.fireArty('heavy')).toBe(false);
    expect(combat.artyCheck('rocket', p.x, p.z - A.rocket.maxRange - 500).ok).toBe(false);
    run(combat, p, 2);
    expect(combat.rocketsLeft).toBe(A.rocket.count);
    expect(combat.heavyLeft).toBe(A.heavy.count);
  });

  it('holds fire until the launcher is laid', () => {
    const { combat, p } = setup(5000);
    run(combat, p, 0.1);
    combat.setArtyTarget(site.x, site.z);
    expect(combat.fireArty('rocket', 3)).toBe(true);
    run(combat, p, 3, false);
    expect(combat.rocketsLeft).toBe(A.rocket.count);
    run(combat, p, 3, true);
    expect(combat.rocketsLeft).toBe(A.rocket.count - 3);
  });

  it('a salvo arcs over and lands round the target, and wrecks the compound', () => {
    const { combat, p } = setup(6000);
    run(combat, p, 0.1);
    combat.setArtyTarget(site.x, site.z);
    expect(combat.fireArty('rocket', 6)).toBe(true);
    let peak = 0, heavySent = false;
    const events: CombatEvent[] = [];
    for (let t = 0; t < 70; t += 1 / 60) {
      combat.update(1 / 60, p, input(p, true), true);
      events.push(...combat.takeEvents());
      for (const m of combat.missiles) if (m.arty) peak = Math.max(peak, m.y - p.y);
      // The rockets are down: follow up with the heavy missile.
      if (!heavySent && events.filter((e) => e.type === 'artyImpact').length === 6) heavySent = combat.fireArty('heavy');
    }
    const impacts = events.filter((e): e is Extract<CombatEvent, { type: 'artyImpact' }> => e.type === 'artyImpact');
    expect(impacts.length).toBe(7);
    // High-angle: well above the ground on the way.
    expect(peak).toBeGreaterThan(600);
    for (const e of impacts) expect(Math.hypot(e.x - site.x, e.z - site.z)).toBeLessThan(120);
    const c = combat.compounds.get(site.id);
    expect(c?.destroyed || (c ? compoundHealth(c) : 1) < 0.5).toBe(true);
  });
});
