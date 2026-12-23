import type { SoldierSpecBase } from './vehicles';

/** How a soldier is built and moves, m and m/s. */
export interface SoldierMove {
  /** Centre of the body above the feet (what `Body.pos` is). */
  centre: number;
  height: number;
  kneelHeight: number;
  eye: number;
  kneelEye: number;
  /** Half the shoulders' width: what walls stop. */
  radius: number;
  walk: number;
  sprint: number;
  kneelSpeed: number;
  /** Speed left with the sights up (a share). */
  aimSpeed: number;
  jump: number;
}

/** A player on foot. */
export interface SoldierData extends SoldierSpecBase {
  kind: 'foot';
  move: SoldierMove;
}

const MOVE: SoldierMove = { centre: 0.9, height: 1.8, kneelHeight: 1.25, eye: 1.62, kneelEye: 1.08, radius: 0.32, walk: 3.6, sprint: 6.4, kneelSpeed: 1.7, aimSpeed: 0.55, jump: 4.4 };

const rifleman: SoldierData = {
  id: 'rifleman', kind: 'foot', name: 'Rifleman', designation: 'Infantry', role: 'On foot',
  blurb: 'You, on foot, with a rifle, an anti-tank launcher and a shoulder-fired missile. Small and hard to see, but there is no armour. Walk up to a vehicle to take a seat.',
  mass: { empty: 105, maxTakeoff: 105, crew: 0, payloadStd: 0 },
  fuel: { capacity: 0, burnRated: 0, idleFraction: 0 },
  body: { length: 0.7, width: 0.7, height: 1.8 },
  damage: { fragility: 1, hardLanding: 9, crash: 16 },
  move: MOVE,
};

export const SOLDIERS: Record<string, SoldierData> = { rifleman };
export const SOLDIER_ORDER = ['rifleman'];
