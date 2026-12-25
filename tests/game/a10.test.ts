import { describe, expect, it } from 'vitest';
import { airStartSpeed, GROUND, hasAfterburner, JETS } from '../../src/data/vehicles';
import { LOADOUTS } from '../../src/data/weapons';
import { penOn } from '../../src/game/combat';
import { FlatEnvironment } from '../../src/sim/environment';
import type { Jet } from '../../src/sim/jet';
import { Simulation } from '../../src/sim/simulation';

const gun = LOADOUTS.a10.gun!;
/** One of its rounds falling at an angle below level, deg. */
const round = (deg: number) => {
  const a = (deg * Math.PI) / 180;
  return { pen: gun.pen, plunge: gun.plunge, vx: 0, vy: -Math.sin(a) * gun.speed, vz: -Math.cos(a) * gun.speed };
};

function fly(id: string, speed: number): { sim: Simulation; jet: Jet } {
  const sim = new Simulation(JETS[id], new FlatEnvironment(), { x: 0, y: 1500, z: 0, heading: 0, airborne: true, speed });
  return { sim, jet: sim.body as Jet };
}

describe('the A-10', () => {
  it('kills a tank from above but not head on along the ground', () => {
    const tank = GROUND.mbt.armor;
    expect(penOn(round(2), 'mbt')).toBeLessThan(tank.side);
    expect(penOn(round(25), 'mbt')).toBeGreaterThan(tank.front);
    // Aircraft have no roof, and other guns no such trick.
    expect(penOn(round(25), 'attack')).toBe(gun.pen);
    expect(penOn({ ...round(60), plunge: undefined }, 'mbt')).toBe(gun.pen);
  });

  it('has no afterburner and tops out far below a fighter', () => {
    expect(hasAfterburner(JETS.a10)).toBe(false);
    const top = (id: string) => {
      const { sim, jet } = fly(id, airStartSpeed(JETS[id], 230));
      sim.keyDown('Space');
      sim.run(60);
      return jet.tel.airspeed * 3.6;
    };
    const slow = top('a10');
    expect(slow).toBeGreaterThan(620);
    expect(slow).toBeLessThan(JETS.a10.perf.topSpeedKmh * 1.08);
    expect(top('f16')).toBeGreaterThan(slow * 1.6);
  });

  it('turns inside a fighter', () => {
    // Banked over and pulling, at each one's own speed in the air: how wide is half a circle?
    const width = (id: string) => {
      const { sim, jet } = fly(id, airStartSpeed(JETS[id], 230));
      sim.keyDown('KeyD');
      sim.run(6, (s) => {
        if (Math.abs(jet.att.roll) > 1.25) s.keyUp('KeyD');
      });
      sim.keyDown('Space');
      sim.keyDown('KeyS');
      const x0 = jet.pos.x, h0 = jet.att.heading;
      let far = 0, turned = 0, last = h0;
      sim.run(40, () => {
        if (turned > Math.PI) return;
        turned += Math.abs(Math.atan2(Math.sin(jet.att.heading - last), Math.cos(jet.att.heading - last)));
        last = jet.att.heading;
        far = Math.max(far, Math.abs(jet.pos.x - x0));
      });
      return far;
    };
    expect(width('a10')).toBeLessThan(width('f16') * 0.8);
  });
});
