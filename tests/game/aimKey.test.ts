import { describe, expect, it } from 'vitest';
import { AimKey } from '../../src/game/aimKey';

const DT = 1 / 60;
/** Hold for some seconds, let go, and say whether the sights are still up. */
const hold = (k: AimKey, s: number) => {
  k.press();
  for (let t = 0; t < s; t += DT) expect(k.update(DT, true)).toBe(true);
  return k.update(DT, false);
};

describe('the aiming key on foot', () => {
  it('aims for as long as it is held', () => {
    const k = new AimKey();
    expect(k.update(DT, false)).toBe(false);
    expect(hold(k, 0.8)).toBe(false);
  });

  it('stays aimed after a tap, until the next one', () => {
    const k = new AimKey();
    expect(hold(k, 0.1)).toBe(true);
    for (let i = 0; i < 300; i++) expect(k.update(DT, false)).toBe(true);
    k.press();
    expect(k.update(DT, true)).toBe(false);
    expect(k.update(DT, false)).toBe(false);
  });

  it('counts a tap that was over before the frame was', () => {
    const k = new AimKey();
    k.press();
    expect(k.update(DT, false)).toBe(true);
  });

  it('drops the sights to run, but not out of a hand that holds them up', () => {
    const k = new AimKey();
    hold(k, 0.1);
    k.drop();
    expect(k.update(DT, false)).toBe(false);
    k.press();
    k.drop();
    expect(k.update(DT, true)).toBe(true);
    k.clear();
    expect(k.update(DT, true)).toBe(false);
  });
});
