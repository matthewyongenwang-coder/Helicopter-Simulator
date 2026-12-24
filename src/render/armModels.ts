import * as THREE from 'three';
import type { ArmLook } from '../data/arms';
import { bevelBox } from './heliDetail';
import { merge, paint } from './ordnance';

/**
 * Weapons held in the hands, life size, pointing toward −z with the bore on the z axis and the
 * grip near the origin. Vertex coloured, for one material.
 */

const K = { black: 0x1b1d1f, dark: 0x26292b, steel: 0x3a3e41, tan: 0x8a7650, tanDark: 0x6d5c3e, olive: 0x4d5238, oliveDark: 0x3b402b, rubber: 0x141516, glass: 0x0b1a22, yellow: 0xc7a53a, brass: 0x9b7a3c };

type Part = THREE.BufferGeometry;
const box = (w: number, h: number, d: number, x: number, y: number, z: number, col: number, rx = 0, ry = 0, rz = 0): Part =>
  paint(bevelBox(w, h, d).rotateX(rx).rotateY(ry).rotateZ(rz).translate(x, y, z), col);
/** A tube along z, `r1` at the muzzle end. */
const tube = (r0: number, r1: number, len: number, x: number, y: number, z: number, col: number, segs = 14, open = false): Part =>
  paint(new THREE.CylinderGeometry(r1, r0, len, segs, 1, open).rotateX(-Math.PI / 2).translate(x, y, z), col);

export interface ArmModel {
  /** Everything but the magazine. */
  body: Part;
  /** The part that comes out in a reload, or slides (null: the whole tube is swapped). */
  mag: Part | null;
  /** Where the eye looks through, where the round leaves, and where the hands go. */
  sight: [number, number, number];
  muzzle: [number, number, number];
  right: [number, number, number];
  left: [number, number, number];
  /** From the hip: where the grip sits in view, and how it is turned (pitch, yaw, roll). */
  hip: { at: [number, number, number]; turn: [number, number, number] };
  /** How far ahead of the eye the sight sits when aiming. */
  relief: number;
  /** How the left hand is turned, and where it goes to change the magazine. */
  hold: [number, number, number];
  magAt?: [number, number, number];
  /** Worked by hand after every shot: `mag` is the fore-end, which slides. */
  pump?: boolean;
  /** How hard it jumps and how big its flash is, the rifle's being 1. */
  jump: number;
  flash: number;
  /** What cycles with every shot: the slide or the bolt, how far back it goes, and whether it stays there on an empty magazine. */
  bolt?: { part: Part; back: number; locks: boolean };
  /** Where spent cases come out (null: they do not). */
  port: [number, number, number] | null;
  /** The glass of a red-dot sight: its centre and radius. */
  lens?: { at: [number, number, number]; r: number };
}

const RIFLE_HOLD: [number, number, number] = [0.5, 0.3, -0.5];

/** A short tube with a glowing dot in it, on a riser that stands on `base`. */
function redDot(p: Part[], base: number, y: number, z: number): void {
  p.push(box(0.03, 0.014, 0.06, 0, base + 0.007, z, K.black), box(0.018, Math.max(0.006, y - base - 0.03), 0.04, 0, (base + y - 0.012) / 2, z, K.dark));
  p.push(tube(0.0215, 0.0215, 0.046, 0, y, z, K.black, 20, true), tube(0.0235, 0.0235, 0.01, 0, y, z + 0.021, K.dark, 20, true), tube(0.0235, 0.0235, 0.01, 0, y, z - 0.021, K.dark, 20, true));
  p.push(paint(new THREE.CylinderGeometry(0.0195, 0.0195, 0.046, 20, 1, true).scale(-1, 1, 1).rotateX(Math.PI / 2).translate(0, y, z), K.rubber));
  p.push(paint(new THREE.CylinderGeometry(0.0075, 0.0075, 0.014, 10).rotateZ(Math.PI / 2).translate(0.028, y, z), K.dark));
}

/** Rail teeth along the top. */
const rail = (p: Part[], y: number, from: number, to: number) => {
  p.push(box(0.02, 0.008, from - to, 0, y, (from + to) / 2, K.dark));
  for (let z = from - 0.012; z > to; z -= 0.02) p.push(box(0.021, 0.004, 0.006, 0, y + 0.0055, z, K.black));
};

function smg(): ArmModel {
  const p: Part[] = [];
  // A boxy little receiver with the magazine in the grip, a folded foregrip, a wire stock.
  p.push(box(0.04, 0.064, 0.26, 0, 0.002, -0.05, K.dark), box(0.034, 0.03, 0.09, 0, -0.03, -0.12, K.black));
  for (const s of [-1, 1]) p.push(box(0.003, 0.005, 0.2, s * 0.021, 0.018, -0.06, K.black), box(0.003, 0.005, 0.2, s * 0.021, -0.012, -0.06, K.black));
  rail(p, 0.038, 0.07, -0.17);
  p.push(box(0.034, 0.115, 0.05, 0, -0.082, 0.03, K.black, 0.2), box(0.012, 0.004, 0.06, 0, -0.066, -0.025, K.black), box(0.006, 0.02, 0.006, 0, -0.05, -0.014, K.steel, 0.3));
  p.push(box(0.028, 0.085, 0.032, 0, -0.082, -0.15, K.black, -0.06), box(0.03, 0.01, 0.036, 0, -0.126, -0.153, K.rubber, -0.06));
  p.push(tube(0.0085, 0.0085, 0.1, 0, 0.004, -0.225, K.steel, 10), tube(0.0125, 0.0125, 0.045, 0, 0.004, -0.262, K.black, 10));
  for (const s of [-1, 1]) p.push(tube(0.0045, 0.0045, 0.2, s * 0.017, 0.012, 0.17, K.steel, 8));
  p.push(box(0.042, 0.09, 0.014, 0, -0.012, 0.272, K.rubber));
  redDot(p, 0.042, 0.078, -0.03);
  const bolt = [box(0.004, 0.02, 0.05, 0.0205, 0.008, -0.04, K.steel), box(0.03, 0.009, 0.016, 0, 0.03, 0.082, K.steel)];
  const mag = [box(0.021, 0.12, 0.036, 0, -0.125, 0.04, K.steel, 0.2), box(0.024, 0.014, 0.042, 0, -0.186, 0.053, K.black, 0.2)];
  return {
    body: merge(p), mag: merge(mag), sight: [0, 0.078, -0.03], muzzle: [0, 0.004, -0.3], right: [0, -0.076, 0.036], left: [0, -0.07, -0.15], lens: { at: [0, 0.078, -0.036], r: 0.0195 },
    hip: { at: [0.12, -0.135, -0.31], turn: [0.012, 0.035, 0.03] }, relief: 0.2, bolt: { part: merge(bolt), back: 0.036, locks: true }, port: [0.024, 0.008, -0.03], hold: [0, 0.1, 0.05], magAt: [-0.012, -0.2, 0.05], jump: 0.6, flash: 0.7,
  };
}

function shotgun(): ArmModel {
  const p: Part[] = [];
  p.push(box(0.036, 0.06, 0.21, 0, -0.012, -0.02, K.steel), box(0.0375, 0.024, 0.075, 0, 0.0, -0.02, K.black), box(0.012, 0.004, 0.07, 0, -0.068, 0.0, K.black), box(0.006, 0.022, 0.007, 0, -0.053, 0.004, K.steel, 0.3));
  // Barrel over the magazine tube, clamp, bead.
  p.push(tube(0.0125, 0.0115, 0.47, 0, 0.012, -0.35, K.steel, 14), tube(0.0135, 0.0135, 0.4, 0, -0.022, -0.32, K.black, 14), tube(0.0145, 0.0145, 0.02, 0, -0.022, -0.525, K.dark, 14), box(0.03, 0.052, 0.014, 0, -0.005, -0.49, K.dark));
  p.push(box(0.004, 0.012, 0.012, 0, 0.0285, -0.565, K.brass));
  // Stock with a pistol grip, rubber pad, and shells in a side saddle.
  p.push(box(0.034, 0.1, 0.044, 0, -0.082, 0.082, K.tanDark, 0.42), box(0.038, 0.056, 0.15, 0, -0.03, 0.16, K.tan, 0.12), box(0.038, 0.088, 0.09, 0, -0.052, 0.255, K.tan, 0.1), box(0.04, 0.115, 0.018, 0, -0.06, 0.307, K.rubber, 0.05));
  for (let i = 0; i < 5; i++) p.push(paint(new THREE.CylinderGeometry(0.0095, 0.0095, 0.05, 10).translate(-0.028, -0.008, -0.08 + i * 0.022), 0x8c2f22), paint(new THREE.CylinderGeometry(0.0099, 0.0099, 0.014, 10).translate(-0.028, -0.034, -0.08 + i * 0.022), K.brass));
  // A ghost ring behind a post.
  p.push(paint(new THREE.TorusGeometry(0.0095, 0.0022, 8, 20).translate(0, 0.046, 0.06), K.black), box(0.02, 0.02, 0.012, 0, 0.026, 0.06, K.black), box(0.0032, 0.022, 0.006, 0, 0.0345, -0.556, K.brass), box(0.014, 0.008, 0.02, 0, 0.0245, -0.556, K.black));
  const fore = [tube(0.0235, 0.0235, 0.17, 0, -0.02, -0.3, K.tan, 12)];
  for (let i = 0; i < 7; i++) fore.push(tube(0.0246, 0.0246, 0.009, 0, -0.02, -0.235 - i * 0.021, K.tanDark, 12));
  return {
    body: merge(p), mag: merge(fore), pump: true, sight: [0, 0.046, 0.06], muzzle: [0, 0.012, -0.6], right: [0, -0.078, 0.082], left: [0, -0.052, -0.3],
    hip: { at: [0.13, -0.13, -0.33], turn: [0.012, 0.035, 0.03] }, relief: 0.14, port: [0.022, 0.0, -0.02], hold: RIFLE_HOLD, magAt: [0, -0.09, -0.06], jump: 2.8, flash: 1.7,
  };
}

function marksman(): ArmModel {
  const p: Part[] = [];
  p.push(box(0.038, 0.056, 0.23, 0, -0.03, -0.03, K.tanDark), box(0.04, 0.044, 0.25, 0, 0.008, -0.04, K.tan));
  const bolt = [box(0.003, 0.02, 0.07, 0.0205, 0.004, -0.04, K.steel), box(0.034, 0.008, 0.014, 0, 0.026, 0.094, K.black)];
  rail(p, 0.034, 0.08, -0.4);
  p.push(box(0.032, 0.1, 0.044, 0, -0.1, 0.05, K.black, 0.32), box(0.012, 0.004, 0.06, 0, -0.086, -0.012, K.black), box(0.006, 0.02, 0.006, 0, -0.07, -0.006, K.steel, 0.3));
  p.push(tube(0.026, 0.0245, 0.34, 0, 0.004, -0.33, K.tan, 8));
  for (let i = 0; i < 5; i++) for (const s of [-1, 1]) p.push(box(0.004, 0.012, 0.04, s * 0.0235, 0.004, -0.21 - i * 0.056, K.black));
  p.push(tube(0.0105, 0.0095, 0.22, 0, 0.004, -0.6, K.steel, 12), tube(0.0185, 0.0185, 0.19, 0, 0.004, -0.76, K.black, 14));
  // Folded bipod.
  for (const s of [-1, 1]) p.push(tube(0.0055, 0.0055, 0.2, s * 0.02, -0.036, -0.38, K.black, 8));
  p.push(box(0.05, 0.02, 0.03, 0, -0.03, -0.47, K.black));
  // Adjustable stock with a cheek piece.
  p.push(tube(0.016, 0.016, 0.12, 0, 0, 0.15, K.black, 10), box(0.036, 0.07, 0.17, 0, -0.022, 0.25, K.tan), box(0.034, 0.022, 0.11, 0, 0.026, 0.235, K.tanDark), box(0.04, 0.13, 0.018, 0, -0.04, 0.343, K.rubber));
  // The scope: tube, bells, turrets, rings, coated glass.
  const y = 0.082;
  p.push(tube(0.015, 0.015, 0.22, 0, y, -0.05, K.black, 18), tube(0.0265, 0.02, 0.07, 0, y, 0.09, K.black, 20, true), tube(0.017, 0.027, 0.1, 0, y, -0.2, K.black, 20, true), tube(0.0275, 0.0275, 0.008, 0, y, -0.25, K.dark, 20, true));
  p.push(tube(0.024, 0.024, 0.002, 0, y, -0.235, K.glass, 20), tube(0.0195, 0.0195, 0.002, 0, y, 0.11, K.glass, 20));
  p.push(paint(new THREE.CylinderGeometry(0.0115, 0.0115, 0.026, 14).translate(0, y + 0.024, -0.05), K.dark), paint(new THREE.CylinderGeometry(0.0115, 0.0115, 0.026, 14).rotateZ(Math.PI / 2).translate(0.024, y, -0.05), K.dark));
  for (const z of [0.02, -0.12]) p.push(box(0.034, 0.05, 0.022, 0, 0.056, z, K.steel));
  const mag = [box(0.026, 0.115, 0.078, 0, -0.105, -0.086, K.dark, 0.08), box(0.029, 0.014, 0.084, 0, -0.166, -0.091, K.black, 0.08)];
  return {
    body: merge(p), mag: merge(mag), sight: [0, y, 0.1], muzzle: [0, 0.004, -0.86], right: [0, -0.094, 0.054], left: [0, -0.045, -0.3],
    hip: { at: [0.135, -0.145, -0.33], turn: [0.012, 0.035, 0.03] }, relief: 0.07, bolt: { part: merge(bolt), back: 0.055, locks: true }, port: [0.024, 0.004, -0.03], hold: RIFLE_HOLD, magAt: [-0.012, -0.17, -0.09], jump: 2, flash: 0.6,
  };
}

function machinegun(): ArmModel {
  const p: Part[] = [];
  p.push(box(0.05, 0.072, 0.3, 0, -0.018, -0.06, K.dark), box(0.054, 0.026, 0.22, 0, 0.028, -0.07, K.black), box(0.004, 0.026, 0.09, 0.0265, -0.004, -0.09, K.steel));
  const bolt = [box(0.014, 0.01, 0.05, 0.034, -0.03, 0.02, K.steel), box(0.005, 0.018, 0.045, 0.0275, -0.004, -0.09, K.black)];
  rail(p, 0.045, 0.02, -0.17);
  p.push(box(0.032, 0.1, 0.044, 0, -0.1, 0.06, K.black, 0.3), box(0.012, 0.004, 0.06, 0, -0.082, 0.0, K.black), box(0.006, 0.02, 0.006, 0, -0.068, 0.006, K.steel, 0.3));
  // Barrel with its carrying handle and gas tube, vented guard, flash hider, folded bipod.
  p.push(tube(0.013, 0.011, 0.36, 0, 0.012, -0.42, K.steel, 12), tube(0.008, 0.008, 0.26, 0, -0.022, -0.36, K.black, 10), box(0.046, 0.034, 0.2, 0, -0.022, -0.3, K.oliveDark), tube(0.0145, 0.0145, 0.05, 0, 0.012, -0.62, K.black, 12));
  for (let i = 0; i < 5; i++) for (const s of [-1, 1]) p.push(box(0.003, 0.012, 0.022, s * 0.0238, -0.02, -0.225 - i * 0.036, K.black));
  p.push(box(0.012, 0.012, 0.1, 0.045, 0.045, -0.3, K.black, 0, 0, 0.5), box(0.02, 0.01, 0.014, 0.024, 0.034, -0.26, K.black, 0, 0, 0.5));
  for (const s of [-1, 1]) p.push(tube(0.006, 0.006, 0.24, s * 0.028, -0.046, -0.4, K.black, 8));
  p.push(box(0.006, 0.028, 0.008, 0, 0.036, -0.56, K.black));
  // Stock.
  p.push(box(0.042, 0.05, 0.1, 0, -0.012, 0.14, K.black), box(0.04, 0.095, 0.13, 0, -0.036, 0.235, K.black), box(0.044, 0.13, 0.018, 0, -0.045, 0.308, K.rubber));
  // The belt over the feed tray.
  for (let i = 0; i < 6; i++) p.push(paint(new THREE.CylinderGeometry(0.0045, 0.0045, 0.05, 8).rotateX(Math.PI / 2).translate(-0.034 - Math.sin(i * 0.3) * 0.014, 0.014 - i * 0.013, -0.09), K.brass));
  redDot(p, 0.05, 0.09, -0.05);
  const mag = [box(0.085, 0.11, 0.13, -0.022, -0.115, -0.09, K.olive), box(0.088, 0.014, 0.134, -0.022, -0.062, -0.09, K.oliveDark), box(0.05, 0.02, 0.004, -0.022, -0.11, -0.157, K.yellow)];
  return {
    body: merge(p), mag: merge(mag), sight: [0, 0.09, -0.05], muzzle: [0, 0.012, -0.66], right: [0, -0.094, 0.064], left: [0, -0.06, -0.31], lens: { at: [0, 0.09, -0.056], r: 0.0195 },
    hip: { at: [0.14, -0.155, -0.31], turn: [0.012, 0.03, 0.025] }, relief: 0.16, bolt: { part: merge(bolt), back: 0.05, locks: false }, port: [0.03, -0.012, -0.08], hold: RIFLE_HOLD, magAt: [-0.03, -0.18, -0.09], jump: 1.15, flash: 1.25,
  };
}

function pistol(): ArmModel {
  const p: Part[] = [];
  // The slide, with everything on it, runs back over the frame.
  const bolt = [box(0.027, 0.03, 0.185, 0, 0.012, -0.055, K.dark), box(0.002, 0.012, 0.03, 0.0138, 0.018, -0.045, K.steel)];
  p.push(box(0.025, 0.018, 0.15, 0, -0.012, -0.05, K.tanDark), tube(0.0065, 0.0065, 0.08, 0, 0.012, -0.116, K.steel, 10));
  for (let i = 0; i < 6; i++) for (const s of [-1, 1]) bolt.push(box(0.0015, 0.022, 0.003, s * 0.0138, 0.012, 0.012 + i * 0.0055, K.black));
  p.push(box(0.029, 0.1, 0.046, 0, -0.062, 0.022, K.tanDark, 0.22), box(0.012, 0.004, 0.045, 0, -0.046, -0.03, K.tanDark), box(0.012, 0.028, 0.004, 0, -0.032, -0.052, K.tanDark), box(0.005, 0.02, 0.005, 0, -0.03, -0.024, K.black, 0.3));
  // Three-dot sights.
  bolt.push(box(0.0045, 0.01, 0.006, 0, 0.0315, -0.138, K.black), paint(new THREE.CircleGeometry(0.0015, 8).translate(0, 0.0325, -0.1345), 0xe8efe0));
  for (const s of [-1, 1]) bolt.push(box(0.0075, 0.01, 0.006, s * 0.0075, 0.0315, 0.028, K.black), paint(new THREE.CircleGeometry(0.0015, 8).translate(s * 0.0075, 0.0325, 0.0315), 0xe8efe0));
  const mag = [box(0.02, 0.09, 0.032, 0, -0.07, 0.024, K.steel, 0.22), box(0.029, 0.01, 0.05, 0, -0.116, 0.034, K.black, 0.22)];
  return {
    body: merge(p), mag: merge(mag), sight: [0, 0.0345, 0.0], muzzle: [0, 0.012, -0.165], right: [0, -0.078, 0.036], left: [-0.012, -0.09, 0.016],
    hip: { at: [0.09, -0.135, -0.4], turn: [0.02, 0.04, 0.02] }, relief: 0.4, bolt: { part: merge(bolt), back: 0.034, locks: true }, port: [0.014, 0.024, -0.04], hold: [-0.1, -0.1, 0.12], magAt: [-0.012, -0.14, 0.035], jump: 1.3, flash: 0.6,
  };
}

function rifle(): ArmModel {
  const p: Part[] = [];
  // Receiver, upper with its rail, ejection port and forward assist.
  p.push(box(0.034, 0.05, 0.2, 0, -0.03, -0.02, K.dark), box(0.036, 0.04, 0.21, 0, 0.006, -0.025, K.black), box(0.02, 0.008, 0.2, 0, 0.03, -0.025, K.dark));
  const bolt = [box(0.003, 0.017, 0.06, 0.0185, 0.004, -0.03, K.steel), box(0.036, 0.008, 0.014, 0, 0.024, 0.086, K.black)];
  p.push(tube(0.008, 0.008, 0.02, 0.022, 0.006, 0.055, K.steel, 8));
  for (let i = 0; i < 9; i++) p.push(box(0.021, 0.004, 0.006, 0, 0.0355, 0.06 - i * 0.02, K.black));
  // Magazine well, trigger guard, grip.
  p.push(box(0.03, 0.05, 0.066, 0, -0.06, -0.078, K.dark, 0.06), box(0.012, 0.004, 0.06, 0, -0.08, -0.012, K.black), box(0.006, 0.02, 0.006, 0, -0.066, -0.006, K.steel, 0.3));
  p.push(box(0.03, 0.1, 0.042, 0, -0.096, 0.046, K.black, 0.32), box(0.031, 0.01, 0.046, 0, -0.143, 0.062, K.rubber, 0.32));
  // Handguard with rails on four sides, foregrip, barrel, gas block, folded front sight, flash hider.
  p.push(tube(0.024, 0.023, 0.25, 0, 0.004, -0.255, K.tan, 8));
  for (const [x, y, w, h] of [[0, 0.028, 0.02, 0.009], [0, -0.02, 0.02, 0.009], [0.024, 0.004, 0.009, 0.02], [-0.024, 0.004, 0.009, 0.02]] as const) {
    p.push(box(w, h, 0.245, x, y, -0.255, K.tanDark));
    for (let i = 0; i < 11; i++) p.push(box(w * 1.08, h * 1.12, 0.007, x * 1.06, y > 0.01 ? y + 0.002 : y < 0 ? y - 0.002 : y, -0.15 - i * 0.021, K.tan));
  }
  p.push(tube(0.017, 0.014, 0.09, 0, -0.068, -0.3, K.black, 10).rotateX(0));
  p.push(tube(0.0095, 0.0085, 0.16, 0, 0.004, -0.45, K.steel, 10), box(0.022, 0.036, 0.03, 0, 0.014, -0.402, K.black), box(0.006, 0.02, 0.01, 0, 0.04, -0.402, K.black));
  p.push(tube(0.0125, 0.0125, 0.05, 0, 0.004, -0.545, K.black, 10), tube(0.0135, 0.0135, 0.004, 0, 0.004, -0.532, K.steel, 10));
  // Buffer tube, adjustable stock, rubber butt.
  p.push(tube(0.015, 0.015, 0.16, 0, 0.0, 0.16, K.black, 10), box(0.036, 0.052, 0.13, 0, -0.012, 0.225, K.dark), box(0.026, 0.05, 0.09, 0, -0.045, 0.25, K.dark, 0.35), box(0.038, 0.115, 0.016, 0, -0.035, 0.297, K.rubber));
  // Red-dot sight on a riser: a short tube with hoods, a dial and its battery cap.
  p.push(box(0.03, 0.014, 0.06, 0, 0.041, -0.02, K.black), box(0.018, 0.016, 0.04, 0, 0.052, -0.02, K.dark));
  p.push(tube(0.0215, 0.0215, 0.046, 0, 0.079, -0.02, K.black, 20, true), tube(0.0235, 0.0235, 0.012, 0, 0.079, 0.0, K.dark, 20, true), tube(0.0235, 0.0235, 0.012, 0, 0.079, -0.04, K.dark, 20, true));
  p.push(paint(new THREE.CylinderGeometry(0.0195, 0.0195, 0.046, 20, 1, true).scale(-1, 1, 1).rotateX(Math.PI / 2).translate(0, 0.079, -0.02), K.rubber));
  p.push(paint(new THREE.CylinderGeometry(0.0085, 0.0085, 0.014, 10).translate(0, 0.106, -0.02), K.dark), paint(new THREE.CylinderGeometry(0.0085, 0.0085, 0.014, 10).rotateZ(Math.PI / 2).translate(0.028, 0.079, -0.02), K.dark));
  // Sling loop and a laser box on the rail.
  p.push(box(0.022, 0.024, 0.06, -0.036, 0.008, -0.3, K.tanDark), tube(0.005, 0.005, 0.01, -0.036, 0.01, -0.333, K.glass, 8));
  const mag: Part[] = [];
  for (let i = 0; i < 5; i++) mag.push(box(0.022, 0.036, 0.058, 0, -0.1 - i * 0.031, -0.084 - i * i * 0.0021, i === 4 ? K.black : K.dark, 0.05 + i * 0.045));
  mag.push(box(0.012, 0.01, 0.045, 0, -0.078, -0.08, K.brass));
  return { body: merge(p), mag: merge(mag), sight: [0, 0.079, -0.02], muzzle: [0, 0.004, -0.58], right: [0, -0.09, 0.05], left: [0, -0.045, -0.29], lens: { at: [0, 0.079, -0.028], r: 0.0195 },
    hip: { at: [0.13, -0.135, -0.33], turn: [0.012, 0.035, 0.03] }, relief: 0.17, bolt: { part: merge(bolt), back: 0.05, locks: true }, port: [0.022, 0.004, -0.025], hold: RIFLE_HOLD, magAt: [-0.012, -0.165, -0.09], jump: 1, flash: 1 };
}

function launcher(): ArmModel {
  const p: Part[] = [], R = 0.0475;
  p.push(tube(R, R, 0.94, 0, 0, 0.05, K.olive, 20, true), tube(R * 0.9, R * 0.9, 0.93, 0, 0, 0.05, K.rubber, 16));
  // Reinforcing bands, flared venturi and rubber muzzle guard, yellow band, stencilled label.
  for (const z of [-0.28, -0.06, 0.2, 0.36]) p.push(tube(R * 1.07, R * 1.07, 0.022, 0, 0, z, K.oliveDark, 20));
  p.push(tube(R * 1.38, R, 0.075, 0, 0, 0.54, K.oliveDark, 20, true), tube(R * 1.22, R * 1.22, 0.05, 0, 0, -0.41, K.rubber, 20, true), tube(R * 1.02, R * 1.02, 0.016, 0, 0, -0.35, K.yellow, 20));
  p.push(box(0.05, 0.03, 0.16, 0, 0.032, 0.09, K.tan));
  // Shoulder rest, folding grip and trigger housing, sling.
  p.push(box(0.05, 0.02, 0.13, 0, -0.056, 0.17, K.rubber), box(0.024, 0.085, 0.034, 0.0, -0.09, -0.2, K.black, 0.12), box(0.022, 0.085, 0.036, 0, -0.09, -0.02, K.black, 0.2), box(0.026, 0.026, 0.1, 0.035, 0.036, -0.02, K.dark));
  // Pop-up sights on the left: a rear peep and a front post.
  p.push(box(0.01, 0.03, 0.01, -0.046, 0.032, 0.02, K.black), box(0.02, 0.008, 0.005, -0.046, 0.05, 0.02, K.dark), box(0.01, 0.03, 0.01, -0.046, 0.032, -0.25, K.black));
  p.push(box(0.002, 0.012, 0.004, -0.046, 0.052, -0.25, K.yellow));
  // Aimed, the eye looks past the tube: the sight picture itself is on the display.
  return { body: merge(p), mag: null, sight: [-0.115, 0.1, 0.02], muzzle: [0, 0, -0.45], right: [0, -0.095, -0.02], left: [0, -0.095, -0.2],
    hip: { at: [0.17, -0.09, -0.34], turn: [0.02, 0.03, 0] }, relief: 0.36, port: null, hold: [-0.12, 0, 0], jump: 4, flash: 2.6 };
}

function seeker(): ArmModel {
  const p: Part[] = [], R = 0.038;
  p.push(tube(R, R, 1.18, 0, 0, 0.0, K.olive, 18), tube(R * 1.12, R * 1.12, 0.03, 0, 0, -0.59, K.oliveDark, 18), tube(R * 1.12, R * 1.12, 0.04, 0, 0, 0.58, K.oliveDark, 18), tube(R * 0.8, R * 0.8, 0.01, 0, 0, -0.603, K.glass, 18));
  for (const z of [-0.42, 0.12, 0.42]) p.push(tube(R * 1.07, R * 1.07, 0.018, 0, 0, z, K.oliveDark, 18));
  p.push(tube(R * 1.02, R * 1.02, 0.014, 0, 0, -0.5, K.yellow, 18));
  // Gripstock with its trigger, the coolant battery under it, the folded antenna and the sight frame.
  p.push(box(0.05, 0.05, 0.28, 0, -0.055, -0.13, K.oliveDark), box(0.026, 0.1, 0.038, 0, -0.12, -0.06, K.black, 0.22), box(0.03, 0.07, 0.05, 0, -0.11, -0.22, K.black));
  p.push(paint(new THREE.CylinderGeometry(0.024, 0.024, 0.09, 12).rotateX(0.25).translate(0, -0.12, -0.155), K.dark));
  p.push(box(0.075, 0.09, 0.012, 0.055, 0.045, -0.3, K.olive, 0, 0.12));
  for (let i = 0; i < 4; i++) p.push(box(0.004, 0.086, 0.016, 0.028 + i * 0.018, 0.045, -0.302, K.oliveDark, 0, 0.12));
  p.push(box(0.01, 0.03, 0.12, -0.036, 0.034, -0.16, K.black));
  return { body: merge(p), mag: null, sight: [-0.115, 0.1, -0.1], muzzle: [0, 0, -0.62], right: [0, -0.115, -0.06], left: [0, -0.115, -0.21],
    hip: { at: [0.17, -0.07, -0.36], turn: [0.02, 0.03, 0] }, relief: 0.4, port: null, hold: [-0.12, 0, 0], jump: 4, flash: 0 };
}

const MAKE: Record<ArmLook, () => ArmModel> = { rifle, smg, shotgun, marksman, machinegun, pistol, launcher, seeker };
const made = new Map<ArmLook, ArmModel>();

/** The model of a weapon (built once and shared). */
export function armModel(look: ArmLook): ArmModel {
  let m = made.get(look);
  if (!m) made.set(look, (m = MAKE[look]()));
  return m;
}

/** A hand grenade: a frag (round) or smoke (a can with a coloured band). */
export function grenadeGeometry(smoke: boolean): THREE.BufferGeometry {
  const p: Part[] = smoke
    ? [paint(new THREE.CylinderGeometry(0.031, 0.031, 0.12, 12), 0x7d8279), paint(new THREE.CylinderGeometry(0.0316, 0.0316, 0.02, 12).translate(0, 0.03, 0), 0xd8d8cf)]
    : [paint(new THREE.SphereGeometry(0.034, 12, 9).scale(1, 1.12, 1), K.olive), paint(new THREE.CylinderGeometry(0.0345, 0.0345, 0.006, 12), K.oliveDark)];
  const top = smoke ? 0.066 : 0.042;
  p.push(paint(new THREE.CylinderGeometry(0.011, 0.013, 0.024, 8).translate(0, top, 0), K.steel), paint(bevelBox(0.012, 0.075, 0.004).rotateX(0.12).translate(0, top - 0.026, 0.037), K.steel));
  return merge(p);
}

/** Gloved hand and sleeve, wrist at the origin, forearm running back and down out of view: `side` 1 right, −1 left. */
export function armGeometry(side: 1 | -1): THREE.BufferGeometry {
  const C = { glove: 0x3a3b31, gloveDark: 0x2a2b24, cloth: 0xffffff, cuff: 0xc4c4c4, knuckle: 0x1e1f1b, watch: 0x15171a };
  const p: Part[] = [];
  const capsule = (r: number, len: number, x: number, y: number, z: number, col: number, rx = 0, ry = 0, rz = 0) =>
    p.push(paint(new THREE.CapsuleGeometry(r, len, 3, 8).rotateX(rx).rotateY(ry).rotateZ(rz).translate(x, y, z), col));
  // Palm behind the grip, four fingers wrapped round the front, the thumb over the top.
  p.push(paint(bevelBox(0.034, 0.088, 0.06).translate(side * 0.03, 0, 0.012), C.glove), paint(bevelBox(0.014, 0.07, 0.04).translate(side * 0.05, 0.002, 0.004), C.knuckle));
  for (let i = 0; i < 4; i++) {
    const y = 0.033 - i * 0.022, r = 0.0108 - i * 0.0006;
    capsule(r, 0.034, side * 0.036, y, -0.026, C.glove, Math.PI / 2);
    capsule(r, 0.03, side * 0.012, y, -0.05, C.gloveDark, 0, 0, Math.PI / 2);
    capsule(r * 0.95, 0.018, side * -0.018, y, -0.036, C.glove, Math.PI / 2);
  }
  capsule(0.012, 0.04, side * -0.004, 0.052, 0.006, C.glove, Math.PI / 2 - 0.25, side * 0.35);
  // Wrist, cuff and forearm: back, down and out toward the elbow.
  const A = new THREE.Vector3(side * 0.035, -0.012, 0.04), B = new THREE.Vector3(side * 0.15, -0.2, 0.4), d = B.clone().sub(A), len = d.length();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  const ring = (r0: number, r1: number, from: number, to: number, col: number) =>
    p.push(paint(new THREE.CylinderGeometry(r1, r0, (to - from) * len, 12).applyQuaternion(q).translate(A.x + (B.x - A.x) * (from + to) / 2, A.y + (B.y - A.y) * (from + to) / 2, A.z + (B.z - A.z) * (from + to) / 2), col));
  ring(0.03, 0.031, 0, 0.12, C.glove);
  ring(0.036, 0.037, 0.1, 0.17, C.gloveDark);
  ring(0.038, 0.043, 0.16, 0.22, C.cuff);
  ring(0.041, 0.056, 0.2, 1, C.cloth);
  if (side < 0) ring(0.0405, 0.0425, 0.23, 0.3, C.watch);
  const g = merge(p), col = g.attributes.color, stuff = new Float32Array(col.count);
  // The sleeve is the camouflage of everyone else's; what is nearly white is cloth.
  for (let i = 0; i < col.count; i++) stuff[i] = col.getX(i) > 0.5 ? 2 : 0;
  g.setAttribute('stuff', new THREE.BufferAttribute(stuff, 1));
  return g;
}
