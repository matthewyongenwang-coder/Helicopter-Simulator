import { describe, expect, it } from 'vitest';
import type { Action } from '../../src/data/controls';
import { drawingRatio, GRAPHICS, initialQuality, presetFor } from '../../src/data/graphics';
import { flies, MAIN_MAX, touchButtons, touchLayout, type Rect } from '../../src/data/touch';
import { isAdminVehicle, kindOf, VEHICLE_ORDER, VEHICLES } from '../../src/data/vehicles';
import { LOADOUTS } from '../../src/data/weapons';
import { screenUp, Tilt, TILT, tiltStick } from '../../src/game/tilt';
import { ActionState } from '../../src/sim/controls';
import { FlatEnvironment } from '../../src/sim/environment';
import { RAD } from '../../src/sim/math';
import { Simulation } from '../../src/sim/simulation';
import { noTouch } from '../../src/sim/touchInput';
import { neutralInput } from '../../src/sim/types';
import { Fingers, STICK } from '../../src/ui/fingers';
import { inHover, onGround, runUntil } from '../physics/helpers';

describe('touch beside the keys', () => {
  it('fills the axes in between, and gives way to a key', () => {
    const a = new ActionState(), out = neutralInput();
    a.touch = { ...noTouch(), pitch: 0.4, roll: -0.25, collective: 1 };
    a.readAxes(out);
    expect([out.pitch, out.roll, out.yaw, out.collective]).toEqual([0.4, -0.25, 0, 1]);
    a.keyDown('KeyS');
    a.readAxes(out);
    expect(out.pitch).toBe(-1);
    a.keyUp('KeyS');
    a.touch.held.add('fireGun');
    expect(a.isHeld('fireGun')).toBe(true);
    a.touch = null;
    a.readAxes(out);
    expect([out.pitch, out.roll, out.collective, a.isHeld('fireGun')]).toEqual([0, 0, 0, false]);
  });
});

describe('fingers', () => {
  const fire = { press: 'fireGun' as Action, aims: true };

  it('keeps both sticks, a button and the view apart, each with its own finger', () => {
    const f = new Fingers();
    f.down(1, 'stick', 100, 300);
    f.down(2, 'lever', 700, 300, { x: 700, y: 300 });
    f.down(3, fire, 600, 320);
    f.down(4, 'look', 400, 100);
    expect(f.move(1, 100, 300 - STICK.reach)).toBeNull();
    expect(f.move(2, 700, 300 + STICK.reach)).toBeNull();
    expect(f.move(4, 410, 95)).toEqual({ dx: 10, dy: -5 });
    // Dragging from the fire button aims as well.
    expect(f.move(3, 603, 320)).toEqual({ dx: 3, dy: 0 });
    expect(f.axes()).toEqual({ x: 0, y: 1 });
    expect(f.leverAxes()).toEqual({ x: 0, y: -1 });
    f.up(1);
    expect([f.axes().y, f.leverAxes().y, f.held.has('fireGun'), f.looking]).toEqual([0, -1, true, true]);
    f.up(3);
    expect(f.held.size).toBe(0);
  });

  it('leaves nothing held when a finger goes or all are taken away', () => {
    const f = new Fingers();
    f.down(1, 'stick', 0, 0);
    // A second finger does not steal the stick, and its lift does not let go of it.
    expect(f.down(2, 'stick', 50, 50)).toBe(false);
    f.up(2);
    f.move(1, 40, 0);
    expect(f.axes().x).toBeGreaterThan(0.7);
    // Two fingers on one button: held until both are up.
    f.down(5, fire, 0, 0);
    f.down(6, fire, 0, 0);
    f.up(5);
    expect(f.held.has('fireGun')).toBe(true);
    f.up(6);
    expect(f.held.has('fireGun')).toBe(false);
    f.down(7, fire, 0, 0);
    f.clear();
    expect([f.axes(), f.held.size, f.looking]).toEqual([{ x: 0, y: 0 }, 0, false]);
    // The lifts that come after change nothing.
    f.up(1);
    f.up(7);
    expect(f.held.size).toBe(0);
  });

  it('has a still middle, never passes the rim, and climbs without turning', () => {
    const f = new Fingers();
    f.down(1, 'stick', 0, 0);
    f.move(1, STICK.reach * STICK.dead * 0.9, 0);
    expect(f.axes()).toEqual({ x: 0, y: 0 });
    f.move(1, 500, -500);
    expect(Math.hypot(f.axes().x, f.axes().y)).toBeCloseTo(1);
    f.down(2, 'lever', 0, 0, { x: 0, y: 0 });
    f.move(2, 12, -48);
    expect(f.leverAxes().x).toBe(0);
    expect(f.leverAxes().y).toBeGreaterThan(0.9);
  });
});

describe('touch buttons', () => {
  const scene = (id: string, drone = false) => ({ kind: kindOf(VEHICLES[id]), loadout: LOADOUTS[id], drone, fbw: id === 'f22', shapes: false, chat: true });
  const ids = VEHICLE_ORDER.filter((id) => LOADOUTS[id]);

  it('puts every weapon and action of everything one can be on the screen, once', () => {
    expect(ids.length).toBeGreaterThan(20);
    for (const id of ids) {
      const s = scene(id), L = s.loadout, { main, more } = touchButtons(s), all = [...main, ...more].map((b) => b.action);
      expect(new Set(all).size, id).toBe(all.length);
      expect(main.length, id).toBeLessThanOrEqual(flies(s) ? MAIN_MAX.air : MAIN_MAX.ground);
      const need: Action[] = ['cameraNext', 'nightVision', 'toggleControls', 'chat', 'respawn'];
      if (L.gun || L.cannon || L.battery || L.arms) need.push('fireGun');
      if (L.missile || L.battery || L.grenades?.[0]) need.push(L.missile?.guidance === 'drone' ? 'fireGun' : 'fireMissile');
      if (L.cannon && L.gun) need.push('fireMissile');
      if (L.bombs) need.push('dropBomb');
      if (L.flares > 0 || L.grenades?.[1]) need.push('flares');
      if ((L.bombs?.length ?? 0) > 1 || L.battery || (L.cannon?.shells.length ?? 0) > 1 || L.arms) need.push('switchAmmo');
      if (L.artillery) need.push('toggleMap');
      if (s.kind === 'jet') need.push('gearToggle', 'airbrake', 'autohoverToggle', 'wheelBrake', 'engineToggle');
      if (s.kind === 'heli') need.push('autohoverToggle', 'engineToggle', 'landingLight');
      if (s.kind === 'ground') need.push('collectiveUp');
      if (s.kind === 'foot') need.push('collectiveUp', 'autohoverToggle', 'yawLeft');
      for (const a of need) expect(all, `${id} ${a}`).toContain(a);
      // What shoots is never hidden under More.
      const shoots = main.map((b) => b.action);
      for (const a of ['fireGun', 'fireMissile', 'dropBomb'] as Action[]) if (all.includes(a)) expect(shoots, id).toContain(a);
    }
  });

  it('flies a drone with its own two', () => {
    const drone = ids.find((id) => LOADOUTS[id].missile?.guidance === 'drone')!;
    expect(touchButtons(scene(drone, true)).main.map((b) => b.label)).toEqual(['Set off', 'Give up']);
    expect(flies(scene(drone, true))).toBe(true);
    expect(flies(scene(drone))).toBe(false);
  });
});

describe('touch layout', () => {
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  const notch = { top: 0, right: 59, bottom: 21, left: 59 };
  const upright = { top: 59, right: 0, bottom: 34, left: 0 };
  /** What is left of the screen once the browser has its bars, for small and large phones and tablets, both ways round. */
  const screens: [string, number, number, typeof none][] = [
    ['iPhone SE sideways', 667, 325, none], ['iPhone SE upright', 375, 553, none],
    ['iPhone sideways', 844, 340, notch], ['iPhone upright', 390, 664, none], ['iPhone from the home screen, upright', 390, 844, upright],
    ['iPhone from the home screen, sideways', 844, 390, notch], ['iPhone Pro Max sideways', 932, 370, notch],
    ['small Android sideways', 640, 300, none], ['small Android upright', 360, 560, none], ['Android whole screen', 915, 412, { ...none, left: 32 }],
    ['iPad sideways', 1180, 746, none], ['iPad upright', 820, 1106, none], ['iPad mini upright', 744, 1059, none],
  ];
  const apart = (a: Rect, b: Rect) => a.x + a.w <= b.x + 0.01 || b.x + b.w <= a.x + 0.01 || a.y + a.h <= b.y + 0.01 || b.y + b.h <= a.y + 0.01;

  for (const [name, W, H, inset] of screens) for (const air of [true, false]) {
    it(`${name}, ${air ? 'flying' : 'on the ground'}: nothing overlaps, hides or is too small`, () => {
      const l = touchLayout(W, H, inset, air);
      expect(l.slots.length).toBe(air ? MAIN_MAX.air : MAIN_MAX.ground);
      const press: [string, Rect][] = [['stick', l.stick], ['pause', l.pause], ['more', l.more], ['map', l.map], ...l.slots.map((r, i): [string, Rect] => [`button ${i}`, r])];
      if (l.lever) press.push(['lever', l.lever]);
      for (const [n, r] of press) {
        expect(r.w, n).toBeGreaterThanOrEqual(44);
        expect(r.h, n).toBeGreaterThanOrEqual(44);
        expect(r.x, n).toBeGreaterThanOrEqual(inset.left);
        expect(r.y, n).toBeGreaterThanOrEqual(inset.top);
        expect(r.x + r.w, n).toBeLessThanOrEqual(W - inset.right);
        expect(r.y + r.h, n).toBeLessThanOrEqual(H - inset.bottom);
      }
      const all: [string, Rect][] = [...press, ['read-out', l.readout], ['prompt', l.prompt], ['words', l.words]];
      all.forEach(([n, a], i) => all.slice(i + 1).forEach(([m, b]) => expect(apart(a, b), `${n} and ${m}`).toBe(true)));
      // The joystick's own ground takes nobody else's.
      for (const [n, r] of press) if (n !== 'stick') expect(apart(l.stickZone, r), `joystick ground and ${n}`).toBe(true);
    });
  }
});

describe('tilt', () => {
  /** What a browser reports for a device turned `turned`, held `back`° back from flat, rolled `right`° clockwise. */
  const held = (turned: number, back: number, right: number): [number, number] => {
    // "Up" in the screen's axes, back to the device's own, then to its angles.
    const b = back / RAD, r = right / RAD, x = -Math.sin(r), y = Math.cos(r) * Math.sin(b), z = Math.cos(r) * Math.cos(b), t = turned / RAD;
    const dx = x * Math.cos(t) + y * Math.sin(t), dy = -x * Math.sin(t) + y * Math.cos(t);
    return [Math.atan2(dy, Math.hypot(dx, z)) * RAD, Math.atan2(-dx, z) * RAD];
  };
  const start = (turned: number, back: number) => {
    const t = new Tilt();
    let now = 0;
    const go = (b: number, r: number, s: number) => {
      for (let i = 0; i < s * 60; i++) t.sample(...held(turned, b, r), turned, (now += 1 / 60));
      return t.read(now)!;
    };
    go(back, 0, 1);
    return { t, go, now: () => now };
  };

  it('finds "up" the same whichever way the screen is turned', () => {
    for (const turned of [0, 90, 180, 270]) {
      const up = screenUp(...held(turned, 40, 0), turned);
      expect(up[0]).toBeCloseTo(0, 5);
      expect(up[1]).toBeCloseTo(Math.sin(40 / RAD), 5);
      expect(up[2]).toBeCloseTo(Math.cos(40 / RAD), 5);
    }
    // A phone turned a quarter to the left reports its own right edge as up when held upright.
    expect(screenUp(0, -90, 90)[1]).toBeCloseTo(1, 5);
    expect(screenUp(0, 90, 270)[1]).toBeCloseTo(1, 5);
  });

  it('steers the same way in both landscapes, from however it was held', () => {
    for (const turned of [0, 90, 270]) for (const back of [15, 45, 80]) {
      const { go } = start(turned, back);
      expect(go(back, 0, 1)).toEqual({ roll: 0, pitch: 0 });
      const right = go(back, 15, 1);
      expect(right.roll, `${turned} ${back}`).toBeGreaterThan(0.4);
      expect(Math.abs(right.pitch)).toBeLessThan(0.1);
      expect(go(back, -15, 1).roll).toBeLessThan(-0.4);
      // Tipped away from the player: nose down.
      expect(go(back - 14, 0, 1).pitch).toBeGreaterThan(0.5);
      expect(go(back + 14, 0, 1).pitch).toBeLessThan(-0.5);
      expect(go(back, 60, 1).roll).toBe(1);
    }
  });

  it('takes no notice of a shaking hand, and starts afresh from Level or a turn of the screen', () => {
    const { t, go, now } = start(90, 40);
    for (let i = 0; i < 120; i++) expect(go(40 + (i % 2 ? 5 : -5), i % 3 ? 4 : -6, 1 / 60)).toEqual({ roll: 0, pitch: 0 });
    expect(go(70, 0, 1).pitch).toBeLessThan(-0.9);
    t.centre(now());
    expect(go(70, 0, 1)).toEqual({ roll: 0, pitch: 0 });
    expect(go(56, 0, 1).pitch).toBeGreaterThan(0.5);
    t.sample(...held(270, 30, 0), 270, now() + 0.02);
    expect(t.read(now() + 0.02)).toEqual({ roll: 0, pitch: 0 });
    // Without readings the joystick comes back.
    expect(t.read(now() + 0.02 + TILT.stale + 0.1)).toBeNull();
    t.sample(null, null, 0, now() + 5);
    expect(t.live(now() + 5)).toBe(false);
  });

  it('leans a helicopter as far as the phone, holds it there, and levels it again', () => {
    for (const id of VEHICLE_ORDER.filter((i) => kindOf(VEHICLES[i]) === 'heli' && !isAdminVehicle(i))) for (const hover of [true, false]) {
      const { sim, heli } = inHover(id, 400);
      if (hover) heli.autohover.toggle();
      sim.actions.touch = noTouch();
      const fly = (roll: number, pitch: number, s: number) => {
        let lo = Infinity, hi = -Infinity;
        for (let i = 0; i < s * 60; i++) {
          Object.assign(sim.actions.touch!, tiltStick({ roll, pitch }, heli.att, false));
          sim.advance(1 / 60);
          if (i > (s - 1) * 60) {
            lo = Math.min(lo, heli.att.roll * RAD);
            hi = Math.max(hi, heli.att.roll * RAD);
          }
        }
        return { lo, hi };
      };
      const r = fly(0.5, 0, 4);
      // About half of the full lean, and steady.
      expect(r.lo, `${id} ${hover}`).toBeGreaterThan(TILT.lean * 0.5 - 7);
      expect(r.hi, `${id} ${hover}`).toBeLessThan(TILT.lean * 0.5 + 7);
      expect(r.hi - r.lo, `${id} ${hover}`).toBeLessThan(3);
      fly(0, 0.5, 4);
      expect(heli.att.pitch * RAD, `${id} ${hover}`).toBeLessThan(-10);
      // Still leaning forward a moment after letting go would be a rocking, not a levelling.
      fly(0, 0, 8);
      expect(Math.abs(heli.att.roll * RAD), `${id} ${hover}`).toBeLessThan(hover ? 9 : 4);
      expect(heli.destroyed).toBe(false);
      if (hover) expect(heli.vel.len(), id).toBeLessThan(6);
    }
  });
});

describe('a jet by tilt', () => {
  it('banks as far as it is tilted, turns when pulled, and comes back to level wings', () => {
    for (const id of VEHICLE_ORDER.filter((i) => kindOf(VEHICLES[i]) === 'jet')) {
      const heavy = id === 'b52' || id === 'ac130';
      const sim = new Simulation(VEHICLES[id], new FlatEnvironment(), { x: 0, y: 4000, z: 0, heading: 0, airborne: true, speed: heavy ? 130 : 220 }), b = sim.body;
      sim.actions.touch = noTouch();
      const fly = (roll: number, pitch: number, s: number) => {
        for (let i = 0; i < s * 60; i++) {
          Object.assign(sim.actions.touch!, tiltStick({ roll, pitch }, b.att, true));
          sim.advance(1 / 60);
        }
        return b.att.roll * RAD;
      };
      expect(Math.abs(fly(0.6, 0, heavy ? 12 : 5) - TILT.bank * 0.6), id).toBeLessThan(12);
      const h = b.att.heading * RAD;
      fly(0.6, -0.4, 3);
      expect((b.att.heading * RAD - h + 360) % 360, id).toBeGreaterThan(2);
      expect((b.att.heading * RAD - h + 360) % 360, id).toBeLessThan(180);
      expect(Math.abs(fly(0, 0, heavy ? 12 : 6)), id).toBeLessThan(5);
      expect(b.destroyed, id).toBe(false);
    }
  });
});

describe('a helicopter under two thumbs', () => {
  it('starts, lifts off on the right stick and hovers when both are let go', () => {
    const { sim, heli } = onGround('medium');
    const touch = (sim.actions.touch = noTouch());
    heli.autohover.toggle();
    sim.press('engineToggle');
    expect(runUntil(sim, () => heli.engine === 'running' && heli.rotorN > 0.97)).toBeLessThan(60);
    touch.collective = 1;
    expect(runUntil(sim, () => heli.tel.radarAlt > 15, 20)).toBeLessThan(20);
    touch.collective = 0;
    touch.pitch = 0.7;
    sim.run(6);
    expect(heli.vel.len()).toBeGreaterThan(8);
    touch.pitch = 0;
    sim.run(14);
    expect(heli.vel.len()).toBeLessThan(1.5);
    expect(heli.destroyed).toBe(false);
  });
});

describe('graphics on a phone', () => {
  it('starts on Low, sharp enough for the screen and within its pixel budget; computers keep theirs', () => {
    expect(initialQuality(8, 8, true)).toBe('low');
    expect(initialQuality(8, 8)).toBe('medium');
    const low = presetFor('low', true);
    expect(drawingRatio(low, 844, 390, 3, 1)).toBe(2);
    const ipad = drawingRatio(low, 1180, 820, 2, 1);
    expect(1180 * 820 * ipad * ipad).toBeLessThanOrEqual(low.maxPixels + 1);
    for (const q of ['low', 'medium', 'high'] as const) expect(presetFor(q, false)).toBe(GRAPHICS[q]);
  });
});
