import type { Action } from '../data/controls';

/** What the fingers on the screen ask for, read beside the keys. Each axis runs −1 to 1, and is exactly 0 when let go. */
export interface TouchInput {
  /** +1 = nose down, drive or walk forward. */
  pitch: number;
  /** +1 = roll, steer or step right. */
  roll: number;
  yaw: number;
  collective: number;
  held: Set<Action>;
}

export const noTouch = (): TouchInput => ({ pitch: 0, roll: 0, yaw: 0, collective: 0, held: new Set() });

/** Which touch axis a pair of keys stands for. */
export const TOUCH_AXIS: Partial<Record<Action, 'pitch' | 'roll' | 'yaw' | 'collective'>> = { pitchDown: 'pitch', rollRight: 'roll', yawRight: 'yaw', collectiveUp: 'collective' };
