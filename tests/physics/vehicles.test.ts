import { describe, expect, it } from 'vitest';
import { airStartSpeed, GROUND, hasAfterburner, JETS } from '../../src/data/vehicles';
import { FlatEnvironment } from '../../src/sim/environment';
import type { GroundVehicle } from '../../src/sim/ground';
import type { Jet } from '../../src/sim/jet';
import { RAD } from '../../src/sim/math';
import { Simulation } from '../../src/sim/simulation';

const kmh = (v: number) => v * 3.6;

const RAD_TO_DEG = 180 / Math.PI;

describe('ground vehicles', () => {
  for (const id of Object.keys(GROUND)) {
    it(`${id}: settles on its wheels, drives to about its top speed and turns`, () => {
      const env = new FlatEnvironment();
      const sim = new Simulation(GROUND[id], env, { x: 0, y: 0, z: 0, heading: 0 });
      const v = sim.body as GroundVehicle;
      sim.run(2);
      expect(v.tel.onGround).toBe(true);
      expect(Math.abs(v.att.pitch * RAD)).toBeLessThan(3);
      const rest = v.pos.y;
      sim.keyDown('KeyW');
      sim.run(40);
      const top = GROUND[id].perf.topSpeedKmh;
      expect(kmh(v.vel.len())).toBeGreaterThan(top * 0.75);
      expect(kmh(v.vel.len())).toBeLessThan(top * 1.1);
      expect(Math.abs(v.pos.y - rest)).toBeLessThan(0.3);
      // Steer right: the heading swings clockwise.
      const h0 = v.att.heading;
      sim.keyDown('KeyD');
      sim.run(3);
      sim.keyUp('KeyD');
      sim.keyUp('KeyW');
      const dh = ((v.att.heading - h0) * RAD + 540) % 360 - 180;
      expect(dh).toBeGreaterThan(15);
      expect(Math.abs(v.att.roll * RAD)).toBeLessThan(25);
      sim.keyDown('Space');
      sim.run(10);
      expect(v.vel.len()).toBeLessThan(1);
    });
  }

  it('a tank pivots on the spot', () => {
    const sim = new Simulation(GROUND.mbt, new FlatEnvironment(), { x: 0, y: 0, z: 0, heading: 0 });
    const v = sim.body as GroundVehicle;
    sim.run(1);
    sim.keyDown('KeyA');
    sim.run(4);
    expect(Math.hypot(v.pos.x, v.pos.z)).toBeLessThan(2);
    expect(Math.abs(((v.att.heading * RAD + 540) % 360) - 180)).toBeGreaterThan(30);
  });

  it('the turret follows the aim at its traverse rate', () => {
    const sim = new Simulation(GROUND.mbt, new FlatEnvironment(), { x: 0, y: 0, z: 0, heading: 0 });
    const v = sim.body as GroundVehicle;
    sim.run(1);
    v.aimDir = new (v.pos.constructor as any)(1, 0, 0); // due east, 90° right
    sim.run(1);
    expect(v.turretYaw * RAD).toBeGreaterThan(30);
    expect(v.turretYaw * RAD).toBeLessThan(50);
    sim.run(3);
    expect(Math.abs(v.turretYaw * RAD - 90)).toBeLessThan(2);
  });
});

describe('jets', () => {
  for (const id of Object.keys(JETS).filter((k) => !JETS[k].gunship)) {
    it(`${id}: holds its line hands off, climbs on the stick, goes faster in afterburner`, () => {
      const env = new FlatEnvironment();
      const sim = new Simulation(JETS[id], env, { x: 0, y: 3000, z: 0, heading: 0, airborne: true, speed: airStartSpeed(JETS[id], 230) });
      const j = sim.body as Jet;
      sim.run(5);
      expect(j.destroyed).toBe(false);
      expect(Math.abs(j.pos.y - 3000)).toBeLessThan(250);
      const y0 = j.pos.y;
      sim.keyDown('KeyS');
      sim.run(2);
      sim.keyUp('KeyS');
      sim.run(3);
      expect(j.pos.y).toBeGreaterThan(y0 + 100);
      expect(j.tel.gLoad).toBeLessThan(JETS[id].handling.gLimit + 1.5);
      // Level out and light the afterburner.
      sim.keyDown('KeyW');
      sim.run(4, (s) => {
        if (j.att.pitch * RAD < 1) s.keyUp('KeyW');
      });
      sim.keyUp('KeyW');
      sim.keyDown('Space');
      sim.run(20);
      // Some have no afterburner: full dry power accelerates them, more slowly.
      expect(j.afterburner).toBe(hasAfterburner(JETS[id]));
      expect(j.tel.airspeed).toBeGreaterThan(hasAfterburner(JETS[id]) ? 260 : airStartSpeed(JETS[id], 230) + 8);
    });

    it(`${id}: takes off from a runway`, () => {
      const sim = new Simulation(JETS[id], new FlatEnvironment(), { x: 0, y: 0, z: 0, heading: 0 });
      const j = sim.body as Jet;
      sim.run(1);
      expect(j.tel.onGround).toBe(true);
      sim.keyDown('KeyB'); // release the parking brake
      sim.keyUp('KeyB');
      sim.keyDown('Space');
      let rotated = false;
      sim.run(60, (s) => {
        if (!rotated && j.tel.airspeed * 3.6 > JETS[id].handling.rotateKmh) {
          rotated = true;
          s.keyDown('KeyS');
        }
        if (rotated && j.att.pitch * 57.3 > 12) s.keyUp('KeyS');
      });
      expect(j.destroyed).toBe(false);
      expect(j.pos.y).toBeGreaterThan(150);
    });
  }

  for (const id of Object.keys(JETS).filter((k) => !JETS[k].gunship)) {
    // Fighters loop; a heavy bomber is not cleared for it (2.5 g).
    it.skipIf(!!JETS[id].handling.heavy)(`${id}: a full pull from cruise comes all the way round a loop without stalling`, () => {
      const sim = new Simulation(JETS[id], new FlatEnvironment(), { x: 0, y: 1500, z: 0, heading: 0, airborne: true, speed: airStartSpeed(JETS[id], 230) });
      const j = sim.body as Jet;
      sim.run(1);
      sim.keyDown('KeyS');
      let turned = 0, minV = Infinity;
      sim.run(35, () => {
        if (turned >= 2 * Math.PI) return;
        turned += j.omega.x / 120;
        minV = Math.min(minV, j.tel.airspeed);
      });
      expect(j.destroyed).toBe(false);
      expect(turned).toBeGreaterThan(2 * Math.PI);
      expect(minV).toBeGreaterThan(60);
    });

    it(`${id}: autoland flies round to the runway, lands and stops on the centre line`, () => {
      // Starting abeam the far end, heading the wrong way: it has to go out to the fix and turn in.
      const sim = new Simulation(JETS[id], new FlatEnvironment(), { x: 2000, z: -1000, y: 400, heading: 0, airborne: true, speed: airStartSpeed(JETS[id], 230) });
      const j = sim.body as Jet;
      sim.run(1);
      sim.keyDown('KeyX');
      sim.tick();
      sim.keyUp('KeyX');
      expect(j.autoland.phase).toBe('searching');
      j.autoland.runway = { x: 0, y: 0, z: 0, heading: 0.3, grade: 0, length: 1300 };
      sim.run(400);
      expect(j.destroyed).toBe(false);
      expect(j.health).toBeGreaterThan(0.95);
      expect(j.autoland.engaged).toBe(false);
      expect(j.tel.onGround).toBe(true);
      expect(j.tel.airspeed).toBeLessThan(2);
      const along = j.pos.x * Math.sin(0.3) - j.pos.z * Math.cos(0.3), across = j.pos.x * Math.cos(0.3) + j.pos.z * Math.sin(0.3);
      expect(Math.abs(along)).toBeLessThan(650);
      expect(Math.abs(across)).toBeLessThan(5);
    });

    it(`${id}: autoland lined up on final goes straight in, without turning away`, () => {
      // 3 km out on the extended centre line, a little fast and high: no circuit, no descending turn.
      const sim = new Simulation(JETS[id], new FlatEnvironment(), { x: 0, z: 3500, y: 220, heading: 0, airborne: true, speed: 130 });
      const j = sim.body as Jet;
      sim.run(0.5);
      sim.keyDown('KeyX');
      sim.tick();
      sim.keyUp('KeyX');
      j.autoland.runway = { x: 0, y: 0, z: 0, heading: 0, grade: 0, length: 1300 };
      let maxOff = 0;
      const phases = new Set<string>();
      sim.run(60, () => {
        if (j.autoland.engaged) phases.add(j.autoland.phase);
        maxOff = Math.max(maxOff, Math.abs(Math.atan2(Math.sin(j.att.heading), Math.cos(j.att.heading))));
      });
      expect([...phases].every((p) => p === 'final' || p === 'flare' || p === 'rollout')).toBe(true);
      expect(j.destroyed).toBe(false);
      expect(j.autoland.engaged).toBe(false);
      expect(j.tel.onGround).toBe(true);
      expect(j.tel.airspeed).toBeLessThan(2);
      expect(maxOff * RAD).toBeLessThan(5);
      expect(Math.abs(j.pos.z)).toBeLessThan(650);
      expect(Math.abs(j.pos.x)).toBeLessThan(5);
    });

    it(`${id}: no flare assist: a hands-off descent into the runway is not eased out`, () => {
      const sim = new Simulation(JETS[id], new FlatEnvironment(), { x: 0, y: 60, z: 0, heading: 0, airborne: true, speed: 100 });
      const j = sim.body as Jet;
      sim.keyDown('KeyU');
      sim.tick();
      sim.keyUp('KeyU');
      sim.keyDown('ShiftLeft');
      sim.run(0.8);
      sim.keyUp('ShiftLeft');
      sim.keyDown('KeyW');
      sim.run(0.15);
      sim.keyUp('KeyW');
      let touch = -1;
      sim.run(30, () => {
        if (j.tel.onGround && touch < 0) touch = j.tel.lastImpact;
      });
      expect(touch).toBeGreaterThan(JETS[id].damage.hardLanding);
    });

    // A heavy rotates slowly on its tandem gear; its tail clearance is not what this checks.
    it.skipIf(!!JETS[id].handling.heavy)(`${id}: no rotation limit or tail-strike protection: a held full pull at rotate speed scrapes the tail`, () => {
      const sim = new Simulation(JETS[id], new FlatEnvironment(), { x: 0, y: 0, z: 0, heading: 0 });
      const j = sim.body as Jet;
      sim.run(1);
      sim.keyDown('KeyB'); // release the parking brake
      sim.keyUp('KeyB');
      sim.keyDown('Space');
      let rotated = false, peakRate = 0, maxPitch = 0, minHealth = 1;
      sim.run(30, (s) => {
        if (!rotated && j.tel.airspeed * 3.6 > JETS[id].handling.rotateKmh) {
          rotated = true;
          s.keyDown('KeyS');
        }
        if (rotated && j.tel.onGround) {
          peakRate = Math.max(peakRate, Math.abs(j.omega.x) * RAD_TO_DEG);
          maxPitch = Math.max(maxPitch, j.att.pitch * RAD_TO_DEG);
        }
        minHealth = Math.min(minHealth, j.health);
      });
      expect(peakRate).toBeGreaterThan(16); // the old ground limit was 8 deg/s
      expect(maxPitch).toBeGreaterThan(15); // the old tail limit was 12 deg
      expect(minHealth).toBeLessThan(1); // the tail scraped
      expect(j.destroyed).toBe(false); // but a scrape dents the jet, it does not wreck it
    });
  }

  it('any stick input hands the jet back from autoland', () => {
    const sim = new Simulation(JETS.f16, new FlatEnvironment(), { x: 0, y: 1500, z: 0, heading: 0, airborne: true, speed: 230 });
    const j = sim.body as Jet;
    sim.keyDown('KeyX');
    sim.tick();
    sim.keyUp('KeyX');
    j.autoland.runway = { x: 0, y: 0, z: -30000, heading: 0, grade: 0, length: 1700 };
    sim.run(2);
    expect(j.autohover.active).toBe(true);
    sim.keyDown('KeyA');
    sim.tick();
    sim.keyUp('KeyA');
    expect(j.autoland.engaged).toBe(false);
  });
});
