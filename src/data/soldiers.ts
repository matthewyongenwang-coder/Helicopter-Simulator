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
  /** What they do for those near them. */
  skill?: 'heal' | 'repair';
}

const MOVE: SoldierMove = { centre: 0.9, height: 1.8, kneelHeight: 1.25, eye: 1.62, kneelEye: 1.08, radius: 0.32, walk: 3.6, sprint: 6.4, kneelSpeed: 1.7, aimSpeed: 0.55, jump: 4.4 };

const rifleman: SoldierData = {
  id: 'rifleman', kind: 'foot', name: 'Rifleman', designation: 'Infantry', role: 'All-round',
  blurb: 'A rifle, an anti-tank launcher and a shoulder-fired missile: an answer to everything. Small and hard to see, but there is no armour. Walk up to a vehicle to take a seat.',
  mass: { empty: 105, maxTakeoff: 105, crew: 0, payloadStd: 0 },
  fuel: { capacity: 0, burnRated: 0, idleFraction: 0 },
  body: { length: 0.7, width: 0.7, height: 1.8 },
  damage: { fragility: 1, hardLanding: 9, crash: 16 },
  move: MOVE,
};

/** Another class: the same body with other kit, a little quicker or slower (`pace`) with its weight. */
const like = (id: string, name: string, role: string, blurb: string, pace: number, more: Partial<SoldierData> = {}): SoldierData => ({
  ...rifleman, id, name, role, blurb, move: { ...MOVE, walk: MOVE.walk * pace, sprint: MOVE.sprint * pace, kneelSpeed: MOVE.kneelSpeed * pace }, ...more,
});

const medic = like('medic', 'Medic', 'Heals people',
  'Quick on their feet, with a submachine gun and plenty of smoke. Stand near wounded team mates and they get better. Stay with one of your squads and its fallen soldiers get back up.', 1.06, { skill: 'heal' });
const engineer = like('engineer', 'Engineer', 'Repairs vehicles',
  'A shotgun for inside buildings and a launcher for what is parked outside. Stand by a friendly vehicle that has stopped and it mends.', 0.98, { skill: 'repair' });
const marksman = like('marksman', 'Marksman', 'Long range',
  'A scoped rifle that kills with two hits, or one to the head, from the far side of town. Weak up close: find a window and keep your distance.', 1);
const gunner = like('gunner', 'Machine gunner', 'Heavy fire',
  'A belt-fed machine gun with a hundred rounds before each reload. Slow to carry and wild from the hip, but steady on one knee.', 0.9);

export const SOLDIERS: Record<string, SoldierData> = { rifleman, medic, engineer, marksman, gunner };
export const SOLDIER_ORDER = ['rifleman', 'medic', 'engineer', 'marksman', 'gunner'];
