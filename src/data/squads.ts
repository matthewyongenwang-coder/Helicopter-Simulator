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
  /** Soldiers are drawn out to here. */
  drawRange: 900,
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
