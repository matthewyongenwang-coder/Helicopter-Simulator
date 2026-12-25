import type { DieselSound } from '../data/motorSounds';

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * What a diesel's crankshaft is doing behind its automatic gearbox. The physics needs only power
 * and grip, so the revs are worked out here for the ear: they climb through each gear, drop as the
 * next one takes up, and flare when the driver asks for power from rest.
 */
export class Drivetrain {
  /** Crankshaft speed, rpm. */
  rpm = 0;
  /** How hard the engine is pulling, 0–1. */
  load = 0;
  gear = 0;
  private sinceShift = 1;

  constructor(readonly motor: DieselSound) {}

  /**
   * `pace`: speed over the ground as a fraction of the vehicle's top speed; `throttle` 0–1;
   * `alive`: 1 with the engine running, less while it cranks or runs down, 0 stopped.
   */
  update(dt: number, pace: number, throttle: number, alive: number): void {
    const { idle, top, gears } = this.motor;
    this.sinceShift += dt;
    const road = () => (top * pace) / gears[this.gear];
    // Gently driven it changes up early; flat out it holds each gear to the governor.
    if (this.sinceShift > 0.7) {
      const from = this.gear;
      if (from < gears.length - 1 && road() > top * mix(0.62, 0.95, throttle)) this.gear++;
      else if (from > 0 && road() < top * mix(0.34, 0.5, throttle)) this.gear--;
      if (this.gear !== from) this.sinceShift = 0;
    }
    // The torque converter slips, so a loaded engine never lugs down to idle.
    const slip = mix(idle, top, 0.42 * throttle);
    const want = Math.min(top * 1.03, Math.max(idle, slip, road())) * alive;
    this.rpm += (want - this.rpm) * (1 - Math.exp(-dt / (want > this.rpm ? 0.16 : 0.28)));
    const pull = this.sinceShift < 0.2 ? throttle * 0.25 : throttle;
    this.load += (pull * alive - this.load) * (1 - Math.exp(-dt / 0.07));
  }
}
