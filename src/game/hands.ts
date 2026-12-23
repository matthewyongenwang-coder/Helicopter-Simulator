import type { HandArm } from '../data/arms';

/** How fast the aim settles again after shots (1/s). */
const SETTLE = 7;

/**
 * What a player on foot carries: which weapon is in the hands, the rounds in each magazine and
 * those to spare, and the time that reloading, switching and the next shot still need.
 */
export class Hands {
  i = 0;
  readonly mags: number[];
  readonly spares: number[];
  /** Seconds left of a reload, and of bringing a weapon up. */
  reloading = 0;
  drawing: number;
  /** Extra dispersion from the shots just fired, radians. */
  bloom = 0;
  /** Shots so far, for tracers and the drawn weapon. */
  fired = 0;
  /** Recoil not yet given to the view, radians: the game takes it. */
  kickUp = 0;
  kickSide = 0;
  /** Grenades left to throw, and how many there are when full: frags, then smoke. */
  readonly bag: [number, number];
  private wait = 0;
  private acc: number[];
  private bagAcc = 0;

  constructor(readonly arms: readonly HandArm[], readonly bagFull: readonly [number, number] = [0, 0]) {
    this.bag = [...bagFull];
    this.mags = arms.map((a) => a.mag);
    this.spares = arms.map((a) => a.spare);
    this.acc = arms.map(() => 0);
    this.drawing = arms[0].draw;
  }

  get arm(): HandArm {
    return this.arms[this.i];
  }

  get full(): boolean {
    return this.bag.every((n, i) => n >= this.bagFull[i]) && this.arms.every((a, i) => this.mags[i] >= a.mag && this.spares[i] >= a.spare);
  }

  /** Share of everything carried that is left, by weapon (0 to 1 altogether). */
  get left(): number {
    let n = 0;
    this.arms.forEach((a, i) => (n += (this.mags[i] + this.spares[i]) / (a.mag + a.spare)));
    return n / this.arms.length;
  }

  /** Up on the shoulder, loaded and ready for the next shot. */
  get ready(): boolean {
    return this.drawing <= 0 && this.reloading <= 0 && this.wait <= 0;
  }

  /** Bring up another weapon (−1: the next one). False when it is already in the hands or is not carried. */
  pick(i: number): boolean {
    const n = i < 0 ? (this.i + 1) % this.arms.length : i;
    if (n === this.i || n >= this.arms.length) return false;
    this.i = n;
    this.reloading = 0;
    this.wait = 0;
    this.bloom = 0;
    this.drawing = this.arm.draw;
    return true;
  }

  /** Start a reload. False when full, already at it, or nothing is left to load. */
  reload(): boolean {
    if (this.reloading > 0 || this.drawing > 0 || this.mags[this.i] >= this.arm.mag || this.spares[this.i] <= 0) return false;
    this.reloading = this.arm.reload;
    return true;
  }

  /** Run the clocks. True when a reload has just been finished. */
  update(dt: number): boolean {
    this.drawing = Math.max(0, this.drawing - dt);
    this.wait = Math.max(-dt, this.wait - dt);
    this.bloom *= Math.exp(-SETTLE * dt);
    if (this.reloading <= 0) return false;
    this.reloading -= dt;
    if (this.reloading > 0) return false;
    this.reloading = 0;
    const need = Math.min(this.arm.mag - this.mags[this.i], this.spares[this.i]);
    this.mags[this.i] += need;
    this.spares[this.i] -= need;
    return true;
  }

  /** Throw a grenade: the weapon goes down and comes up again. False when none is left or the hands are busy. */
  toss(smoke: boolean, busy: number): boolean {
    const i = smoke ? 1 : 0;
    if (this.bag[i] <= 0 || this.drawing > 0.05) return false;
    this.bag[i]--;
    this.reloading = 0;
    this.bloom = 0;
    this.drawing = Math.max(this.arm.draw, busy);
    return true;
  }

  /** One round gone. */
  shot(a: HandArm, rand: () => number): void {
    this.mags[this.i]--;
    this.fired++;
    this.wait += 1 / a.rate;
    this.bloom = Math.min(0.03, this.bloom + a.bloom);
    this.kickUp += a.kick * (0.8 + 0.4 * rand());
    this.kickSide += a.sway * (rand() * 2 - 1);
  }

  /** Give back `share` of everything carried: magazines first. */
  restock(share: number): void {
    this.bagAcc += share * 3;
    if (this.bagAcc >= 1) {
      this.bagAcc = 0;
      this.bag.forEach((n, i) => (this.bag[i] = Math.min(this.bagFull[i], n + 1)));
    }
    this.arms.forEach((a, i) => {
      const all = a.mag + a.spare, have = this.mags[i] + this.spares[i];
      if (have >= all) return;
      this.acc[i] += all * share;
      let n = Math.min(all - have, Math.floor(this.acc[i]));
      this.acc[i] -= n;
      const m = this.i === i && this.reloading > 0 ? 0 : Math.min(n, a.mag - this.mags[i]);
      this.mags[i] += m;
      n -= m;
      this.spares[i] = Math.min(a.spare, this.spares[i] + n);
    });
  }
}
