/** Shorter than this, s, and a press is a tap. */
const TAP = 0.25;

/**
 * The aiming key on foot. Held, the sights stay up for as long as it is down, like the right mouse button.
 * Tapped, they stay up until the next tap: easier on a trackpad, where the other hand is busy walking.
 */
export class AimKey {
  /** How long it has been down, or -1. */
  private down = -1;
  private stays = false;

  press(): void {
    this.down = this.stays ? -1 : 0;
    this.stays = false;
  }

  /** Sights down, unless the key is being held. */
  drop(): void {
    this.stays = false;
  }

  /** Forget the key as well. */
  clear(): void {
    this.down = -1;
    this.stays = false;
  }

  /** Are the sights up? */
  update(dt: number, held: boolean): boolean {
    if (this.down >= 0) {
      this.down += dt;
      if (!held) {
        this.stays = this.down < TAP;
        this.down = -1;
      }
    }
    return this.stays || this.down >= 0;
  }
}
