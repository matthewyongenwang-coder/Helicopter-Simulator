import { describe, expect, it } from 'vitest';
import { JETS } from '../../src/data/vehicles';
import { FlatEnvironment } from '../../src/sim/environment';
import type { Jet } from '../../src/sim/jet';
import type { Vec3 } from '../../src/sim/math';
import { Simulation } from '../../src/sim/simulation';
import { tap } from './helpers';

const fly = (id: string, speed = 300) => {
  const sim = new Simulation(JETS[id], new FlatEnvironment(), { x: 0, y: 5000, z: 0, heading: 0, airborne: true, speed });
  return { sim, j: sim.body as Jet };
};

/** Peak g and alpha over a 3 s full pull. */
function pull(sim: Simulation, j: Jet) {
  let g = 0, a = 0;
  sim.keyDown('KeyS');
  sim.run(3, () => {
    g = Math.max(g, j.tel.gLoad);
    a = Math.max(a, Math.abs(j.alpha));
  });
  sim.keyUp('KeyS');
  return { g, a };
}

describe('F-22 fly-by-wire toggle (V)', () => {
  it('starts on, and V switches it off and on again', () => {
    const { sim, j } = fly('f22');
    expect(j.fbwOn).toBe(true);
    tap(sim, 'KeyV');
    expect(j.fbwOn).toBe(false);
    tap(sim, 'KeyV');
    expect(j.fbwOn).toBe(true);
  });

  /** Peak nose-up rate the computer commands in the first 0.5 s of a full pull, at a given thrust. */
  function peakCmd(speed: number, fbwOff: boolean, thrust: 'idle' | 'full'): number {
    const { sim, j } = fly('f22', speed);
    if (fbwOff) tap(sim, 'KeyV');
    j.throttle = thrust === 'full' ? 1 : 0.1;
    j.spool = thrust === 'full' ? 1 : 0.12;
    let peak = 0;
    sim.keyDown('KeyS');
    sim.run(0.5, () => {
      peak = Math.max(peak, j.cmd.wx);
    });
    sim.keyUp('KeyS');
    return peak;
  }

  it('with it off the pitch command is never below fly-by-wire on, at any speed or thrust', () => {
    for (const v of [90, 200, 300, 500]) {
      const on = peakCmd(v, false, 'full');
      expect(peakCmd(v, true, 'idle')).toBeGreaterThanOrEqual(on * 0.999);
      expect(peakCmd(v, true, 'full')).toBeGreaterThan(on * 1.04);
    }
  });

  it('more engine thrust means more nose authority with it off, most of all slow', () => {
    const slow = peakCmd(90, true, 'full') / peakCmd(90, true, 'idle');
    const fast = peakCmd(500, true, 'full') / peakCmd(500, true, 'idle');
    expect(slow).toBeGreaterThan(1.2);
    expect(fast).toBeGreaterThan(1);
    expect(slow).toBeGreaterThan(fast);
  });

  it('the advantage over fly-by-wire on shrinks as speed rises', () => {
    const gain = (v: number) => peakCmd(v, true, 'full') / peakCmd(v, false, 'full');
    expect(gain(90)).toBeGreaterThan(gain(300));
    expect(gain(300)).toBeGreaterThan(gain(500));
    expect(gain(500)).toBeGreaterThan(1.04);
    expect(gain(500)).toBeLessThan(1.2);
  });

  /** Peak pitch rate actually achieved in the first 0.8 s of a full pull. */
  function peakRate(speed: number, fbwOff: boolean, thrust: 'idle' | 'full'): number {
    const { sim, j } = fly('f22', speed);
    if (fbwOff) tap(sim, 'KeyV');
    j.throttle = thrust === 'full' ? 1 : 0.1;
    j.spool = thrust === 'full' ? 1 : 0.12;
    let peak = 0;
    sim.keyDown('KeyS');
    sim.run(0.8, () => {
      peak = Math.max(peak, Math.abs(j.omega.x));
    });
    sim.keyUp('KeyS');
    return peak;
  }

  it('slow, pitch authority with it off is lost sooner, and thrust holds some of it', () => {
    const on = peakRate(40, false, 'full');
    const idle = peakRate(40, true, 'idle');
    const full = peakRate(40, true, 'full');
    expect(idle).toBeLessThan(on);
    expect(full).toBeGreaterThan(idle);
    // At cruise speed the loss is gone: fly-by-wire off is no weaker than on.
    expect(peakRate(300, true, 'idle')).toBeGreaterThanOrEqual(peakRate(300, false, 'idle') * 0.999);
  });

  it('over-g does no damage, and the alpha limiter is off', () => {
    const on = fly('f22', 300);
    const a = pull(on.sim, on.j);
    const off = fly('f22', 300);
    tap(off.sim, 'KeyV');
    const b = pull(off.sim, off.j);
    expect(b.a).toBeGreaterThan(a.a);
    expect(off.j.destroyed).toBe(false);
  });

  it('autoland turns it back on', () => {
    const { sim, j } = fly('f22', 220);
    tap(sim, 'KeyV');
    expect(j.fbwOn).toBe(false);
    tap(sim, 'KeyX');
    expect(j.autoland.engaged).toBe(true);
    expect(j.fbwOn).toBe(true);
  });

  it('respawn puts it back on', () => {
    const { sim, j } = fly('f22');
    tap(sim, 'KeyV');
    j.spawn({ x: 0, y: 5000, z: 0, heading: 0, airborne: true, speed: 250 });
    expect(j.fbwOn).toBe(true);
  });

  it('V does nothing in the F-16 and F-35', () => {
    for (const id of ['f16', 'f35']) {
      const { sim, j } = fly(id);
      tap(sim, 'KeyV');
      expect(j.fbwOn).toBe(true);
    }
  });
});

describe('angle-of-attack drag', () => {
  /** Drag coefficient the first time a full pull reaches 15 deg alpha. */
  function cdAt15(data: typeof JETS.f22): { cd: number; a: number } {
    const sim = new Simulation(data, new FlatEnvironment(), { x: 0, y: 5000, z: 0, heading: 0, airborne: true, speed: 250 });
    const j = sim.body as Jet;
    let out = { cd: 0, a: 0 };
    let done = false;
    sim.keyDown('KeyS');
    sim.run(3, () => {
      if (!done && Math.abs(j.alpha) > (15 * Math.PI) / 180) {
        out = { cd: j.cd, a: Math.abs(j.alpha) };
        done = true;
      }
    });
    expect(done).toBe(true);
    return out;
  }

  it('the F-22 has a per-aircraft AoA drag coefficient, the others do not', () => {
    expect(JETS.f22.wing.cdAlpha).toBeGreaterThan(0);
    expect(JETS.f16.wing.cdAlpha).toBeUndefined();
    expect(JETS.f35.wing.cdAlpha).toBeUndefined();
  });

  it('adds cdAlpha x sin^2(alpha) to the F-22 drag', () => {
    const none = cdAt15({ ...JETS.f22, wing: { ...JETS.f22.wing, cdAlpha: 0 } });
    const full = cdAt15(JETS.f22);
    const expected = JETS.f22.wing.cdAlpha! * Math.sin(full.a) ** 2;
    expect(full.cd - none.cd).toBeGreaterThan(expected * 0.8);
    expect(full.cd - none.cd).toBeLessThan(expected * 1.2 + 0.01);
  });
});

describe('aerodynamic alignment with the flight path (all jets)', () => {
  /** Hands off at 250 m/s with the flight path rotated alpha / beta degrees away from the nose. */
  function rates(id: string, alphaDeg: number, betaDeg = 0) {
    const { sim, j } = fly(id, 250);
    sim.run(0.5);
    const V = j.vel.len(), a = (alphaDeg * Math.PI) / 180, b = (betaDeg * Math.PI) / 180;
    const ax = j as unknown as { fwd: Vec3; right: Vec3; up: Vec3 }; // body axes are protected
    j.vel.set(0, 0, 0);
    j.vel.addScaled(ax.fwd, V * Math.cos(a) * Math.cos(b));
    j.vel.addScaled(ax.right, V * Math.sin(b));
    j.vel.addScaled(ax.up, -V * Math.sin(a) * Math.cos(b));
    let wx = 0, wy = 0, wxSigned = 0;
    sim.run(0.4, () => {
      if (Math.abs(j.omega.x) > wx) { wx = Math.abs(j.omega.x); wxSigned = j.omega.x; }
      wy = Math.max(wy, Math.abs(j.omega.y));
    });
    return { pitch: (wx * 180) / Math.PI, pitchSigned: (wxSigned * 180) / Math.PI, yaw: (wy * 180) / Math.PI };
  }

  for (const id of ['f16', 'f22', 'f35']) {
    it(`${id}: the nose swings slowly toward the flight path in pitch`, () => {
      const r = rates(id, 6);
      expect(r.pitchSigned).toBeLessThan(-0.15); // nose-down toward a flight path below the nose
      expect(r.pitch).toBeLessThan(2); // and it is very slow
    });

    it(`${id}: it is weaker as angle of attack grows`, () => {
      const mild = rates(id, 8).pitch;
      const high = rates(id, 24).pitch;
      expect(high).toBeLessThan(mild * 0.5);
      // Past the fade there is nothing left beyond the small background rate.
      expect(rates(id, 28).pitch).toBeLessThan(0.3);
    });

    it(`${id}: the yaw alignment fades with angle of attack too`, () => {
      const level = rates(id, 0, 8).yaw;
      const high = rates(id, 24, 8).yaw;
      expect(level).toBeGreaterThan(0.5);
      expect(high).toBeLessThan(level * 0.5);
    });
  }
});
