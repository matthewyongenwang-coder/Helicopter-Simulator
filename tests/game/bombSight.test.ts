import { describe, expect, it } from 'vitest';
import { Combat, type CombatEvent, type CombatInput, type PlayerState } from '../../src/game/combat';
import { compoundsNear, PART_TYPES, type CompoundSite } from '../../src/world/compounds';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

const world = new World(424242);
const site = compoundsNear(world, 0, 0, 30000).find((s) => s.parts.some((p) => PART_TYPES[p.kind].weapon === 'sam')) as CompoundSite;

/** Flying north at 200 m/s, level, `alt` metres above the compound's ground. */
function jet(x: number, z: number, alt: number): PlayerState {
  return { x, y: site.y + alt, z, vx: 0, vy: 0, vz: -200, qx: 0, qy: 0, qz: 0, qw: 1, radius: 6, agl: alt, alive: true, fragility: 1 };
}

const idle = (bomb = false): CombatInput => ({ gun: false, missile: false, flares: false, bomb, ray: null });

function setup() {
  const combat = new Combat(world, { hit: () => {} }, rng(3));
  combat.home = { x: site.x + 50000, z: site.z };
  combat.arm('f16');
  return combat;
}

/** Drop one bomb, then run until it goes off. The aircraft is held still so only the bomb moves. */
function dropAndWait(combat: Combat, p: PlayerState): CombatEvent[] {
  const all: CombatEvent[] = [];
  combat.update(1 / 60, p, idle(true), true);
  all.push(...combat.takeEvents());
  const q = { ...p, alive: false };
  for (let t = 0; t < 40 && !all.some((e) => e.type === 'bombHit'); t += 1 / 60) {
    combat.update(1 / 60, q, idle(), true);
    all.push(...combat.takeEvents());
  }
  return all;
}

describe('bomb sight', () => {
  it('marks where a released bomb comes down, and the bomb lands there', () => {
    const combat = setup();
    // Well away from any compound, so the bomb meets nothing but the ground.
    const p = jet(site.x + 3000, site.z + 3000, 600);
    combat.update(1 / 60, p, idle(), true);
    const S = { ...combat.bombSight };
    expect(S.on).toBe(true);
    // Released at 200 m/s from about 600 m it falls about 11 s and carries some 2 km forward.
    expect(S.t).toBeGreaterThan(6);
    expect(S.t).toBeLessThan(16);
    expect(p.z - S.z).toBeGreaterThan(1200);
    expect(Math.abs(S.x - p.x)).toBeLessThan(3);

    const events = dropAndWait(combat, p);
    const hit = events.find((e) => e.type === 'bombHit');
    expect(hit).toBeDefined();
    if (hit?.type !== 'bombHit') return;
    // Lands within a few metres of the mark (the racks sit either side of the centreline).
    expect(Math.hypot(hit.x - S.x, hit.z - S.z)).toBeLessThan(8);
    expect(hit.hit).toBe(false);
  });

  it('is off on the ground, with no bombs left, or in a vehicle without them', () => {
    const combat = setup();
    const low = jet(site.x + 3000, site.z + 3000, 0);
    low.y = combat.surface(low.x, low.z) + 1.5;
    low.vz = -40;
    combat.update(1 / 60, low, idle(), true);
    expect(combat.bombSight.on).toBe(false);

    combat.bombsLeft = 0;
    combat.update(1 / 60, jet(site.x + 3000, site.z + 3000, 600), idle(), true);
    expect(combat.bombSight.on).toBe(false);

    const heli = new Combat(world, { hit: () => {} }, rng(3));
    heli.arm('attack');
    heli.update(1 / 60, jet(site.x + 3000, site.z + 3000, 600), idle(), true);
    expect(heli.bombSight.on).toBe(false);
  });

  it('names the target under the sight and reports the hit', () => {
    const combat = setup();
    const part = site.parts.find((q) => PART_TYPES[q.kind].weapon === 'sam')!;
    // Fly in so the sight sits on the launcher.
    const p = jet(part.x, part.z + 2000, 500);
    for (let k = 0; k < 6; k++) {
      combat.update(1 / 60, p, idle(), true);
      const S = combat.bombSight;
      p.x += part.x - S.x;
      p.z += part.z - S.z;
    }
    combat.update(1 / 60, p, idle(), true);
    expect(combat.bombSight.target).not.toBeNull();
    // A target under the sight makes it a bomb run (the chase camera climbs for it).
    expect(combat.bombSight.run).toBe(true);

    const events = dropAndWait(combat, p);
    const hit = events.find((e) => e.type === 'bombHit');
    expect(hit?.type === 'bombHit' && hit.hit).toBe(true);
    expect(hit?.type === 'bombHit' && hit.kills).toBeGreaterThan(0);
    // The report comes before the compound's own news.
    const iHit = events.findIndex((e) => e.type === 'bombHit');
    const iFell = events.findIndex((e) => e.type === 'compoundDestroyed');
    if (iFell >= 0) expect(iHit).toBeLessThan(iFell);
  });

  it('reports how far a miss fell from the nearest target', () => {
    const combat = setup();
    const part = site.parts[0];
    const p = jet(part.x + 150, part.z + 2000, 500);
    for (let k = 0; k < 6; k++) {
      combat.update(1 / 60, p, idle(), true);
      p.x += part.x + 150 - combat.bombSight.x;
      p.z += part.z - combat.bombSight.z;
    }
    const hit = dropAndWait(combat, p).find((e) => e.type === 'bombHit');
    expect(hit?.type === 'bombHit' && hit.hit).toBe(false);
    expect(hit?.type === 'bombHit' ? hit.miss : null).not.toBeNull();
  });
});
