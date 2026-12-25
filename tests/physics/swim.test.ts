import { describe, expect, it } from 'vitest';
import { GROUND } from '../../src/data/vehicles';
import { FlatEnvironment } from '../../src/sim/environment';
import type { GroundVehicle } from '../../src/sim/ground';
import { Simulation } from '../../src/sim/simulation';
import { WorldEnvironment } from '../../src/game/worldEnv';
import { World } from '../../src/world/world';

/** Driving east at a lake whose shore is at x = 40. */
function shore(id: string, depth = 4): { sim: Simulation; car: GroundVehicle } {
  const env = new FlatEnvironment();
  env.waterFromX = 40;
  env.waterDepth = depth;
  const sim = new Simulation(GROUND[id], env, { x: 0, y: 0, z: 0, heading: Math.PI / 2 });
  return { sim, car: sim.body as GroundVehicle };
}

describe('ground vehicles and water', () => {
  it('the LAV-25 drives in, floats level and swims on', () => {
    const { sim, car } = shore('lav');
    sim.keyDown('KeyW');
    sim.run(20);
    expect(car.destroyed).toBe(false);
    expect(car.afloat).toBe(true);
    // No wheel on the bed, the waterline where it should be, near enough level.
    expect(car.wheels.some((w) => w.touching)).toBe(false);
    expect(Math.abs(car.pos.y + GROUND.lav.swim!.line)).toBeLessThan(0.25);
    expect(Math.abs(car.att.pitch)).toBeLessThan(0.15);
    expect(Math.abs(car.att.roll)).toBeLessThan(0.1);
    const kmh = car.tel.groundSpeed * 3.6;
    expect(kmh).toBeGreaterThan(GROUND.lav.swim!.speedKmh * 0.8);
    expect(kmh).toBeLessThan(GROUND.lav.swim!.speedKmh * 1.1);
    // Afloat is not flying: nothing that hunts aircraft looks at it.
    expect(car.tel.onGround).toBe(true);
  });

  it('it turns in the water and comes back ashore', () => {
    const { sim, car } = shore('lav');
    sim.keyDown('KeyW');
    sim.run(16);
    expect(car.afloat).toBe(true);
    sim.keyDown('KeyD');
    let turned = 0, last = car.att.heading;
    for (let i = 0; i < 400 && turned < Math.PI * 0.97; i++) {
      sim.run(0.05);
      turned += Math.atan2(Math.sin(car.att.heading - last), Math.cos(car.att.heading - last));
      last = car.att.heading;
    }
    expect(turned).toBeGreaterThan(Math.PI * 0.95);
    sim.keyUp('KeyD');
    sim.run(30);
    expect(car.pos.x).toBeLessThan(40);
    expect(car.afloat).toBe(false);
    expect(car.wheels.every((w) => w.touching)).toBe(true);
  });

  it('it drifts to a stop with the engine off, and stays up', () => {
    const { sim, car } = shore('lav');
    sim.keyDown('KeyW');
    sim.run(16);
    sim.keyUp('KeyW');
    sim.keyDown('KeyJ');
    sim.keyUp('KeyJ');
    sim.run(20);
    expect(car.tel.groundSpeed).toBeLessThan(0.8);
    expect(car.afloat).toBe(true);
  });

  it.each(Object.keys(GROUND).filter((id) => !GROUND[id].swim))('%s: wades the shallows but drowns in deep water', (id) => {
    const wade = shore(id, 0.6);
    wade.sim.keyDown('KeyW');
    wade.sim.run(12);
    expect(wade.car.destroyed).toBe(false);
    expect(wade.car.pos.x).toBeGreaterThan(60);
    // On the bed, not on the water.
    expect(wade.car.pos.y).toBeLessThan(wade.car.restHeight - 0.4);
    const deep = shore(id);
    deep.sim.keyDown('KeyW');
    deep.sim.run(20);
    expect(deep.car.destroyed).toBe(true);
    expect(deep.car.destroyedReason).toBe('Drowned');
  });
});

describe('the river of the match map', () => {
  const world = new World(1234, 'arena'), arena = world.arena!, env = new WorldEnvironment(world);
  /** On the bank facing the water: heading east (1) or west (−1). */
  const start = (id: string, z: number, dir: 1 | -1 = 1) => {
    const x = arena.riverX(z) - dir * 110;
    return new Simulation(GROUND[id], env, { x, y: Math.max(0, env.ground(x, z)), z, heading: (dir * Math.PI) / 2 });
  };
  it.each(arena.landings.map((z, i): [number, number, 1 | -1][] => [[i, z, 1], [i, z, -1]]).flat())('the LAV-25 crosses at landing %i (z = %i), heading %i', (_, z, dir) => {
    const sim = start('lav', z, dir), car = sim.body as GroundVehicle;
    sim.keyDown('KeyW');
    let swam = false;
    for (let i = 0; i < 160 && dir * (car.pos.x - arena.riverX(z)) < 105; i++) sim.run(0.5, () => (swam ||= car.afloat));
    expect(swam).toBe(true);
    expect(car.destroyed).toBe(false);
    expect(dir * (car.pos.x - arena.riverX(z))).toBeGreaterThan(100);
  });

  it('a tank does not', () => {
    const sim = start('mbt', arena.landings[0]);
    sim.keyDown('KeyW');
    sim.run(40);
    expect((sim.body as GroundVehicle).destroyedReason).toBe('Drowned');
  });
});
