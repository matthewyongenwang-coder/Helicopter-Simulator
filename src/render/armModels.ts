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
  /** The part that comes out in a reload (null: the whole tube is swapped). */
  mag: Part | null;
  /** Where the eye looks through, where the round leaves, and where the hands go. */
  sight: [number, number, number];
  muzzle: [number, number, number];
  right: [number, number, number];
  left: [number, number, number];
  /** The glass of a red-dot sight: its centre and radius. */
  lens?: { at: [number, number, number]; r: number };
}

function rifle(): ArmModel {
  const p: Part[] = [];
  // Receiver, upper with its rail, ejection port and forward assist.
  p.push(box(0.034, 0.05, 0.2, 0, -0.03, -0.02, K.dark), box(0.036, 0.04, 0.21, 0, 0.006, -0.025, K.black), box(0.02, 0.008, 0.2, 0, 0.03, -0.025, K.dark));
  p.push(box(0.003, 0.017, 0.06, 0.0185, 0.004, -0.03, K.steel), tube(0.008, 0.008, 0.02, 0.022, 0.006, 0.055, K.steel, 8));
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
  p.push(tube(0.0215, 0.0215, 0.07, 0, 0.079, -0.02, K.black, 20, true), tube(0.0235, 0.0235, 0.012, 0, 0.079, 0.012, K.dark, 20, true), tube(0.0235, 0.0235, 0.012, 0, 0.079, -0.052, K.dark, 20, true));
  p.push(paint(new THREE.CylinderGeometry(0.0195, 0.0195, 0.07, 20, 1, true).scale(-1, 1, 1).rotateX(Math.PI / 2).translate(0, 0.079, -0.02), K.rubber));
  p.push(paint(new THREE.CylinderGeometry(0.0085, 0.0085, 0.014, 10).translate(0, 0.106, -0.02), K.dark), paint(new THREE.CylinderGeometry(0.0085, 0.0085, 0.014, 10).rotateZ(Math.PI / 2).translate(0.028, 0.079, -0.02), K.dark));
  // Sling loop and a laser box on the rail.
  p.push(box(0.022, 0.024, 0.06, -0.036, 0.008, -0.3, K.tanDark), tube(0.005, 0.005, 0.01, -0.036, 0.01, -0.333, K.glass, 8));
  const mag: Part[] = [];
  for (let i = 0; i < 5; i++) mag.push(box(0.022, 0.036, 0.058, 0, -0.1 - i * 0.031, -0.084 - i * i * 0.0021, i === 4 ? K.black : K.dark, 0.05 + i * 0.045));
  mag.push(box(0.012, 0.01, 0.045, 0, -0.078, -0.08, K.brass));
  return { body: merge(p), mag: merge(mag), sight: [0, 0.079, -0.02], muzzle: [0, 0.004, -0.58], right: [0, -0.09, 0.05], left: [0, -0.045, -0.29], lens: { at: [0, 0.079, -0.028], r: 0.0195 } };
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
  return { body: merge(p), mag: null, sight: [-0.115, 0.1, 0.02], muzzle: [0, 0, -0.45], right: [0, -0.095, -0.02], left: [0, -0.095, -0.2] };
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
  return { body: merge(p), mag: null, sight: [-0.115, 0.1, -0.1], muzzle: [0, 0, -0.62], right: [0, -0.115, -0.06], left: [0, -0.115, -0.21] };
}

const made = new Map<ArmLook, ArmModel>();

/** The model of a weapon (built once and shared). */
export function armModel(look: ArmLook): ArmModel {
  let m = made.get(look);
  if (!m) made.set(look, (m = look === 'rifle' ? rifle() : look === 'launcher' ? launcher() : seeker()));
  return m;
}

/** Gloved hand and sleeve, wrist at the origin, forearm running back and down out of view: `side` 1 right, −1 left. */
export function armGeometry(side: 1 | -1): THREE.BufferGeometry {
  const C = { glove: 0x3a3b31, gloveDark: 0x2a2b24, cloth: 0x6d6a4c, cuff: 0x575640, knuckle: 0x1e1f1b, watch: 0x15171a };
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
  return merge(p);
}
