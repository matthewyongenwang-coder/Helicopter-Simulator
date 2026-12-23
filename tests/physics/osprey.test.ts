import { describe, expect, it } from 'vitest';
import { FORM_RULES, OSPREY_FORMS, OSPREY_HELI, type OspreyForm } from '../../src/data/osprey';
import { VEHICLES, specFor } from '../../src/data/vehicles';
import { FlatEnvironment } from '../../src/sim/environment';
import { GroundVehicle } from '../../src/sim/ground';
import { Helicopter } from '../../src/sim/helicopter';
import type { Environment } from '../../src/sim/types';
import { Jet } from '../../src/sim/jet';
import { RAD } from '../../src/sim/math';
import { Simulation } from '../../src/sim/simulation';
import { runUntil, tap } from './helpers';

const KEY: Record<OspreyForm, string> = { heli: 'Digit1', jet: 'Digit2', ground: 'Digit3' };

function make(alt = 0): Simulation {
  const sim = new Simulation(OSPREY_HELI, new FlatEnvironment(), { x: 0, y: alt, z: 0, heading: 0, airborne: alt > 0 });
  sim.run(1);
  return sim;
}

/** Ask for a shape and wait for it. Returns the seconds it took and the lowest and highest it went meanwhile. */
function change(sim: Simulation, to: OspreyForm, timeout = 20) {
  let lo = Infinity, hi = -Infinity;
  tap(sim, KEY[to]);
  const s = runUntil(sim, () => {
    lo = Math.min(lo, sim.body.pos.y);
    hi = Math.max(hi, sim.body.pos.y);
    return sim.body.destroyed || (sim.shape!.bodyForm === to && !sim.shape!.busy);
  }, timeout);
  return { s, lo, hi };
}

describe('Osprey', () => {
  it('is one vehicle with a spec for each kind it can be', () => {
    expect(VEHICLES.osprey).toBe(OSPREY_HELI);
    expect(specFor('osprey', 'jet')).toBe(OSPREY_FORMS.jet);
    expect(specFor('osprey', 'ground')).toBe(OSPREY_FORMS.ground);
    expect(specFor('medium', 'jet')).toBe(VEHICLES.medium);
  });

  it('stands at the same height in every shape', () => {
    const sim = make();
    const b = sim.shape!.bodies;
    expect(Math.abs(b.jet.restHeight - b.heli.restHeight)).toBeLessThan(0.12);
    expect(Math.abs(b.ground.restHeight - b.heli.restHeight)).toBeLessThan(0.12);
  });

  it('hovers, then becomes a jet without falling, and flies away', () => {
    const sim = make(80);
    expect(sim.body).toBeInstanceOf(Helicopter);
    const c = change(sim, 'jet');
    expect(sim.body).toBeInstanceOf(Jet);
    expect(sim.body.destroyed).toBe(false);
    expect(c.s).toBeLessThan(6);
    expect(c.lo).toBeGreaterThan(60);
    let lo = Infinity;
    sim.run(20, () => { lo = Math.min(lo, sim.body.pos.y); });
    expect(sim.body.destroyed).toBe(false);
    expect(lo).toBeGreaterThan(60);
    expect(sim.body.vel.len()).toBeGreaterThan(150);
    expect(Math.abs(sim.body.att.roll * RAD)).toBeLessThan(5);
  });

  it('comes back from fast flight to a steady hover', () => {
    const sim = make(300);
    change(sim, 'jet');
    sim.run(20);
    const y = sim.body.pos.y;
    const c = change(sim, 'heli', 30);
    expect(sim.body).toBeInstanceOf(Helicopter);
    expect(sim.body.destroyed).toBe(false);
    expect(c.s).toBeLessThan(20);
    expect(c.lo).toBeGreaterThan(y - 80);
    sim.run(12);
    expect(sim.body.destroyed).toBe(false);
    expect(sim.body.vel.len()).toBeLessThan(3);
    expect(Math.abs(sim.body.att.roll * RAD)).toBeLessThan(5);
  });

  it('lands from a low hover, drives, and lifts off again', () => {
    const sim = make(6);
    const c = change(sim, 'ground');
    expect(sim.body).toBeInstanceOf(GroundVehicle);
    expect(sim.body.destroyed).toBe(false);
    expect(sim.body.health).toBe(1);
    expect(c.s).toBeLessThan(15);
    sim.keyDown('KeyW');
    sim.run(10);
    sim.keyUp('KeyW');
    expect(sim.body.vel.len() * 3.6).toBeGreaterThan(70);
    sim.keyDown('Space');
    runUntil(sim, () => sim.body.vel.len() < 1, 15);
    sim.keyUp('Space');
    const back = change(sim, 'heli');
    expect(sim.body).toBeInstanceOf(Helicopter);
    expect(back.s).toBeLessThan(15);
    sim.keyDown('Space');
    sim.run(6);
    sim.keyUp('Space');
    expect(sim.body.destroyed).toBe(false);
    expect(sim.body.pos.y).toBeGreaterThan(8);
  });

  it('changes shape standing still without a jolt', () => {
    const sim = make();
    sim.run(2);
    const y = sim.body.pos.y;
    const down = change(sim, 'ground'), up = change(sim, 'heli');
    expect(sim.body.destroyed).toBe(false);
    for (const c of [down, up]) {
      expect(c.lo).toBeGreaterThan(y - 0.2);
      expect(c.hi).toBeLessThan(y + 0.2);
    }
  });

  it('can be turned round halfway through', () => {
    const sim = make(150);
    tap(sim, KEY.jet);
    sim.run(1);
    const c = change(sim, 'heli', 30);
    expect(c.s).toBeLessThan(20);
    expect(sim.body).toBeInstanceOf(Helicopter);
    expect(sim.body.destroyed).toBe(false);
    expect(c.lo).toBeGreaterThan(110);
  });

  it('refuses the shapes it cannot take, and says why', () => {
    const sim = make();
    tap(sim, KEY.jet);
    expect(sim.shapeAsk?.refused).toMatch(/lift off/i);
    const high = make(100);
    tap(high, KEY.ground);
    expect(high.shapeAsk?.refused).toContain(`${FORM_RULES.groundAgl} m`);
    expect(high.shape!.form).toBe('heli');
  });

  it('carries fuel and damage from one shape to the next', () => {
    const sim = make(100);
    sim.body.takeHit(0.3, 'test');
    const hurt = sim.body.health, fuel = sim.body.fuel;
    change(sim, 'jet');
    expect(sim.body.health).toBeCloseTo(hurt, 3);
    expect(sim.body.fuel).toBeLessThanOrEqual(fuel);
    expect(sim.body.fuel).toBeGreaterThan(fuel - 60);
  });

  it('stays a ground vehicle where the rotors would hit a wall', () => {
    const env: Environment = new FlatEnvironment();
    let wall = 6;
    // A wall along its right side: clear of the hull, inside the rotor's reach until it is moved back.
    env.collide = (x, _y, _z, r, out) => {
      out.depth = x + r - wall;
      out.nx = -1; out.ny = out.nz = 0;
      return out.depth > 0;
    };
    const sim = new Simulation(OSPREY_HELI, new FlatEnvironment(), { x: 0, y: 0, z: 0, heading: 0 });
    sim.run(1);
    change(sim, 'ground');
    Object.assign(sim.shape!, { env });
    expect(sim.shape!.request('heli')).toMatch(/room/);
    expect(sim.shape!.form).toBe('ground');
    wall = 14;
    expect(sim.shape!.request('heli')).toBe(null);
    expect(sim.shape!.form).toBe('heli');
  });
});
