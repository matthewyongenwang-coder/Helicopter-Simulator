/**
 * The admin vehicle: a tiltrotor that changes shape. One vehicle with three bodies, each an
 * ordinary spec of its kind, so the flight models, HUD and menus treat every shape as what it
 * is: a helicopter with its rotors up, a swing-wing jet with its blades folded away, and a
 * six-wheeled gun truck with its wings swept back along the fuselage.
 *
 * Units and axes as in data/vehicles.ts. The three stand at the same height above the ground,
 * so changing shape on the wheels never drops or lifts it.
 */
import type { AircraftData } from './aircraft';
import type { GroundData, JetData } from './vehicles';

export const OSPREY_ID = 'osprey';

/** Shared by the specs, the model and the damage: where the big parts are, body axes, m. */
export const OSPREY = {
  /** Fuselage nose and tail, half width, belly and roof. */
  nose: -8.5,
  tail: 8.7,
  half: 1.35,
  belly: -1.5,
  roof: 1.05,
  /** Wing hinge: out from the centre line, height, and along the fuselage. */
  hinge: { x: 1.1, y: 1.38, z: -0.6 },
  /** Hinge to nacelle pivot; sweep back in jet and ground shape, degrees. */
  wing: 5.9,
  sweepJet: 28,
  sweepGround: 78,
  /** Nacelle pivot to the rotor hub, and back to the nozzle; rotor radius. */
  hub: 2.9,
  nozzle: 2.3,
  rotor: 5.2,
  blades: 3,
  /** The gun arms: pivot on each flank, arm length, and from the arm's end to the muzzles. They hang low in flight and stand over the roof on the ground. */
  arm: { x: 1.98, y: 0.2, z: -3.3, len: 1.5, reach: 1.9 },
  /** Missile pods on the flanks: tube mouths, and how far the pods tip up on the ground, degrees. */
  pod: { x: 1.68, y: 0.25, z: -0.75, raise: 14 },
} as const;

const mass = { empty: 15000, maxTakeoff: 27400, crew: 360, payloadStd: 1500 };
const fuel = { capacity: 5200, burnRated: 2100, idleFraction: 0.2 };
const damage = { fragility: 0.3, hardLanding: 5.5, crash: 18 };
const label = {
  id: OSPREY_ID, admin: true, name: 'Osprey', designation: 'XV-22 Chimera', role: 'Admin tiltrotor',
  blurb: 'Hovers like a helicopter, folds its rotors to fly as a jet, and drops its wheels to drive. Missiles never run out, and every minigun round lands like a howitzer shell.',
};

/** Rotors up. The two rotors are flown as one disc of the same area; `pair` puts the tips where they really are. */
export const OSPREY_HELI: AircraftData = {
  ...label,
  mass, fuel, damage,
  rotor: { diameter: OSPREY.rotor * 2 * Math.SQRT2, blades: 6, chord: 0.62, tipSpeed: 215, hubHeight: OSPREY.hinge.y + OSPREY.hub, pair: { x: OSPREY.hinge.x + OSPREY.wing, z: OSPREY.hinge.z, diameter: OSPREY.rotor * 2 } },
  tail: { arm: 8, lowSpeedAuthority: 1, interlink: 0.25 },
  engine: { count: 2, powerKW: 13000, spoolTime: 9, responseTau: 0.35 },
  perf: { topSpeedKts: 250, vneKts: 290 },
  handling: { pitchRate: 42, rollRate: 52, yawRate: 58, attTau: 0.15, yawTau: 0.28, collectiveRate: 0.45 },
  autohover: { maxTilt: 46, maxRate: 170, authority: 2.0 },
  body: { length: 17.2, width: 2.7, height: 4.6, sideDrag: 5, vertDrag: 7, gyration: 0.18 },
  gear: { type: 'wheels', points: [[-1.7, -2.2, 2.4], [1.7, -2.2, 2.4], [0, -2.2, -6.2]], stroke: 0.4 },
  hull: [
    [0, -0.55, -7.0, 0.75, 0],
    [0, -0.7, -1.5, 0.95, 0],
    [0, -0.6, 3.6, 0.9, 0],
    [0, 0.5, 8.2, 0.4, 1],
    [-2.9, 1.7, 8.3, 0.35, 1],
    [2.9, 1.7, 8.3, 0.35, 1],
    [-7.0, -0.4, -0.6, 0.5, 0],
    [7.0, -0.4, -0.6, 0.5, 0],
  ],
};

/** Blades folded, wings swept, nozzles lit. */
export const OSPREY_JET: JetData = {
  ...label,
  kind: 'jet',
  mass, fuel, damage,
  body: { length: 17.2, width: 13.8, height: 4.6 },
  wing: { area: 46, span: 13.8, clAlpha: 4.7, cl0: 0.14, clMax: 1.95, alphaStall: 25, aoaLimit: 24, cd0: 0.034, k: 0.085, gearDrag: 0.03, brakeDrag: 0.09 },
  engine: { count: 2, dryKN: 190, abKN: 310, spool: 1.2 },
  handling: { pitchRate: 62, rollRate: 170, yawRate: 24, gLimit: 8, controlSpeed: 70, vectoring: true, rotateKmh: 235 },
  perf: { topSpeedKmh: 1650, ceiling: 15000 },
  gear: { points: [[0, -2.2, -6.2], [-1.7, -2.2, 2.4], [1.7, -2.2, 2.4]], stroke: 0.4 },
  hull: [
    [0, -0.5, -7.2, 0.6],
    [0, -0.75, -1.5, 0.8],
    [0, -0.7, 3.6, 0.8],
    [0, 0.6, 8.2, 0.4],
    [-6.3, 1.3, 2.2, 0.6],
    [6.3, 1.3, 2.2, 0.6],
    [0, 2.6, 8.3, 0.4],
  ],
};

/** Wings swept back along the fuselage, six wheels down, guns over the roof. */
export const OSPREY_GROUND: GroundData = {
  ...label,
  kind: 'ground', class: 'apc', tracked: false,
  mass: { ...mass, payloadStd: 0 }, fuel,
  damage: { ...damage, hardLanding: 8, crash: 24 },
  body: { length: 13.5, width: 5.0, height: 3.4 },
  engine: { powerKW: 1700 },
  perf: { topSpeedKmh: 140, reverseKmh: 50, turn: 32 },
  running: { z: [-5.0, -0.3, 4.4], track: 4.0, y: -1.4, radius: 0.65, stroke: 0.34 },
  turret: { y: OSPREY.arm.y + OSPREY.arm.len, z: OSPREY.arm.z, traverse: 150, elevate: 110, elevMin: -14, elevMax: 85, gunY: 0, barrel: OSPREY.arm.reach },
  armor: { front: 200, side: 120, rear: 80, top: 60 },
};

/** Which shape a change of shape leads to; the names match the kinds of vehicle. */
export type OspreyForm = 'heli' | 'jet' | 'ground';
export const OSPREY_FORMS = { heli: OSPREY_HELI, jet: OSPREY_JET, ground: OSPREY_GROUND } as const;
export const FORM_NAMES: Record<OspreyForm, string> = { heli: 'Helicopter', jet: 'Jet', ground: 'Ground' };

/** When it may change: the ground shape only low and slow, the jet only off the ground. */
export const FORM_RULES = {
  groundAgl: 8,
  groundSpeed: 14,
  /** Fastest the nacelles tilt up and the rotors take over, m/s. */
  rotorSpeed: 60,
  /** The nozzles make up what the wings do not yet lift, m/s: all of it below the first, none past the second. */
  liftFade: [120, 175] as const,
};
