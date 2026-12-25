/** Infantry squads: how big they are, how fast they move, and how they find their way. Distances in metres. */
export const SQUAD = {
  /** Soldiers in a full squad. */
  size: 6,
  /** A soldier with kit, kg. */
  soldierMass: 100,
  /** Speeds, m/s. */
  walk: 1.8,
  run: 4,
  /** A soldier out of place moves up to this much faster than the squad. */
  catchUp: 1.5,
  /** On the move they go in file: metres between one soldier and the next, and how far each steps out to the side. */
  spacing: 2.4,
  stagger: 0.75,
  /** Standing, they spread out in a ring this wide, facing outward. */
  holdRadius: 4.2,
  /** Facing an enemy on the ground they form a line, this far apart. */
  lineSpacing: 3.4,
  /** Soldiers are drawn out to here. */
  drawRange: 900,
} as const;

/**
 * Who is who in a squad, by place in the file: the leader in front, then the machine gun, and the medic in the
 * middle. A squad that loses someone loses what they did, until they are back on their feet.
 */
const PLACES = ['rifleman', 'gunner', 'medic', 'marksman', 'engineer', 'rifleman'] as const;
export const roleIn = (k: number): (typeof PLACES)[number] => PLACES[k % PLACES.length];

/** Marking enemy squads for the player. Distances in metres, times in seconds. */
export const SPOT = {
  /** Seen from this far with nothing in between; looked for this often, and marked for this long after losing sight. */
  range: 600,
  look: 0.4,
  keep: 2,
} as const;

/** What squads shoot with, and how they fight. Distances in metres, times in seconds. */
export const FIRE = {
  /** How often a squad looks round for something to shoot at. */
  look: 0.45,
  /** A squad that has stopped to fight waits this long after losing sight of its enemy before it walks on. */
  calm: 2.5,
  /** Eye and muzzle height, standing and on one knee. */
  eye: 1.5,
  kneelEye: 1.05,
  /** What a round has to pass through to hit a soldier: an upright cylinder, a little wider than they are. */
  body: 0.5,
  height: 1.8,
  kneelHeight: 1.35,
  /** Rifles, against aircraft (and for show against squads). `damage` is a share of the airframe, before its fragility. */
  rifle: { range: 400, speed: 880, rate: 9, burstMin: 3, burstMax: 5, pauseMin: 1, pauseMax: 2.6, damage: 0.004, spread: 0.018, bias: 0.022, biasPerSpeed: 0.00022, pen: 7, tracerEvery: 3 },
  /** The machine gunner fires long bursts that scatter; the marksman single rounds that do not. Over a minute, each does about as much as a rifle. */
  by: {
    rifleman: {}, medic: {}, engineer: {},
    gunner: { rate: 12, burstMin: 7, burstMax: 11, pauseMin: 1.6, pauseMax: 3.4, spread: 0.024, bias: 0.026 },
    marksman: { burstMin: 1, burstMax: 1, pauseMin: 1.4, pauseMax: 2.8, damage: 0.0075, spread: 0.008, bias: 0.015 },
  },
  /** One soldier carries a launcher: unguided rockets, only at ground vehicles. `aim` is the wait before the first shot. */
  launcher: { range: 200, speed: 165, reload: 12, aim: 2.2, damage: 0.45, spread: 0.014, pen: 300, life: 4, blast: 0.4 },
  /**
   * Squad against squad: soldiers put out of action per second by each soldier firing, in full
   * out to `near`, falling to nothing at the rifle's range. A squad that stands its ground
   * loses them at `dugIn` of that. Walking, a squad only stops for another one within `halt`.
   */
  squad: { kills: 0.055, near: 150, dugIn: 0.5, halt: 250 },
  /** Rounds in a fight between squads are only drawn when the player is this close. */
  showRange: 1500,
  /** What the player's weapons need to put a soldier down: blast damage where they stand, inside this share of its radius. */
  toughness: 2.5,
  lethal: 0.75,
  /** The dead lie where they fell for this long, at most this many at once. */
  bodyTime: 40,
  maxBodies: 40,
} as const;

/** Where soldiers get in and out: metres behind the vehicle's centre, on both sides, or down a ramp at the back. */
export interface TroopDoor {
  z: number;
  ramp?: boolean;
}

/** Carrying squads in helicopters, the Bradley and the LAV-25. Distances in metres, times in seconds. */
export const TRANSPORT = {
  /** A squad this close to the vehicle can board. */
  reach: 30,
  /** The vehicle must be on the ground and slower than this (m/s), for this long; once they are on the move it may roll a little. */
  maxSpeed: 1.2,
  settle: 0.5,
  rolling: 2.5,
  /** Highest its wheels or skids may stand above the ground there: soldiers do not climb down from roofs. */
  step: 1.6,
  /** Pace to the doors, m/s, and the time each soldier takes to get through one. */
  hurry: 4.6,
  door: 0.42,
  /** Both ways are open on this landing: the key does one straight away, and the other when held this long. */
  hold: 0.45,
  /** Nobody waits longer than this for a squad that has to find its way round something. */
  patience: 25,
  /** Outside, the squad forms up this far from the vehicle's side, or further if there is no room. */
  form: [9, 15, 22],
  /** A pilot this close and this low over a friendly squad is told how to pick it up. */
  hail: 160,
  hailAlt: 70,
  /** Friendly squads there may be at once, aboard included; home is made up to strength again once the player is `away` or starts afresh. */
  most: 6,
  away: 1000,
  /** Squads holding captured compounds do not count toward `most`, but there are never more than this many in all. */
  all: 10,
  /** At a supply point one lost soldier is made good this often. */
  mend: 1.5,
} as const;

/** Going down ropes from a helicopter in the hover. Distances in metres, times in seconds, speeds in m/s. */
export const ROPE = {
  /** Highest the wheels or skids may be above the ground, and how still the helicopter must be, for this long. */
  max: 30,
  drift: 3,
  climb: 1.5,
  settle: 0.4,
  /** Once they are on their way down it may wander more than that; past these the ropes are let go. */
  loose: 6,
  tooHigh: 40,
  /** How fast the ropes drop out of the doors. */
  fall: 24,
  /** One soldier after another on each rope, and how fast they slide: quicker once the rope is loose. */
  gap: 1.15,
  slide: 6.5,
  drop: 12,
  /** How far above the vehicle's centre the ropes hang from, and how far each is out from the hull (or from the middle of a ramp). */
  top: 0.75,
  out: 0.45,
  ramp: 0.75,
  /** Where they form up: this far from under the helicopter. Hovering low (below `low`), clear of it. */
  form: [0, 7, 12, 18, 24],
  low: 5,
  /** Told about it when below this height and slower than this. */
  hail: 70,
  hailSpeed: 14,
} as const;

/** Taking and keeping a fallen compound. Times in seconds. */
export const HOLD = {
  /** A squad must have the yard to itself for this long. */
  take: 15,
} as const;

/** Stranded squads to fetch, in singleplayer. Distances in metres, times in seconds. */
export const RESCUE = {
  /** Until the first call, and from one that is over to the next. */
  first: 40,
  next: 120,
  /** How far off they are, and how far from any compound's walls, and from supply points. */
  near: 3000,
  far: 6000,
  compoundClear: 1200,
  supplyClear: 900,
  /** Open and level ground round them: this wide, with no more than this between its highest and lowest point. */
  clearing: 22,
  relief: 3.5,
  /** No tree or road (they carry power lines) this close: a big rotor can come in from any side. */
  sky: 45,
  /** Places tried at a time, and how many of them may have their trees looked at (that takes a millisecond or two). */
  tries: 14,
  looks: 2,
  /** Soldiers left in a stranded squad. */
  least: 3,
  most: 5,
  /** With the player further off than this the call goes to someone else. */
  giveUp: 14000,
  /** On the ground this close to the edge of a supply point counts as there. */
  reach: 25,
} as const;

/** Friendly squads attacking compounds on their own. Distances in metres, times in seconds. */
export const ASSAULT = {
  /** A squad standing this close to a compound's walls goes for it. */
  reach: 600,
  /** Pace on the way there, m/s: a jog, and they still stop to fight. */
  jog: 3,
  /** Nothing to shoot at for this long, and they move on to the next target. */
  settle: 1.5,
  /** They shoot at a compound's guns and buildings from this close. */
  engage: 110,
  /** Hit points a second from each rifle, and the share of it that tells on a solid building. A rocket's worth. */
  rifle: 1.5,
  solid: 0.2,
  rocket: 120,
  /** Where they stand to take on a target: this far from its walls. */
  stand: [9, 15, 24],
  /** A target they could not get at is left this long before another go. */
  retry: 20,
} as const;

/** Compounds' garrisons: squads that come and go with the player's distance. */
export const GARRISON = {
  /** Soldiers stand to when the player comes within `near`, and are put away beyond `far`. */
  near: 2600,
  far: 3400,
  /** Compounds this big (half the wall's length) hold a second squad, which walks round the outside. */
  largeHalf: 50,
  /** They are no match for the player's squads: they hit them at this share of the usual rate. */
  skill: 0.7,
} as const;

/** A compound's guns against friendly squads. Distances in metres, times in seconds. */
export const GUNS = {
  /** They reach this far down at soldiers, in full out to `near` and falling to nothing at `range`. */
  range: 220,
  near: 80,
  /** How often a gun looks round for a squad. */
  look: 0.6,
  /** Soldiers put down by each round, in full. */
  mg: 0.012,
  aaa: 0.018,
} as const;

/** The path-finding grid. */
export const NAV = {
  /** Grid spacing, and cells along one side of a tile (a tile is 256 m square). */
  cell: 4,
  tileCells: 64,
  /** A cell is closed when something solid comes within this of its middle. */
  clearance: 2.3,
  /** Steepest climb between neighbouring cells, rise over run. */
  maxSlope: 0.75,
  /** Ground lower than this is water. */
  waterLine: 0.25,
  /** Grid cells the search may look at in one frame, and in one whole search. */
  stepsPerFrame: 260,
  maxSteps: 160000,
  /** A target that cannot be stood on moves to the nearest open cell within this distance. */
  snap: 90,
  /** Tiles kept in memory (each about 25 KB). */
  maxTiles: 220,
} as const;

/** Squads in online matches (Domination and King of the Hill). Distances in metres, times in seconds. */
export const MATCH_SQUADS = {
  /** Squads on each side: two by the helipads, the rest at the motor pool. */
  perTeam: 4,
  atPads: 2,
  /** How far from the pad (or the middle of the motor pool's apron) they stand. */
  padOut: 22,
  poolOut: 36,
  /** A squad that was wiped out starts again from its base after this long. */
  back: 45,
  /** Put down within this of a zone, a squad goes there by itself once it has stood for `settle`. */
  march: 350,
  settle: 1.5,
  /** It takes at least this many soldiers for a squad to count as a player in a zone. */
  holds: 3,
  /** A pilot's own game is believed for this long before what the player running the match says wins. */
  trust: 2,
  /** Nobody takes longer than this to board. */
  boarding: 45,
  /** What the player running the match allows a request: where a pilot is drawn trails where they are. */
  slackReach: 25,
  slackSpeed: 4,
  dropReach: 90,
  dropSpeed: 12,
  /** The squads go out to everyone this often, and at once on a change (no closer together than `burst`). */
  every: 1,
  burst: 0.1,
} as const;

/** Squads in a singleplayer world that others have joined. Distances in metres, times in seconds. */
export const SHARE = {
  /** Each player's squads go out to the others this often, and at once on a change (no closer together than `burst`). */
  every: 1,
  burst: 0.1,
  /** Other players' squads are in this game's world within `near`, until they are beyond `far`. */
  near: 1500,
  far: 1900,
  /** Nothing heard of a squad for this long, someone near it takes it on; after `lost` it is forgotten. */
  stale: 4,
  lost: 10,
  /** One that has been wiped out is still listed for this long, so that everyone hears. */
  gone: 5,
  /** Further than this from where its own game has it, it is moved there. */
  drift: 45,
  /** Soldiers this player has hit stay down this long, whatever is said meanwhile. */
  trust: 2,
  /** A newcomer waits this long to hear which squads there are before adding any. */
  hear: 1.5,
} as const;
