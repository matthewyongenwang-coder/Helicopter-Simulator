/**
 * Holds the frame rate by trading resolution. The 3-D picture is drawn at a fraction
 * of the canvas and sharpened up to it; this decides the fraction from how long frames
 * actually take. It drops quickly when frames run late and creeps back up when they do
 * not, remembering a size that has just proved too much. If a smaller picture does not
 * make frames any faster, the processor is the limit, and the sharpness is given back.
 *
 * With `steps` of relief to give (everywhere but on Macs), a machine still late at the
 * smallest picture sheds its costliest effects too, one step at a time (see Engine.relief).
 */
export const RESOLUTION = {
  /** Frame time aimed for, ms, and how far over it counts as late. */
  target: 1000 / 60,
  late: 1.12,
  /** Seconds between changes down and up, and how long a size that failed is avoided. */
  downEvery: 0.7,
  upEvery: 4,
  avoid: 30,
  step: 0.08,
  /** Seconds on time at the sharpest picture before a shed effect is tried again (twice as long each time it fails). */
  restoreAfter: 20,
  /** Share of the frame the main thread must fill to be what is slow. */
  processor: 0.6,
};

export class DynamicResolution {
  scale: number;
  enabled = true;
  /** Smoothed frame time, ms. */
  private ms = RESOLUTION.target;
  private since = 0;
  private avoidAt = Infinity;
  private avoidFor = 0;
  /** Frame time before the last run of drops, and how many there have been. */
  private msBefore = 0;
  private drops = 0;
  private hold = 0;
  private lateFor = 0;
  private hitches = 0;
  /** Steps of costly effects shed so far. */
  relief = 0;
  private restoreAfter = RESOLUTION.restoreAfter;
  private easyFor = 0;
  /** Frame time that shedding everything did not improve (a screen or battery saver held at 30 fps, say). */
  private noUse = 0;

  constructor(readonly start: number, readonly min: number, readonly max: number, readonly steps = 0) {
    this.scale = start;
  }

  /** A frame took `dt` seconds, `cpuMs` of it on the main thread. Returns true if the scale changed. */
  frame(dt: number, cpuMs = 0): boolean {
    // A pause (tab hidden, a loading hitch) says nothing about the graphics.
    if (!this.enabled || dt <= 0 || dt >= 0.5) {
      this.hitches = 0;
      return false;
    }
    // Below 8 fps every frame used to look like a pause, so overloaded
    // devices could never step down. Ignore isolated hitches only.
    if (dt > 0.12) {
      if (++this.hitches < 3) return false;
      dt = 0.12;
    } else this.hitches = 0;
    const R = RESOLUTION;
    this.ms += (dt * 1000 - this.ms) * Math.min(1, dt * 5);
    this.since += dt;
    this.avoidFor -= dt;
    this.hold -= dt;
    if (this.avoidFor <= 0) this.avoidAt = Infinity;
    if (this.hold > 0) return false;
    const late = this.ms > R.target * R.late;
    // Late for a while, not a blip, so the smoothed time has settled.
    this.lateFor = late ? this.lateFor + dt : 0;
    const can = this.relief < this.reliefLimit(cpuMs) && this.ms > this.noUse * 1.3;
    if (this.lateFor > R.downEvery && this.since > R.downEvery && (this.scale > this.min || this.drops > 0 || can)) {
      // Waiting for the screen rounds 20 and 30 ms both up to 33, so a smaller picture can help and not
      // show it. While there are effects to shed, the smallest picture leads to that, not back to the start.
      if (can && this.scale <= this.min) {
        this.relief++;
        this.since = this.lateFor = 0;
        return false;
      }
      if (this.drops === 0) this.msBefore = this.ms;
      else if (!can && (this.drops >= 2 || this.scale <= this.min) && this.ms > this.msBefore * 0.94) {
        // Well down and no faster: not the graphics card's doing. Effects shed for nothing come back too.
        this.hold = R.avoid;
        if (this.steps > 0) this.noUse = this.ms;
        this.relief = 0;
        this.drops = 0;
        return this.set(this.start);
      }
      if (this.scale <= this.min) return false;
      this.drops++;
      this.avoidAt = Math.min(this.avoidAt, this.scale);
      this.avoidFor = R.avoid;
      // Cost follows the pixel count: go most of the way at once when far over.
      const want = this.scale * Math.sqrt((R.target * 0.97) / this.ms);
      return this.set(Math.min(this.scale - R.step, want));
    }
    this.easyFor = !late && this.scale >= this.max ? this.easyFor + dt : 0;
    if (this.relief > 0 && this.easyFor > this.restoreAfter) {
      this.relief--;
      this.restoreAfter *= 2;
      this.easyFor = this.since = 0;
    }
    if (!late && this.since > R.upEvery) {
      this.drops = 0;
      const next = this.scale + R.step;
      if (this.scale < this.max && next < this.avoidAt - 1e-6) return this.set(next);
    }
    return false;
  }

  /** The first step saves the processor work as well; the others only help the graphics chip. */
  private reliefLimit(cpuMs: number): number {
    return cpuMs > this.ms * RESOLUTION.processor ? Math.min(1, this.steps) : this.steps;
  }

  private set(scale: number): boolean {
    this.since = 0;
    const s = Math.round(Math.min(this.max, Math.max(this.min, scale)) * 100) / 100;
    if (s === this.scale) return false;
    this.scale = s;
    return true;
  }
}
