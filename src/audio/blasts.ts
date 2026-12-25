export interface Blast {
  x: number;
  y: number;
  z: number;
  size: number;
}

/** Blasts this near each other, m, in the same moment are one event to the ear; a big one covers more ground. */
const near = (size: number) => 15 + 8 * size;
const MOMENT = 0.12;

/**
 * One bang for one bang. A missile going off, the target it destroys, the fuel in it and the hit on
 * us are separate events to the game, all in the same place at once; played together they are only a
 * louder, muddier copy of the biggest. This keeps the biggest and drops the rest.
 */
export class BlastLog {
  private recent: (Blast & { until: number })[] = [];

  /** Of the blasts at `time`, s, those worth playing, biggest first. */
  heard(time: number, blasts: Blast[]): Blast[] {
    this.recent = this.recent.filter((b) => b.until > time);
    const play: Blast[] = [];
    for (const b of [...blasts].sort((p, q) => q.size - p.size)) {
      const masked = this.recent.some((o) => Math.hypot(o.x - b.x, o.y - b.y, o.z - b.z) < near(o.size) && b.size <= o.size * 1.5);
      if (masked) continue;
      play.push(b);
      this.note(time, b);
    }
    return play;
  }

  /** Something already played: nothing smaller is heard on top of it for `hold` s. */
  note(time: number, b: Blast, hold = MOMENT): void {
    this.recent.push({ ...b, until: time + hold });
  }
}
