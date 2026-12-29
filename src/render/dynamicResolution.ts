/**
 * Holds the frame rate by trading resolution. The 3-D picture is drawn at a fraction
 * of the canvas and sharpened up to it; this decides the fraction from how long frames
 * actually take. It drops quickly when frames run late and creeps back up when they do
 * not, remembering a size that has just proved too much. If a smaller picture does not
 * make frames any faster, the processor is the limit, and the sharpness is given back.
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

  constructor(readonly start: number, readonly min: number, readonly max: number) {
    this.scale = start;
  }

  /** A frame took `dt` seconds. Returns true if the scale changed. */
  frame(dt: number): boolean {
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
    if (this.lateFor > R.downEvery && this.since > R.downEvery && (this.scale > this.min || this.drops > 0)) {
      if (this.drops === 0) this.msBefore = this.ms;
      else if ((this.drops >= 2 || this.scale <= this.min) && this.ms > this.msBefore * 0.94) {
        // Well down and no faster: not the graphics card's doing.
        this.hold = R.avoid;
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
    if (!late && this.since > R.upEvery) {
      this.drops = 0;
      const next = this.scale + R.step;
      if (this.scale < this.max && next < this.avoidAt - 1e-6) return this.set(next);
    }
    return false;
  }

  private set(scale: number): boolean {
    this.since = 0;
    const s = Math.round(Math.min(this.max, Math.max(this.min, scale)) * 100) / 100;
    if (s === this.scale) return false;
    this.scale = s;
    return true;
  }
}
