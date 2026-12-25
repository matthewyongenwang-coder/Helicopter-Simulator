/**
 * Every vehicle a player can take: the helicopters (data/aircraft.ts), jets and
 * ground vehicles. Figures are rounded public numbers for the real types they are
 * modelled on; handling is tuned for keyboard and mouse.
 *
 * Units: kg, m, kN, kW, km/h, degrees, seconds, armour in mm of steel.
 * Body axes: +X right, +Y up, −Z forward, origin at the centre of gravity.
 */
import { AIRCRAFT, AIRCRAFT_ORDER, type AircraftData } from './aircraft';
import { OSPREY_FORMS, OSPREY_ID } from './osprey';
import { SOLDIER_ORDER, SOLDIERS, type SoldierData } from './soldiers';
import type { TroopDoor } from './squads';

export type VehicleKind = 'heli' | 'jet' | 'ground' | 'foot';
/** The shapes a vehicle can take: everything but a soldier on foot. */
export type FormKind = Exclude<VehicleKind, 'foot'>;

/** Fields every vehicle has, so shared code (spawning, damage, resupply, menus) treats them alike. */
interface Common {
  id: string;
  name: string;
  designation: string;
  role: string;
  blurb: string;
  /** Admins only (see AircraftData.admin). */
  admin?: boolean;
  mass: { empty: number; maxTakeoff: number; crew: number; payloadStd: number };
  /** Squads of soldiers it can carry (none: 0), and the door they use. */
  squads?: number;
  door?: TroopDoor;
  fuel: { capacity: number; burnRated: number; idleFraction: number };
  body: { length: number; width: number; height: number };
  damage: { fragility: number; hardLanding: number; crash: number };
}

/** What a soldier shares with the vehicles (data/soldiers.ts adds the rest). */
export type SoldierSpecBase = Common;

export interface JetData extends Common {
  kind: 'jet';
  wing: {
    area: number;
    span: number;
    /** Lift curve slope per radian, lift at zero angle of attack, and the most lift before the stall. */
    clAlpha: number;
    cl0: number;
    clMax: number;
    /** Stall angle of attack, deg; the flight control system holds the jet short of `aoaLimit`. */
    alphaStall: number;
    aoaLimit: number;
    /** Zero-lift drag coefficient, induced drag factor, extra drag with the gear and airbrake out. */
    cd0: number;
    k: number;
    /** Extra form drag with angle of attack, cdAlpha × sin²(α), on top of the induced and stall drag (0 if absent). */
    cdAlpha?: number;
    gearDrag: number;
    brakeDrag: number;
  };
  /**
   * Engines: count, dry and afterburner thrust (equal when there is no afterburner), spool time.
   * `prop`: turboprops. Thrust is then shaft power through the propeller, `efficiency × power / airspeed`,
   * capped at the static thrust, so it falls away with speed as a propeller's does.
   */
  engine: {
    count: number; dryKN: number; abKN: number; spool: number;
    prop?: { kw: number; staticKN: number; efficiency: number; diameter: number; blades: number; rpm: number };
  };
  handling: {
    /** Most pitch, roll and yaw rate the stick commands, deg/s; the g limit and min/max speeds, m/s. */
    pitchRate: number;
    rollRate: number;
    yawRate: number;
    gLimit: number;
    /** Below this airspeed the controls lose authority. */
    controlSpeed: number;
    /** Thrust vectoring: keeps pitch authority at low speed. */
    vectoring: boolean;
    /** Takeoff rotation speed, km/h. */
    rotateKmh: number;
    /** The pilot may switch the g clamp and angle-of-attack limiter off (F-22 only). */
    fbwToggle?: boolean;
    /**
     * A heavy bomber: no afterburner (full throttle is all the engines have) and an airframe
     * built to carry weight, not to loop or snap round on the runway.
     */
    heavy?: boolean;
  };
  perf: { topSpeedKmh: number; ceiling: number };
  /** Wheels: nose and two mains, [x, y, z]. */
  gear: { points: [number, number, number][]; stroke: number };
  /** Hull contact spheres [x, y, z, r] in place of the fighter-shaped default. */
  hull?: [number, number, number, number][];
  /**
   * A side-firing gunship: the orbit its autopilot flies round a locked point (a left-hand pylon
   * turn, so the guns out of the left side bear on it), and where its sensor turret sits.
   */
  gunship?: {
    orbitRadius: number;
    /** Height above the locked point, m. */
    orbitHeight: number;
    orbitKmh: number;
    /** The sensor ball under the left side of the nose, body axes. */
    sensor: [number, number, number];
  };
}

export type GroundClass = 'mbt' | 'ifv' | 'lav' | 'spaa' | 'sam' | 'mlrs' | 'light' | 'apc' | 'repair' | 'drone';

export interface GroundData extends Common {
  kind: 'ground';
  class: GroundClass;
  tracked: boolean;
  engine: { powerKW: number };
  perf: { topSpeedKmh: number; reverseKmh: number; /** Pivot rate for tracks, deg/s; full lock steering angle for wheels. */ turn: number };
  /** Wheels or road wheels on each side, from front to back: z positions, the track width, and their height under the CG. */
  running: { z: number[]; track: number; y: number; radius: number; stroke: number; /** Axles that steer, from the front (1 if left out). */ steered?: number };
  /** It swims: how fast, how quickly it turns (deg/s), and the height on its hull the water comes to, from the CG. */
  swim?: { speedKmh: number; turn: number; line: number };
  /** A workshop: whoever on its side stops within `reach` (m, to their hull) is mended, refuelled and rearmed at `pace` of a supply point's. */
  workshop?: { reach: number; pace: number };
  turret: {
    /** Turret ring above the CG and along the hull. */
    y: number;
    z: number;
    /** Traverse, deg/s; elevation limits, deg; the gun's trunnion above the ring and the barrel length. */
    traverse: number;
    elevate: number;
    elevMin: number;
    elevMax: number;
    gunY: number;
    barrel: number;
  };
  /** Armour, mm: hull front, side, rear and roof. */
  armor: { front: number; side: number; rear: number; top: number };
}

export type HeliData = AircraftData & { kind?: 'heli' };
export type VehicleSpec = HeliData | JetData | GroundData | SoldierData;

export function kindOf(v: VehicleSpec): VehicleKind {
  return (v as JetData | GroundData | SoldierData).kind ?? 'heli';
}
export const isJet = (v: VehicleSpec): v is JetData => kindOf(v) === 'jet';
export const isGround = (v: VehicleSpec): v is GroundData => kindOf(v) === 'ground';
export const isHeli = (v: VehicleSpec): v is HeliData => kindOf(v) === 'heli';
/** A player on foot. */
export const isFoot = (v: VehicleSpec): v is SoldierData => kindOf(v) === 'foot';
/** A side-firing gunship (the AC-130): flown like a jet, fought from its sensor. */
export const isGunship = (v: VehicleSpec): v is JetData & { gunship: NonNullable<JetData['gunship']> } => isJet(v) && !!v.gunship;
/** The jet lights an afterburner past 95 % throttle. */
export const hasAfterburner = (d: JetData): boolean => !d.handling.heavy && d.engine.abKN > d.engine.dryKN;
/** How fast a jet starts when it starts in the air, m/s: `usual`, or an easy cruise for one too slow for that. */
export const airStartSpeed = (d: JetData, usual: number): number => Math.min(usual, (d.perf.topSpeedKmh / 3.6) * 0.8);
/** A heavy aircraft (the B-52, the AC-130): too big and fast for the battlefield, so in a match it starts far out. */
export const isHeavyAircraft = (v: VehicleSpec): v is JetData => isJet(v) && (!!v.handling.heavy || !!v.gunship);

// ---- Jets ---------------------------------------------------------------------------

const f16: JetData = {
  id: 'f16', kind: 'jet', name: 'F-16C', designation: 'Fighting Falcon', role: 'Multirole fighter',
  blurb: 'Light, agile and quick to roll. A bubble canopy and a 9 g airframe: the dogfighter of the three.',
  mass: { empty: 8570, maxTakeoff: 19200, crew: 100, payloadStd: 1400 },
  fuel: { capacity: 3200, burnRated: 3600, idleFraction: 0.12 },
  body: { length: 15.0, width: 9.96, height: 4.9 },
  damage: { fragility: 1.15, hardLanding: 6, crash: 12 },
  wing: { area: 27.87, span: 9.96, clAlpha: 3.6, cl0: 0.05, clMax: 1.5, alphaStall: 26, aoaLimit: 25, cd0: 0.021, k: 0.11, gearDrag: 0.018, brakeDrag: 0.06 },
  engine: { count: 1, dryKN: 76, abKN: 127, spool: 2.6 },
  handling: { pitchRate: 52, rollRate: 130, yawRate: 28, gLimit: 9, controlSpeed: 70, vectoring: false, rotateKmh: 280 },
  perf: { topSpeedKmh: 2100, ceiling: 15000 },
  gear: { points: [[0, -1.55, -4.4], [-1.18, -1.6, 0.35], [1.18, -1.6, 0.35]], stroke: 0.25 },
};

const f22: JetData = {
  id: 'f22', kind: 'jet', name: 'F-22A', designation: 'Raptor', role: 'Air superiority',
  blurb: 'Huge thrust and vectoring nozzles: it points its nose where others cannot, even near the stall.',
  mass: { empty: 19700, maxTakeoff: 38000, crew: 100, payloadStd: 1500 },
  fuel: { capacity: 8200, burnRated: 7600, idleFraction: 0.12 },
  body: { length: 18.9, width: 13.56, height: 5.1 },
  damage: { fragility: 0.95, hardLanding: 6, crash: 12 },
  wing: { area: 78.04, span: 13.56, clAlpha: 3.3, cl0: 0.04, clMax: 1.6, alphaStall: 30, aoaLimit: 55, cd0: 0.019, k: 0.12, cdAlpha: 0.8, gearDrag: 0.016, brakeDrag: 0.06 },
  engine: { count: 2, dryKN: 2 * 70, abKN: 2 * 156, spool: 2.8 },
  handling: { pitchRate: 60, rollRate: 115, yawRate: 36, gLimit: 9, controlSpeed: 45, vectoring: true, rotateKmh: 260, fbwToggle: true },
  perf: { topSpeedKmh: 2410, ceiling: 19800 },
  gear: { points: [[0, -1.7, -5.6], [-1.65, -1.75, 0.4], [1.65, -1.75, 0.4]], stroke: 0.28 },
};

const f35: JetData = {
  id: 'f35', kind: 'jet', name: 'F-35A', designation: 'Lightning II', role: 'Strike fighter',
  blurb: 'Heavy and steady, with the most fuel and a big single engine. Carries the most ordnance.',
  mass: { empty: 13300, maxTakeoff: 31800, crew: 100, payloadStd: 2200 },
  fuel: { capacity: 8300, burnRated: 5600, idleFraction: 0.12 },
  body: { length: 15.7, width: 10.7, height: 4.4 },
  damage: { fragility: 1.0, hardLanding: 6, crash: 12 },
  wing: { area: 42.7, span: 10.7, clAlpha: 3.5, cl0: 0.05, clMax: 1.5, alphaStall: 28, aoaLimit: 50, cd0: 0.023, k: 0.12, gearDrag: 0.017, brakeDrag: 0.06 },
  engine: { count: 1, dryKN: 125, abKN: 191, spool: 3 },
  handling: { pitchRate: 48, rollRate: 105, yawRate: 28, gLimit: 9, controlSpeed: 60, vectoring: false, rotateKmh: 290 },
  perf: { topSpeedKmh: 1930, ceiling: 15000 },
  gear: { points: [[0, -1.6, -4.6], [-1.45, -1.65, 0.6], [1.45, -1.65, 0.6]], stroke: 0.26 },
};

/**
 * The A-10C: a straight wing and two big turbofans built round a cannon the size of a car.
 * No afterburner, and slow: anything with one runs it down. In return the thick wing turns it
 * inside a fighter at low speed, and the pilot sits in a titanium tub.
 */
const a10: JetData = {
  id: 'a10', kind: 'jet', name: 'A-10C', designation: 'Thunderbolt II', role: 'Attack jet',
  blurb: 'A 30 mm cannon with wings on it. Dive on a tank and the rounds go in through the roof. Slow, tough and tight in the turn; stay low, because fighters easily catch it.',
  mass: { empty: 11300, maxTakeoff: 23000, crew: 100, payloadStd: 3000 },
  fuel: { capacity: 4900, burnRated: 3000, idleFraction: 0.15 },
  body: { length: 16.26, width: 17.53, height: 4.47 },
  damage: { fragility: 0.62, hardLanding: 7, crash: 14 },
  wing: { area: 47, span: 17.53, clAlpha: 4.7, cl0: 0.22, clMax: 1.9, alphaStall: 22, aoaLimit: 19, cd0: 0.05, k: 0.056, gearDrag: 0.02, brakeDrag: 0.11 },
  engine: { count: 2, dryKN: 2 * 34, abKN: 2 * 34, spool: 3.4 },
  handling: { pitchRate: 40, rollRate: 92, yawRate: 26, gLimit: 7, controlSpeed: 46, vectoring: false, rotateKmh: 215 },
  perf: { topSpeedKmh: 750, ceiling: 13700 },
  gear: { points: [[0, -1.92, -4.9], [-2.62, -1.95, 0.5], [2.62, -1.95, 0.5]], stroke: 0.3 },
  hull: [
    [0, -0.75, -7.2, 0.4], [0, -0.55, -2, 0.55], [0, -0.35, 3.2, 0.5], [0, 0.2, 7.0, 0.32],
    [-8.4, 0.1, 0.2, 0.3], [8.4, 0.1, 0.2, 0.3], [-2.85, 1.9, 7.2, 0.35], [2.85, 1.9, 7.2, 0.35],
  ],
};

/**
 * The B-52H. Eight TF33 turbofans in four pods, a 56 m wing that flies the fuselage slightly
 * nose-down in the cruise (the wing is set at a high incidence, hence the big cl0), bicycle
 * landing gear with outriggers under the wingtips. Fuel and weights are scaled down for a
 * game sortie; thrust, wing and speeds are the real ones, rounded.
 */
const b52: JetData = {
  id: 'b52', kind: 'jet', name: 'B-52H', designation: 'Stratofortress', role: 'Strategic heavy bomber',
  blurb: 'Eight engines, a 56 m wing and 84 bombs of five kinds: Mk 82 carpet sticks, 2,000 lb Mk 84s, cluster dispensers, GPS-guided JDAMs and one 30,000 lb penetrator. Slow to turn, very hard to bring down.',
  mass: { empty: 83250, maxTakeoff: 220000, crew: 450, payloadStd: 24000 },
  fuel: { capacity: 42000, burnRated: 17000, idleFraction: 0.12 },
  body: { length: 48.5, width: 56.4, height: 12.4 },
  // Tough: it takes six or seven missiles or a long burst of cannon fire to bring one down.
  damage: { fragility: 0.55, hardLanding: 3.6, crash: 10 },
  wing: { area: 370, span: 56.4, clAlpha: 4.6, cl0: 0.42, clMax: 1.6, alphaStall: 18, aoaLimit: 15, cd0: 0.025, k: 0.047, gearDrag: 0.03, brakeDrag: 0.09 },
  engine: { count: 8, dryKN: 8 * 76, abKN: 8 * 76, spool: 5 },
  handling: { pitchRate: 11, rollRate: 30, yawRate: 7, gLimit: 2.5, controlSpeed: 75, vectoring: false, rotateKmh: 255, heavy: true },
  perf: { topSpeedKmh: 1000, ceiling: 15000 },
  // Forward and aft main trucks (the forward pair steers); the outriggers under the wingtips are for show.
  gear: { points: [[0, -3.55, -9.2], [-1.55, -3.55, 5.2], [1.55, -3.55, 5.2]], stroke: 0.42 },
};

/**
 * The AC-130 gunship: a four-turboprop transport with a battery of side-firing guns in its
 * left side. Slow and heavy: it does not dogfight, it lifts off short, climbs to a few
 * thousand feet over the fight and flies a left-hand pylon turn round the target while the
 * sensor operator lays the guns. Armour round the crew and the guns, and buckets of flares.
 */
const ac130: JetData = {
  id: 'ac130', kind: 'jet', name: 'AC-130U', designation: 'Spectre', role: 'Side-firing gunship',
  blurb: 'A 105 mm howitzer, a 40 mm Bofors, a 25 mm Gatling and twin miniguns out of the left side. Lock an area and it flies the pylon turn for you.',
  mass: { empty: 41000, maxTakeoff: 70300, crew: 1200, payloadStd: 7000 },
  fuel: { capacity: 12000, burnRated: 2700, idleFraction: 0.3 },
  body: { length: 29.8, width: 40.4, height: 11.7 },
  damage: { fragility: 0.4, hardLanding: 4.2, crash: 10 },
  // A thick, straight, flapped high wing: lifts off around 200 km/h.
  wing: { area: 162.1, span: 40.4, clAlpha: 5.0, cl0: 0.75, clMax: 2.2, alphaStall: 16, aoaLimit: 14, cd0: 0.034, k: 0.042, cdAlpha: 0.4, gearDrag: 0.012, brakeDrag: 0.05 },
  engine: {
    count: 4, dryKN: 4 * 34, abKN: 4 * 34, spool: 3.5,
    prop: { kw: 4 * 3430, staticKN: 4 * 36, efficiency: 0.8, diameter: 4.1, blades: 4, rpm: 1020 },
  },
  handling: { pitchRate: 9, rollRate: 30, yawRate: 7, gLimit: 2.5, controlSpeed: 42, vectoring: false, rotateKmh: 205 },
  perf: { topSpeedKmh: 480, ceiling: 7600 },
  // Nose wheel well forward under the flight deck; the mains in the sponsons either side of the hold.
  gear: { points: [[0, -2.75, -9.6], [-2.2, -2.8, 0.9], [2.2, -2.8, 0.9]], stroke: 0.32 },
  hull: [
    [0, -1.5, -11.5, 1.0], [0, -1.3, -4, 1.25], [0, -1.0, 3.5, 1.1], [0, -0.4, 9.5, 0.6], [0, 0.4, 13.2, 0.5],
    [-19.5, 2.1, 0.6, 0.35], [19.5, 2.1, 0.6, 0.35], [0, 8.3, 13.6, 0.4], [-7.6, 1.9, 13.6, 0.3], [7.6, 1.9, 13.6, 0.3],
  ],
  gunship: { orbitRadius: 1500, orbitHeight: 1300, orbitKmh: 300, sensor: [-1.6, -2.3, -10.8] },
};

// ---- Ground vehicles ------------------------------------------------------------------

const mbt: GroundData = {
  id: 'mbt', kind: 'ground', class: 'mbt', tracked: true, name: 'M1A2', designation: 'Abrams', role: 'Main battle tank',
  blurb: 'A 120 mm gun and the thickest armour on the field. Turbine fast for its weight; turn the hull to face the threat.',
  mass: { empty: 62000, maxTakeoff: 63000, crew: 360, payloadStd: 0 },
  fuel: { capacity: 1500, burnRated: 380, idleFraction: 0.25 },
  body: { length: 7.9, width: 3.66, height: 2.44 },
  damage: { fragility: 0.5, hardLanding: 7, crash: 25 },
  engine: { powerKW: 1120 },
  perf: { topSpeedKmh: 105, reverseKmh: 45, turn: 40 },
  running: { z: [-2.6, -1.55, -0.5, 0.55, 1.6, 2.65], track: 2.9, y: -0.55, radius: 0.38, stroke: 0.34 },
  turret: { y: 0.75, z: 0.2, traverse: 40, elevate: 25, elevMin: -9, elevMax: 20, gunY: 0.32, barrel: 5.3 },
  armor: { front: 650, side: 75, rear: 40, top: 30 },
};

const ifv: GroundData = {
  id: 'ifv', kind: 'ground', class: 'ifv', tracked: true, name: 'M2A3', designation: 'Bradley', role: 'Infantry fighting vehicle',
  blurb: 'A rapid 25 mm cannon for anything light and a TOW launcher for tanks. Far faster than a tank, but thin-skinned.',
  squads: 1,
  door: { z: 3.7, ramp: true },
  mass: { empty: 30000, maxTakeoff: 31000, crew: 270, payloadStd: 0 },
  fuel: { capacity: 750, burnRated: 160, idleFraction: 0.25 },
  body: { length: 6.55, width: 3.6, height: 2.98 },
  damage: { fragility: 0.62, hardLanding: 7, crash: 22 },
  // Tuned far past the real 450 kW for play: lighter and thinner-skinned than the tank, so it far outruns it.
  engine: { powerKW: 1300 },
  perf: { topSpeedKmh: 150, reverseKmh: 55, turn: 50 },
  running: { z: [-2.2, -1.3, -0.4, 0.5, 1.4, 2.25], track: 2.8, y: -0.6, radius: 0.33, stroke: 0.3 },
  turret: { y: 0.95, z: 0.4, traverse: 45, elevate: 40, elevMin: -9, elevMax: 59, gunY: 0.22, barrel: 2.6 },
  armor: { front: 60, side: 30, rear: 25, top: 15 },
};

const lav: GroundData = {
  id: 'lav', kind: 'ground', class: 'lav', tracked: false, name: 'LAV-25', designation: 'Light armored vehicle', role: 'Amphibious troop carrier',
  blurb: 'Eight wheels, a 25 mm cannon and room for a squad. Drive it into a river or a lake and it swims across, where nothing else can follow. Thin armour and no answer to a tank.',
  squads: 1,
  door: { z: 3.6, ramp: true },
  mass: { empty: 12600, maxTakeoff: 13700, crew: 270, payloadStd: 0 },
  fuel: { capacity: 270, burnRated: 65, idleFraction: 0.22 },
  body: { length: 6.39, width: 2.5, height: 2.69 },
  damage: { fragility: 0.85, hardLanding: 7, crash: 21 },
  engine: { powerKW: 330 },
  perf: { topSpeedKmh: 145, reverseKmh: 40, turn: 30 },
  running: { z: [-2.2, -1.08, 0.72, 1.84], track: 2.14, y: -0.6, radius: 0.52, stroke: 0.32, steered: 2 },
  // Twice the real 10 km/h, so a crossing takes seconds and not a minute.
  swim: { speedKmh: 24, turn: 26, line: 0.25 },
  turret: { y: 0.82, z: 0.35, traverse: 60, elevate: 45, elevMin: -8, elevMax: 60, gunY: 0.14, barrel: 2.9 },
  armor: { front: 20, side: 12, rear: 10, top: 8 },
};

const spaa: GroundData = {
  id: 'spaa', kind: 'ground', class: 'spaa', tracked: false, name: 'AA truck', designation: 'Twin 20 mm rotary', role: 'Anti-aircraft gun truck',
  blurb: 'Twin six-barrel rotary guns on a 6×6 truck. Put the sight near an aircraft and the radar leads it for you. Keep it away from tanks.',
  mass: { empty: 24000, maxTakeoff: 25000, crew: 240, payloadStd: 0 },
  fuel: { capacity: 400, burnRated: 90, idleFraction: 0.25 },
  body: { length: 8.4, width: 2.55, height: 3.4 },
  damage: { fragility: 0.8, hardLanding: 6, crash: 20 },
  engine: { powerKW: 330 },
  perf: { topSpeedKmh: 135, reverseKmh: 35, turn: 32 },
  running: { z: [-2.6, 1.0, 2.5], track: 2.15, y: -0.85, radius: 0.55, stroke: 0.28 },
  turret: { y: 1.0, z: 0.6, traverse: 120, elevate: 80, elevMin: -5, elevMax: 85, gunY: 0.5, barrel: 3.1 },
  armor: { front: 15, side: 10, rear: 8, top: 6 },
};

const samTruck: GroundData = {
  id: 'samtruck', kind: 'ground', class: 'sam', tracked: false, name: 'SAM truck', designation: 'Radar SAM', role: 'Missile air defence',
  blurb: 'Eight radar-guided missiles with an 8 km reach. Lock an aircraft, fire, and keep the radar on it.',
  mass: { empty: 20000, maxTakeoff: 21000, crew: 240, payloadStd: 0 },
  fuel: { capacity: 400, burnRated: 85, idleFraction: 0.25 },
  body: { length: 8.0, width: 2.55, height: 3.3 },
  damage: { fragility: 0.95, hardLanding: 6, crash: 20 },
  engine: { powerKW: 300 },
  perf: { topSpeedKmh: 130, reverseKmh: 35, turn: 32 },
  running: { z: [-2.5, 0.9, 2.4], track: 2.15, y: -0.85, radius: 0.55, stroke: 0.28 },
  turret: { y: 1.0, z: 1.0, traverse: 70, elevate: 40, elevMin: 0, elevMax: 80, gunY: 0.6, barrel: 1.6 },
  armor: { front: 10, side: 8, rear: 6, top: 5 },
};

const rocketTruck: GroundData = {
  id: 'rocket', kind: 'ground', class: 'mlrs', tracked: false, name: 'M142', designation: 'HIMARS', role: 'Rocket artillery',
  blurb: 'Six guided rockets and one heavy missile, fired from far behind the line at targets picked on the map. Nothing up close: stay back.',
  mass: { empty: 16000, maxTakeoff: 16500, crew: 270, payloadStd: 0 },
  fuel: { capacity: 380, burnRated: 80, idleFraction: 0.25 },
  body: { length: 7.0, width: 2.4, height: 3.2 },
  damage: { fragility: 1.0, hardLanding: 6, crash: 20 },
  engine: { powerKW: 290 },
  perf: { topSpeedKmh: 115, reverseKmh: 35, turn: 33 },
  running: { z: [-2.3, 0.6, 2.0], track: 2.0, y: -0.85, radius: 0.55, stroke: 0.28 },
  turret: { y: 0.95, z: 1.3, traverse: 22, elevate: 10, elevMin: 0, elevMax: 60, gunY: 0.75, barrel: 4.2 },
  armor: { front: 10, side: 8, rear: 6, top: 5 },
};

const humvee: GroundData = {
  id: 'humvee', kind: 'ground', class: 'light', tracked: false, name: 'HMMWV', designation: 'M2 .50 cal', role: 'Light utility vehicle',
  blurb: 'Fast and nimble with a .50 cal on the roof ring. Scouts, flanks and runs; almost anything stops it.',
  mass: { empty: 3500, maxTakeoff: 4600, crew: 270, payloadStd: 0 },
  fuel: { capacity: 80, burnRated: 30, idleFraction: 0.2 },
  body: { length: 4.57, width: 2.16, height: 1.83 },
  damage: { fragility: 1.6, hardLanding: 5, crash: 17 },
  engine: { powerKW: 140 },
  perf: { topSpeedKmh: 165, reverseKmh: 40, turn: 34 },
  running: { z: [-1.55, 1.75], track: 1.82, y: -0.45, radius: 0.46, stroke: 0.25 },
  turret: { y: 0.95, z: 0.3, traverse: 90, elevate: 60, elevMin: -12, elevMax: 50, gunY: 0.45, barrel: 1.6 },
  armor: { front: 8, side: 6, rear: 5, top: 4 },
};

const repairTruck: GroundData = {
  id: 'repair', kind: 'ground', class: 'repair', tracked: false, name: 'M984', designation: 'Wrecker', role: 'Repair truck',
  blurb: 'A workshop on eight wheels. Stop beside friendly vehicles, on the ground anywhere on the map, and the crew mends, refuels and rearms them. One .50 cal on the roof: keep out of the fight.',
  mass: { empty: 21000, maxTakeoff: 22000, crew: 270, payloadStd: 0 },
  fuel: { capacity: 480, burnRated: 90, idleFraction: 0.22 },
  body: { length: 9.6, width: 2.5, height: 2.9 },
  damage: { fragility: 0.95, hardLanding: 6, crash: 20 },
  engine: { powerKW: 370 },
  perf: { topSpeedKmh: 110, reverseKmh: 30, turn: 32 },
  running: { z: [-3.2, -1.8, 1.75, 3.15], track: 2.08, y: -0.85, radius: 0.6, stroke: 0.3, steered: 2 },
  workshop: { reach: 14, pace: 0.6 },
  turret: { y: 1.24, z: -3.75, traverse: 90, elevate: 60, elevMin: -12, elevMax: 55, gunY: 0.42, barrel: 1.6 },
  armor: { front: 10, side: 8, rear: 6, top: 5 },
};

const droneTruck: GroundData = {
  id: 'drone', kind: 'ground', class: 'drone', tracked: false, name: 'M977', designation: 'Drone carrier', role: 'Attack drone truck',
  blurb: 'Eight small exploding drones on launch trays. Park out of sight, then fly them one at a time by camera into whatever you find. The truck has no gun, and nobody watches it while you fly.',
  mass: { empty: 17500, maxTakeoff: 18500, crew: 270, payloadStd: 0 },
  fuel: { capacity: 480, burnRated: 90, idleFraction: 0.22 },
  body: { length: 9.2, width: 2.5, height: 3.0 },
  damage: { fragility: 1.05, hardLanding: 6, crash: 20 },
  engine: { powerKW: 330 },
  perf: { topSpeedKmh: 115, reverseKmh: 32, turn: 33 },
  running: { z: [-3.05, -1.65, 1.65, 3.05], track: 2.08, y: -0.85, radius: 0.6, stroke: 0.3, steered: 2 },
  turret: { y: 2.5, z: 0.0, traverse: 110, elevate: 80, elevMin: -20, elevMax: 85, gunY: 0.3, barrel: 0.5 },
  armor: { front: 10, side: 8, rear: 6, top: 5 },
};

export const JETS: Record<string, JetData> = { f16, f22, f35, a10, b52, ac130 };
export const GROUND: Record<string, GroundData> = { mbt, ifv, lav, spaa, samtruck: samTruck, rocket: rocketTruck, drone: droneTruck, repair: repairTruck, humvee };

export const VEHICLES: Record<string, VehicleSpec> = { ...AIRCRAFT, ...JETS, ...GROUND, ...SOLDIERS, [OSPREY_ID]: OSPREY_FORMS.heli };

/** Vehicles that change shape: the spec for each kind they can be. `VEHICLES` holds the shape they start in. */
export const VEHICLE_FORMS: Record<string, Record<FormKind, VehicleSpec>> = { [OSPREY_ID]: OSPREY_FORMS };
export const canTransform = (id: string): boolean => Object.hasOwn(VEHICLE_FORMS, id);
/** A vehicle's spec in the shape of the given kind (its only one, for everything that keeps its shape). */
export function specFor(id: string, kind: VehicleKind | undefined): VehicleSpec | undefined {
  if (kind && kind !== 'foot' && canTransform(id)) return VEHICLE_FORMS[id][kind];
  return Object.hasOwn(VEHICLES, id) ? VEHICLES[id] : undefined;
}
export const isAdminVehicle = (id: string): boolean => Object.hasOwn(VEHICLES, id) && !!VEHICLES[id].admin;
export const JET_ORDER = ['f16', 'f22', 'f35', 'a10', 'b52', 'ac130'];
export const GROUND_ORDER = ['mbt', 'ifv', 'lav', 'spaa', 'samtruck', 'rocket', 'drone', 'repair', 'humvee'];
export const ADMIN_ORDER = [OSPREY_ID];
export const VEHICLE_ORDER: string[] = [...AIRCRAFT_ORDER, ...JET_ORDER, ...GROUND_ORDER, ...SOLDIER_ORDER, ...ADMIN_ORDER];

/** Menu groups. */
export const VEHICLE_GROUPS: { kind: VehicleKind; label: string; ids: string[] }[] = [
  { kind: 'heli', label: 'Helicopters', ids: [...AIRCRAFT_ORDER] },
  { kind: 'jet', label: 'Jets', ids: JET_ORDER },
  { kind: 'ground', label: 'Ground', ids: GROUND_ORDER },
  { kind: 'foot', label: 'Infantry', ids: SOLDIER_ORDER },
  { kind: 'heli', label: 'Admin', ids: ADMIN_ORDER },
];
