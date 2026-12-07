import { describe, expect, it } from 'vitest';
import { COMPOUNDS, ENEMY, LOADOUTS, PVP } from '../../src/data/weapons';
import { Combat, compoundHealth, type CombatEvent, type CombatInput, type PlayerState } from '../../src/game/combat';
import { compoundsNear, PART_TYPES, type CompoundSite } from '../../src/world/compounds';
import { rng } from '../../src/world/rng';
import { World } from '../../src/world/world';

const world = new World(424242);
// A compound with a SAM site.
const site = compoundsNear(world, 0, 0, 30000).find((s) => s.parts.some((p) => PART_TYPES[p.kind].weapon === 'sam')) as CompoundSite;

/** Hovering `dist` metres south of the compound and `alt` above it, nose to the north. */
function player(dist: number, alt: number): PlayerState {
  return { x: site.x, y: site.y + alt, z: site.z + dist, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, radius: 4, agl: alt, alive: true, fragility: 0.8 };
}

function rayTo(p: PlayerState, x: number, y: number, z: number): CombatInput['ray'] {
  const dx = x - p.x, dy = y - p.y - 3, dz = z - p.z;
  const l = Math.hypot(dx, dy, dz);
  return { ox: p.x, oy: p.y + 3, oz: p.z, dx: dx / l, dy: dy / l, dz: dz / l };
}

function setup(dist: number, alt: number) {
  const hits: number[] = [];
  const combat = new Combat(world, { hit: (a) => hits.push(a) }, rng(7));
  combat.home = { x: site.x + 50000, z: site.z };
  combat.arm('attack');
  return { combat, p: player(dist, alt), hits };
}

function run(combat: Combat, p: PlayerState, seconds: number, input: (t: number) => CombatInput, each?: (e: CombatEvent[]) => void): CombatEvent[] {
  const all: CombatEvent[] = [];
  const dt = 1 / 60;
  for (let t = 0; t < seconds; t += dt) {
    combat.update(dt, p, input(t), true);
    const e = combat.takeEvents();
    all.push(...e);
    each?.(e);
  }
  return all;
}

describe('combat', () => {
  it('finds the compound and aims at what is under the reticle', () => {
    const { combat, p } = setup(900, 120);
    const cmd = site.parts[0];
    run(combat, p, 0.2, () => ({ gun: false, missile: false, flares: false, ray: rayTo(p, cmd.x, cmd.y + 2, cmd.z) }));
    expect(combat.active.some((c) => c.site.id === site.id)).toBe(true);
    expect(combat.aim.compound?.site.id).toBe(site.id);
  });

  it('locks missiles onto parts and destroys the compound', () => {
    const { combat, p } = setup(1600, 160);
    const c = () => combat.compounds.get(site.id);
    let destroyed = false;
    // Keep firing at whatever still stands until the compound falls.
    const events = run(combat, p, 60, (t) => {
      const tgt = c()?.parts.find((q) => !q.dead)?.def ?? site.parts[0];
      if (combat.missilesLeft === 0) combat.missilesLeft = 8;
      return { gun: false, missile: Math.floor(t * 60) % 45 === 0, flares: false, ray: rayTo(p, tgt.x, tgt.y + 1.5, tgt.z) };
    }, (e) => {
      if (e.some((x) => x.type === 'compoundDestroyed')) destroyed = true;
    });
    expect(events.some((e) => e.type === 'locked')).toBe(true);
    expect(events.some((e) => e.type === 'hitConfirm')).toBe(true);
    expect(destroyed).toBe(true);
    expect(c()!.destroyed).toBe(true);
    expect(compoundHealth(c()!)).toBe(0);
    expect(combat.destroyedCount).toBe(1);
  });

  it('a missile hit is decisive: two or three bring a compound down', () => {
    const { combat, p } = setup(1600, 160);
    run(combat, p, 0.1, () => ({ gun: false, missile: false, flares: false, ray: null }));
    const c = combat.compounds.get(site.id)!;
    const m = combat.loadout.missile!;
    let hits = 0;
    // Each missile strikes the biggest building still standing.
    while (!c.destroyed && hits < 10) {
      const q = c.parts.filter((x) => !x.dead).sort((a, b) => b.type.hp - a.type.hp)[0];
      combat.blast(q.cx, q.cy, q.cz, m.damage, m.radius, true);
      run(combat, p, 1.2, () => ({ gun: false, missile: false, flares: false, ray: null }));
      hits++;
    }
    expect(c.destroyed).toBe(true);
    expect(hits).toBeLessThanOrEqual(3);
    // One hit alone is not enough: the compound takes a second.
    expect(hits).toBeGreaterThan(1);
  });

  it('the gun wears a compound down', () => {
    const { combat, p } = setup(700, 80);
    const tgt = site.parts[0];
    run(combat, p, 4, () => ({ gun: true, missile: false, flares: false, ray: rayTo(p, tgt.x, tgt.y + 2, tgt.z) }));
    const c = combat.compounds.get(site.id)!;
    expect(c.hp).toBeLessThan(c.maxHp);
    expect(combat.gunAmmo).toBeLessThan(600);
  });

  it('defends itself: small arms within range, a missile when high enough', () => {
    const { combat, p, hits } = setup(800, 120);
    const events = run(combat, p, 25, () => ({ gun: false, missile: false, flares: false, ray: null }));
    expect(events.some((e) => e.type === 'enemyFire')).toBe(true);
    expect(events.some((e) => e.type === 'missileLaunch' && e.enemy)).toBe(true);
    expect(hits.length).toBeGreaterThan(0);
  });

  it('holds fire beyond its reach', () => {
    const { combat, p, hits } = setup(ENEMY.sam.range + 900, 150);
    const events = run(combat, p, 8, () => ({ gun: false, missile: false, flares: false, ray: null }));
    expect(events.some((e) => e.type === 'enemyFire' || e.type === 'missileLaunch')).toBe(false);
    expect(hits.length).toBe(0);
  });

  it('flares only lower the odds, less so close in', () => {
    const { combat } = setup(2600, 200);
    const flare = { x: 0, y: 100, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 4 };
    const trial = (range: number) => {
      let n = 0;
      for (let i = 0; i < 2000; i++) {
        const m = { target: { kind: 'player' } } as unknown as Parameters<Combat['tryDecoy']>[0];
        Object.assign(m, { x: 0, y: 100, z: range, dx: 0, dy: 0, dz: -1, alive: true, enemy: true });
        if (combat.tryDecoy(m, flare, ENEMY.sam.decoy, 0, 100, 0, 30, 0, 0)) n++;
      }
      return n / 2000;
    };
    const far = trial(1500), near = trial(60);
    expect(far).toBeGreaterThan(0.25);
    expect(far).toBeLessThan(0.6);
    expect(near).toBeLessThan(far * 0.5);
  });

  it('flares pull missiles off the aircraft', () => {
    const { combat, p } = setup(2600, 200);
    let fired = false;
    let decoyed = 0;
    run(combat, p, 20, () => {
      // Keep releasing while a missile is still chasing the aircraft (each salvo only shifts the odds).
      const launch = combat.missiles.some((m) => m.enemy && m.target.kind === 'player' && m.age > 0.8);
      if (launch) fired = true;
      return { gun: false, missile: false, flares: launch, ray: null };
    }, () => {
      for (const m of combat.missiles) if (m.enemy && m.target.kind === 'flare') decoyed++;
    });
    expect(fired).toBe(true);
    expect(decoyed).toBeGreaterThan(0);
    expect(combat.flaresLeft).toBeLessThan(60);
  });

  it('a fallen compound is rebuilt once the aircraft is well away', () => {
    const { combat, p } = setup(1600, 160);
    const idle = () => ({ gun: false, missile: false, flares: false, ray: null });
    run(combat, p, 0.1, idle);
    const c = combat.compounds.get(site.id)!;
    combat.destroyCompound(c);
    combat.takeEvents();
    // Not before its time.
    run(combat, p, COMPOUNDS.respawnTime - 5, idle);
    expect(c.destroyed).toBe(true);
    // Time is up, but the aircraft is overhead: it waits.
    const over = player(200, 150);
    run(combat, over, 10, idle);
    expect(c.destroyed).toBe(true);
    // Fly off and the enemy moves back in, every part standing.
    const events = run(combat, player(COMPOUNDS.respawnClear + 400, 150), 2, idle);
    expect(events.some((e) => e.type === 'compoundRespawned')).toBe(true);
    expect(c.destroyed).toBe(false);
    expect(c.parts.every((q) => !q.dead && q.hp === q.type.hp)).toBe(true);
    expect(compoundHealth(c)).toBe(1);
    // And it can be taken again.
    combat.destroyCompound(c);
    expect(combat.destroyedCount).toBe(2);
  });

  it('the gunship ripples its 24 missiles while the trigger is held', () => {
    const { combat, p } = setup(2500, 200);
    combat.arm('gunship');
    const rack = LOADOUTS.gunship.missile!.rails.length;
    expect(rack).toBe(24);
    expect(combat.missilesLeft).toBe(rack);
    let empties = 0;
    run(combat, p, 8, (t) => ({ gun: false, missile: t < 1 / 60, missileHeld: true, flares: false, ray: null }), (e) => {
      empties += e.filter((x) => x.type === 'empty').length;
    });
    expect(combat.missilesLeft).toBe(0);
    // Holding on an empty rack does not keep sounding the empty tone.
    expect(empties).toBe(0);
  });
});

describe('wrecks from other pilots', () => {
  const idle = (): CombatInput => ({ gun: false, missile: false, flares: false, ray: null });

  it('a part wrecked before this aircraft arrives is already down, with no blast', () => {
    const { combat, p } = setup(900, 120);
    combat.applyRemotePart(site.id, 0);
    const events = run(combat, p, 0.1, idle);
    const c = combat.compounds.get(site.id)!;
    expect(c.parts[0].dead).toBe(true);
    expect(c.parts.slice(1).every((q) => !q.dead)).toBe(true);
    expect(events.some((e) => e.type === 'partDestroyed')).toBe(false);
  });

  it('a compound brought down elsewhere arrives as a ruin and is not credited here', () => {
    const { combat, p } = setup(900, 120);
    combat.applyRemoteCompound(site.id);
    const events = run(combat, p, 0.1, idle);
    expect(combat.compounds.get(site.id)!.destroyed).toBe(true);
    expect(combat.destroyedCount).toBe(0);
    expect(events.some((e) => e.type === 'compoundDestroyed')).toBe(false);
  });

  it('a part wrecked live blows up here, marked remote so it is not sent back', () => {
    const { combat, p } = setup(900, 120);
    run(combat, p, 0.1, idle);
    combat.applyRemotePart(site.id, 1);
    combat.applyRemotePart(site.id, 1);
    const events = combat.takeEvents().filter((e) => e.type === 'partDestroyed');
    expect(events.length).toBe(1);
    expect(events[0].type === 'partDestroyed' && events[0].remote).toBe(true);
    expect(combat.compounds.get(site.id)!.parts[1].dead).toBe(true);
  });

  it('ignores parts that do not exist', () => {
    const { combat, p } = setup(900, 120);
    run(combat, p, 0.1, idle);
    expect(() => combat.applyRemotePart(site.id, 250)).not.toThrow();
    expect(() => combat.applyRemotePart('nowhere', 3)).not.toThrow();
    expect(combat.compounds.get(site.id)!.parts.every((q) => !q.dead)).toBe(true);
  });
});

describe('wrecks from other pilots and rebuilding', () => {
  const idle = (): CombatInput => ({ gun: false, missile: false, flares: false, ray: null });

  it('a compound that fell elsewhere 100 s ago rebuilds about 20 s after this aircraft hears of it', () => {
    const { combat } = setup(900, 120);
    const far = player(5000, 300);
    run(combat, far, 0.1, idle);
    combat.applyRemoteCompound(site.id, 100);
    run(combat, far, 1.2, idle);
    const c = combat.compounds.get(site.id)!;
    expect(c.destroyed).toBe(true);
    expect(c.respawnAt - combat.time).toBeGreaterThan(17);
    expect(c.respawnAt - combat.time).toBeLessThan(21);
  });

  it('the relay forgets wrecks on the same clock the game rebuilds them', async () => {
    const { WRECK_MEMORY } = await import('../../src/net/protocol');
    const { COMPOUNDS } = await import('../../src/data/weapons');
    expect(WRECK_MEMORY).toBe(COMPOUNDS.respawnTime);
  });
});

describe('pilot against pilot', () => {
  // Well away from the compound so only the other pilot is in play.
  function duel() {
    const { combat } = setup(900, 120);
    const p = player(9000, 300);
    const other = { id: 7, x: p.x, y: p.y + 10, z: p.z - 400, vx: 0, vy: 0, vz: 0, radius: 3.5, alive: true, air: false };
    combat.pilots = [other];
    const ray = () => rayTo(p, other.x, other.y + 3, other.z);
    return { combat, p, other, ray };
  }

  it('gunfire hits another pilot and is reported for them, not applied here', () => {
    const { combat, p, other, ray } = duel();
    const hits: number[] = [];
    run(combat, p, 1.5, () => ({ gun: true, missile: false, flares: false, ray: ray() }), () => {
      for (const h of combat.pvpHits) hits.push(h.amount);
      combat.pvpHits.length = 0;
    });
    expect(hits.length).toBeGreaterThan(5);
    expect(hits.every((a) => a > 0 && a <= PVP.maxHit)).toBe(true);
    // A second and a half on target takes a real bite out of them.
    expect(hits.reduce((s, a) => s + a, 0)).toBeGreaterThan(0.3);
    expect(other.alive).toBe(true);
  });

  it('the gun aims anywhere, even straight behind and below', () => {
    for (const [dx, dy, dz] of [[0, -40, 400], [400, -60, 0], [0, -150, 30]]) {
      const { combat, p, other } = duel();
      other.x = p.x + dx; other.y = p.y + dy; other.z = p.z + dz;
      const ray = () => rayTo(p, other.x, other.y + 3, other.z);
      let n = 0;
      run(combat, p, 1.5, () => ({ gun: true, missile: false, flares: false, ray: ray() }), () => {
        n += combat.pvpHits.length;
        combat.pvpHits.length = 0;
      });
      expect(n).toBeGreaterThan(3);
    }
  });

  it('locks on to another pilot and a missile finds them', () => {
    const { combat, p, ray } = duel();
    let fired = false;
    const missileHits: number[] = [];
    run(combat, p, 8, () => {
      const fire = combat.lock.locked && !fired;
      if (fire) fired = true;
      return { gun: false, missile: fire, flares: false, ray: ray() };
    }, () => {
      for (const h of combat.pvpHits) if (h.missile) missileHits.push(h.amount);
      combat.pvpHits.length = 0;
    });
    expect(fired).toBe(true);
    expect(missileHits.length).toBe(1);
    expect(missileHits[0]).toBeGreaterThan(PVP.missileDamage * 0.4);
    // One missile is not a kill on its own.
    expect(missileHits[0]).toBeLessThan(0.5);
  });

  /** One missile at the other pilot, with a wall across its path `dz` metres south of them (+: toward the shooter). */
  function missileThrough(dz: number) {
    const { combat, p, other, ray } = duel();
    let walls = 0;
    const wallZ = other.z + dz;
    {
      combat.solids = {
        // A wall facing the shooter (who is to the south, +z), across the whole sky.
        test(ax, ay, az, bx, by, bz, out) {
          if ((az - wallZ) * (bz - wallZ) > 0 || az === bz) return false;
          const t = (az - wallZ) / (az - bz);
          Object.assign(out, { t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, z: wallZ, nx: 0, ny: 0, nz: Math.sign(az - bz) });
          return true;
        },
        hit() {
          walls++;
        },
      };
    }
    let fired = false;
    const missileHits: number[] = [];
    run(combat, p, 8, () => {
      const fire = combat.lock.locked && !fired;
      if (fire) fired = true;
      return { gun: false, missile: fire, flares: false, ray: ray() };
    }, () => {
      for (const h of combat.pvpHits) if (h.missile) missileHits.push(h.amount);
      combat.pvpHits.length = 0;
    });
    expect(fired).toBe(true);
    return { missileHits, other, walls };
  }

  it('a wall shields a pilot just behind it from the missile, even inside the proximity fuze', () => {
    // 4 m short of the target, well inside the fuze's reach.
    const { missileHits } = missileThrough(4);
    expect(missileHits.length).toBe(0);
  });

  it('a missile that bursts short of a wall does not reach a pilot behind it', () => {
    // The wall 5 m in front of the target. The missile is placed so its next step ends 0.5 m
    // short of the wall: the proximity fuze fires there, with the target 5.5 m away but on
    // the far side of the wall.
    for (const wallGap of [5, 4]) {
      const { combat, p, other, ray } = duel();
      const wallZ = other.z + wallGap;
      combat.solids = {
        test(ax, ay, az, bx, by, bz, out) {
          if ((az - wallZ) * (bz - wallZ) > 0 || az === bz) return false;
          const t = (az - wallZ) / (az - bz);
          Object.assign(out, { t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, z: wallZ, nx: 0, ny: 0, nz: Math.sign(az - bz) });
          return true;
        },
        hit() {},
      };
      let fired = false, placed = false;
      const hits: number[] = [];
      run(combat, p, 4, () => {
        const fire = combat.lock.locked && !fired;
        if (fire) fired = true;
        const m = combat.missiles.find((q) => !q.enemy && q.alive);
        if (m && !placed && m.age > 0.3) {
          placed = true;
          const step = m.speed / 60;
          Object.assign(m, { x: other.x, y: other.y, z: wallZ + 0.5 + step, dx: 0, dy: 0, dz: -1 });
        }
        return { gun: false, missile: fire, flares: false, ray: ray() };
      }, () => {
        for (const h of combat.pvpHits) if (h.missile) hits.push(h.amount);
        combat.pvpHits.length = 0;
      });
      expect(placed, `wall ${wallGap} m short`).toBe(true);
      expect(hits.length, `wall ${wallGap} m short`).toBe(0);
    }
  });

  it('an anti-aircraft round bursting at a wall does not reach an aircraft behind it', () => {
    const { combat, p, other } = duel();
    other.air = true;
    // 5 m short of them: clear of their hull, well inside the round's 4 m burst reach.
    const wallZ = other.z + 5;
    combat.solids = {
      test(ax, ay, az, bx, by, bz, out) {
        if ((az - wallZ) * (bz - wallZ) > 0 || az === bz) return false;
        const t = (az - wallZ) / (az - bz);
        Object.assign(out, { t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, z: wallZ, nx: 0, ny: 0, nz: Math.sign(az - bz) });
        return true;
      },
      hit() {},
    };
    // A 35 mm round with a proximity fuze, flying straight at them, 1 m off their line.
    combat.bullets.push({ x: other.x + 1, y: other.y, z: other.z + 60, vx: 0, vy: 0, vz: -1100, life: 3, owner: 0, damage: 40, splash: 4, tracer: false, nearMissed: true, pen: 20 });
    run(combat, p, 0.3, () => ({ gun: false, missile: false, flares: false, ray: null }));
    expect(combat.pvpHits.length).toBe(0);
  });

  it('an AA burst passes over a shielded aircraft to one in the open within reach', () => {
    const { combat, p, other } = duel();
    other.air = true;
    const wallZ = other.z + 5;
    combat.solids = {
      test(ax, ay, az, bx, by, bz, out) {
        if ((az - wallZ) * (bz - wallZ) > 0 || az === bz) return false;
        const t = (az - wallZ) / (az - bz);
        Object.assign(out, { t, x: ax + (bx - ax) * t, y: ay + (by - ay) * t, z: wallZ, nx: 0, ny: 0, nz: Math.sign(az - bz) });
        return true;
      },
      hit() {},
    };
    // A second aircraft on this side of the wall, 4 m off the round's line: in reach, not touched.
    const open = { id: 8, x: other.x - 3, y: other.y, z: wallZ + 2, vx: 0, vy: 0, vz: 0, radius: 3.5, alive: true, air: true };
    combat.pilots = [other, open];
    combat.bullets.push({ x: other.x + 1, y: other.y, z: other.z + 60, vx: 0, vy: 0, vz: -1100, life: 3, owner: 0, damage: 40, splash: 4, tracer: false, nearMissed: true, pen: 20 });
    const ids: number[] = [];
    run(combat, p, 0.3, () => ({ gun: false, missile: false, flares: false, ray: null }), () => {
      ids.push(...combat.pvpHits.map((h) => h.id));
      combat.pvpHits.length = 0;
    });
    expect(ids).toEqual([8]);
  });

  it('the same round with no wall bursts beside the aircraft', () => {
    const { combat, p, other } = duel();
    other.air = true;
    combat.bullets.push({ x: other.x + 1, y: other.y, z: other.z + 60, vx: 0, vy: 0, vz: -1100, life: 3, owner: 0, damage: 40, splash: 4, tracer: false, nearMissed: true, pen: 20 });
    const hits: number[] = [];
    run(combat, p, 0.3, () => ({ gun: false, missile: false, flares: false, ray: null }), () => {
      hits.push(...combat.pvpHits.map((h) => h.amount));
      combat.pvpHits.length = 0;
    });
    expect(hits.length).toBe(1);
  });

  it('a wall beyond the pilot does not stop the missile reaching them', () => {
    const { missileHits } = missileThrough(-20);
    expect(missileHits.length).toBe(1);
  });

  it('the launch names the pilot it is locked on to, so they get a warning', () => {
    const { combat, p, ray } = duel();
    const launches = run(combat, p, 4, () => ({ gun: false, missile: combat.lock.locked, flares: false, ray: ray() }))
      .filter((e) => e.type === 'missileLaunch');
    expect(launches.length).toBeGreaterThan(0);
    expect(launches[0].type === 'missileLaunch' && launches[0].at).toBe(7);
  });

  it("the target's flares can pull the missile away", () => {
    const { combat, p, other, ray } = duel();
    // Far enough that the missile is still on its way when the flares come.
    other.z = p.z - 2500;
    for (let k = 0; k < 600 && combat.missiles.length === 0; k++) {
      run(combat, p, 1 / 60, () => ({ gun: false, missile: combat.lock.locked, flares: false, ray: ray() }));
    }
    expect(combat.missiles.length).toBe(1);
    // Their flares arrive over a few seconds while the missile is in the air.
    let decoyed = false;
    for (let k = 0; k < 6 && !decoyed; k++) {
      combat.remoteFlare(other.id, other.x + 15, other.y - 5, other.z);
      run(combat, p, 0.75, () => ({ gun: false, missile: false, flares: false, ray: ray() }));
      decoyed = combat.missiles.some((m) => m.target.kind === 'flare');
    }
    expect(decoyed).toBe(true);
  });

  it('a pilot already shot down is not hit again', () => {
    const { combat, p, other, ray } = duel();
    other.alive = false;
    let n = 0;
    run(combat, p, 1, () => ({ gun: true, missile: false, flares: false, ray: ray() }), () => {
      n += combat.pvpHits.length;
      combat.pvpHits.length = 0;
    });
    expect(n).toBe(0);
  });
});
