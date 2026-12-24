import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ArmLook } from '../data/arms';
import { armModel } from './armModels';
import { paint } from './ordnance';

/**
 * What soldiers look like: a body for each class, and the arms with a weapon in them, apart, so any
 * class can hold any weapon. Everyone is 1.8 m tall and faces −z. The shader that moves them is in
 * squadView.ts; this file only says which limb each corner belongs to.
 */

/** Parts of a soldier the shader moves. */
export const enum Limb {
  Body = 0,
  ThighL = 1,
  ThighR = 2,
  ShinL = 3,
  ShinR = 4,
  Arms = 5,
  /** The weapon: with the arms, but slung on the chest when they need both hands. */
  Gun = 5.25,
  Head = 6,
}

/** What a corner is made of: the shader colours it to match. */
export const enum Stuff {
  Plain = 0,
  /** A band in the team's colour. */
  Team = 1,
  /** Camouflage cloth: the vertex colour only darkens it. */
  Cloth = 2,
  /** Skin, a different tone for each soldier. */
  Skin = 3,
  /** Gun metal and hard plastic: a little shine. */
  Metal = 4,
}

/** Heights of the hip and knee joints. */
export const HIP = 0.93, KNEE = 0.5;

/** The classes, by the ids in soldiers.ts. */
export const ROLES = ['rifleman', 'medic', 'engineer', 'marksman', 'gunner'] as const;
export type Role = (typeof ROLES)[number];
export const roleOf = (id: string): Role => (ROLES as readonly string[]).includes(id) ? (id as Role) : 'rifleman';

const C = {
  // Cloth is a shade of the camouflage, not a colour of its own.
  cloth: 0xffffff, clothDark: 0xd2d2d2, cover: 0xeeeeee,
  vest: 0x5a5840, pouch: 0x67634a, web: 0x3f3f30, strap: 0x2c2d26,
  boot: 0x4a3b2a, sole: 0x1f1b17, pad: 0x33342c, glove: 0x3a3b31,
  skin: 0xffffff, lens: 0x14181a, shell: 0x5d5c45, black: 0x1c1e20,
  gun: 0x222527, steel: 0x43474a, tan: 0x857250, tanDark: 0x6a5a3c, olive: 0x4d5238, brass: 0xa9843c,
  green: 0x1f7a4a, white: 0xe8e6dc, cord: 0xb8622a, scarf: 0x8d7f5c, wood: 0x7a5a36,
};

type V = [number, number, number];
/** A cross-section of a lofted shape: height, half width, half depth, and where its middle is. */
type Ring = [y: number, rx: number, rz: number, z?: number, x?: number];

/** A smooth skin over cross-sections stacked up y. `square` 2 is an ellipse, higher is boxier. */
function loft(rings: Ring[], segs = 10, square = 2): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [], e = 2 / square;
  const bend = (v: number) => Math.sign(v) * Math.abs(v) ** e;
  for (const [y, rx, rz, z = 0, x = 0] of rings) for (let i = 0; i < segs; i++) {
    const a = ((i + 0.5) / segs) * Math.PI * 2;
    pos.push(x + rx * bend(Math.cos(a)), y, z + rz * bend(Math.sin(a)));
  }
  for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < segs; i++) {
    const a = r * segs + i, b = r * segs + ((i + 1) % segs);
    idx.push(a, a + segs, b, b, a + segs, b + segs);
  }
  for (const [r, flip] of [[0, false], [rings.length - 1, true]] as const) {
    const [y, , , z = 0, x = 0] = rings[r], mid = pos.length / 3;
    pos.push(x, y, z);
    for (let i = 0; i < segs; i++) {
      const a = r * segs + i, b = r * segs + ((i + 1) % segs);
      if (flip) idx.push(mid, b, a);
      else idx.push(mid, a, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A stuffed pouch or pack: a box with soft edges, centred on the origin. */
const pad = (w: number, h: number, d: number, soft = 0.8): THREE.BufferGeometry => {
  const a = w / 2, b = h / 2, c = d / 2, lip = Math.min(a, b, c) * 0.35;
  return loft([[-b, a * soft, c * soft], [-b + lip, a, c], [b - lip, a, c], [b, a * soft, c * soft]], 8, 5);
};
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const rod = (r0: number, r1: number, len: number, segs = 7) => new THREE.CylinderGeometry(r1, r0, len, segs);
/** A cylinder along z, `r1` at the muzzle end. */
const bore = (r0: number, r1: number, len: number, segs = 7) => rod(r0, r1, len, segs).rotateX(-Math.PI / 2);
const at = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => g.rotateX(rx).rotateY(ry).rotateZ(rz).translate(x, y, z);
const UP = new THREE.Vector3(0, 1, 0);
/** Something built up y, laid from `a` toward `b`. */
const lay = (g: THREE.BufferGeometry, a: V, b: V) => {
  const A = new THREE.Vector3(...a), d = new THREE.Vector3(...b).sub(A).normalize();
  return g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d)).translate(A.x, A.y, A.z);
};
const gap = (a: V, b: V) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Collects parts, each with its colour, limb and stuff. */
class Kit {
  private parts: THREE.BufferGeometry[] = [];
  put(g: THREE.BufferGeometry, col: number, limb: number, stuff: Stuff = Stuff.Plain): void {
    const p = paint(g, col), n = p.attributes.position.count;
    for (const name of Object.keys(p.attributes)) if (!['position', 'normal', 'color'].includes(name)) p.deleteAttribute(name);
    p.setAttribute('limb', new THREE.BufferAttribute(new Float32Array(n).fill(limb), 1));
    p.setAttribute('stuff', new THREE.BufferAttribute(new Float32Array(n).fill(stuff), 1));
    this.parts.push(p);
  }
  /** All of it in one, still with every triangle's own corners. */
  loose(): THREE.BufferGeometry {
    const g = mergeGeometries(this.parts, false)!;
    for (const p of this.parts) p.dispose();
    return g;
  }
}

/** Everything a body has whatever the class: legs, boots, trunk, neck and face. `bulk` widens the trunk. */
function frame(k: Kit, bulk: number): void {
  for (const s of [-1, 1]) {
    const thigh = s < 0 ? Limb.ThighL : Limb.ThighR, shin = s < 0 ? Limb.ShinL : Limb.ShinR, x = s * 0.098;
    k.put(loft([[0.45, 0.05, 0.055, 0, x], [0.5, 0.064, 0.07, -0.004, x], [0.6, 0.07, 0.078, -0.004, x], [0.76, 0.083, 0.094, 0, x], [0.9, 0.09, 0.108, 0.004, s * 0.092], [0.97, 0.08, 0.1, 0.006, s * 0.085]]), C.cloth, thigh, Stuff.Cloth);
    // Trousers bloused over the boot, the calf fuller behind.
    k.put(loft([[0.24, 0.046, 0.05, 0.012, x], [0.275, 0.063, 0.068, 0.012, x], [0.32, 0.061, 0.066, 0.014, x], [0.4, 0.062, 0.071, 0.014, x], [0.48, 0.059, 0.064, 0.002, x], [0.55, 0.05, 0.055, 0, x]]), C.clothDark, shin, Stuff.Cloth);
    // Boot: shaft, then the foot from heel to toe, on a dark sole.
    k.put(loft([[0.06, 0.045, 0.058, 0.014, x], [0.13, 0.044, 0.054, 0.014, x], [0.26, 0.051, 0.056, 0.012, x]], 8), C.boot, shin);
    k.put(loft([[-0.078, 0.034, 0.03, 0.055], [-0.064, 0.043, 0.046, 0.064], [0.03, 0.043, 0.048, 0.068], [0.115, 0.05, 0.033, 0.053], [0.175, 0.045, 0.024, 0.044], [0.195, 0.028, 0.013, 0.036]], 9, 2.8).rotateX(-Math.PI / 2).translate(x, 0, -0.004), C.boot, shin);
    k.put(loft([[0, 0.043, 0.135, -0.056, x], [0.024, 0.047, 0.147, -0.056, x]], 10, 2.6), C.sole, shin);
  }
  const b = bulk;
  k.put(loft([[0.83, 0.1, 0.09], [0.88, 0.155, 0.112, 0.004], [0.96, 0.165, 0.118, 0.004], [1.05, 0.152 * b, 0.105 * b]], 12), C.cloth, Limb.Body, Stuff.Cloth);
  k.put(loft([[1.0, 0.15 * b, 0.102 * b], [1.12, 0.152 * b, 0.102 * b], [1.26, 0.176 * b, 0.118 * b], [1.38, 0.19 * b, 0.112 * b, 0.006], [1.445, 0.158 * b, 0.088, 0.01], [1.49, 0.085, 0.07, 0.012], [1.505, 0.06, 0.06, 0.01]], 14, 2.3), C.cloth, Limb.Body, Stuff.Cloth);
  k.put(loft([[1.47, 0.058, 0.062, 0.006], [1.6, 0.05, 0.056, -0.004]], 9), C.skin, Limb.Body, Stuff.Skin);
  // Collar.
  k.put(loft([[1.472, 0.075, 0.078, 0.008], [1.515, 0.068, 0.07, 0.004]], 10), C.clothDark, Limb.Body, Stuff.Cloth);
  // The face: chin, jaw, cheeks, brow, with a nose and ears.
  k.put(loft([[1.532, 0.026, 0.03, -0.056], [1.545, 0.046, 0.058, -0.03], [1.575, 0.061, 0.078, -0.014], [1.62, 0.07, 0.091, -0.006], [1.67, 0.075, 0.098, 0], [1.73, 0.073, 0.095, 0.004], [1.775, 0.05, 0.066, 0.006]], 12, 2.15), C.skin, Limb.Head, Stuff.Skin);
  k.put(loft([[1.6, 0.012, 0.012, -0.1], [1.612, 0.016, 0.02, -0.098], [1.655, 0.008, 0.01, -0.094]], 6), C.skin, Limb.Head, Stuff.Skin);
  for (const s of [-1, 1]) k.put(loft([[1.6, 0.006, 0.01, 0.006, s * 0.073], [1.63, 0.01, 0.018, 0.01, s * 0.077], [1.655, 0.008, 0.014, 0.012, s * 0.077]], 6), C.skin, Limb.Head, Stuff.Skin);
  // Mouth and eyes, only a shadow each.
  k.put(loft([[1.634, 0.05, 0.012, -0.0835], [1.645, 0.054, 0.014, -0.0835], [1.656, 0.05, 0.012, -0.083]], 8, 2.6), 0x6b4f48, Limb.Head, Stuff.Skin);
  k.put(at(box(0.034, 0.005, 0.006), 0, 1.578, -0.0895), 0xb08a80, Limb.Head, Stuff.Skin);
  k.put(at(pad(0.31 * b, 0.05, 0.235 * b, 0.96), 0, 1.03, 0.002), C.strap, Limb.Body);
  k.put(at(box(0.05, 0.036, 0.01), 0, 1.03, -0.12 * b), C.black, Limb.Body, Stuff.Metal);
}

/** Dark ballistic glasses. */
const glasses = (k: Kit) => {
  k.put(loft([[1.632, 0.068, 0.02, -0.082], [1.648, 0.073, 0.026, -0.08], [1.668, 0.074, 0.024, -0.078]], 10, 3), C.lens, Limb.Head, Stuff.Metal);
};

/** A helmet shell. `low` is where it ends over the ears: a high cut leaves them bare. */
function helmet(k: Kit, low: number, cover: boolean): void {
  k.put(loft([[low, 0.1, 0.122, 0.014], [1.7, 0.104, 0.129, 0.008], [1.745, 0.103, 0.127, 0.006], [1.785, 0.09, 0.111, 0.006], [1.815, 0.062, 0.078, 0.008], [1.83, 0.025, 0.032, 0.01]], 14, 2.15), cover ? C.cover : C.shell, Limb.Head, cover ? Stuff.Cloth : Stuff.Plain);
  // The brim over the eyes, and the team's band round it.
  k.put(loft([[1.688, 0.084, 0.03, -0.1], [1.706, 0.088, 0.034, -0.102]], 10, 2.6), cover ? C.clothDark : C.shell, Limb.Head, cover ? Stuff.Cloth : Stuff.Plain);
  k.put(loft([[1.713, 0.1055, 0.1305, 0.0075], [1.717, 0.107, 0.132, 0.0072], [1.737, 0.1068, 0.1316, 0.0065], [1.741, 0.105, 0.1295, 0.0062]], 14, 2.15), C.white, Limb.Head, Stuff.Team);
  // Straps down to the chin.
  for (const s of [-1, 1]) {
    k.put(lay(loft([[0, 0.0045, 0.009], [0.13, 0.0045, 0.009]], 4), [s * 0.086, 1.685, 0.0], [s * 0.043, 1.55, -0.05]), C.strap, Limb.Head);
    k.put(lay(loft([[0, 0.0045, 0.008], [0.1, 0.0045, 0.008]], 4), [s * 0.086, 1.685, 0.07], [s * 0.068, 1.585, -0.02]), C.strap, Limb.Head);
  }
  k.put(at(box(0.07, 0.014, 0.02), 0, 1.543, -0.068), C.strap, Limb.Head);
}

/** The night-sight mount on the front of a helmet, side rails, and hearing protection with a boom microphone. */
function headset(k: Kit): void {
  k.put(at(box(0.036, 0.042, 0.016), 0, 1.75, -0.122, -0.2), C.black, Limb.Head, Stuff.Metal);
  for (const s of [-1, 1]) {
    k.put(at(box(0.008, 0.018, 0.1), s * 0.105, 1.705, 0.01), C.black, Limb.Head);
    k.put(at(rod(0.036, 0.03, 0.03, 9), s * 0.092, 1.645, 0.014, 0, 0, s * -Math.PI / 2), C.olive, Limb.Head);
  }
  k.put(lay(rod(0.004, 0.004, 0.09, 4).translate(0, 0.045, 0), [-0.095, 1.625, -0.005], [-0.045, 1.572, -0.09]), C.black, Limb.Head);
  k.put(at(pad(0.07, 0.035, 0.03), 0, 1.72, 0.142), C.black, Limb.Head);
}

/** A plate carrier: front and back plates, shoulder straps and side bands. `bulk` as for the frame. */
function carrier(k: Kit, b: number, col = C.vest): void {
  const front = loft([[1.08, 0.115 * b, 0.022, -0.105 * b], [1.1, 0.135 * b, 0.032, -0.108 * b], [1.3, 0.138 * b, 0.034, -0.12 * b], [1.385, 0.1 * b, 0.028, -0.108 * b], [1.4, 0.085 * b, 0.02, -0.1 * b]], 10, 4);
  const back = loft([[1.08, 0.115 * b, 0.022, 0.105 * b], [1.1, 0.135 * b, 0.032, 0.108 * b], [1.3, 0.138 * b, 0.034, 0.12 * b], [1.41, 0.1 * b, 0.028, 0.108 * b], [1.425, 0.085 * b, 0.02, 0.1 * b]], 10, 4);
  k.put(front, col, Limb.Body);
  k.put(back, col, Limb.Body);
  k.put(loft([[1.1, 0.165 * b, 0.108 * b], [1.115, 0.17 * b, 0.112 * b], [1.215, 0.18 * b, 0.12 * b], [1.23, 0.175 * b, 0.116 * b]], 12, 2.4), C.web, Limb.Body);
  for (const s of [-1, 1]) k.put(loft([[1.37, 0.026, 0.026, -0.1 * b, s * 0.092 * b], [1.455, 0.03, 0.03, -0.055, s * 0.1], [1.482, 0.03, 0.036, 0.01, s * 0.1], [1.45, 0.03, 0.028, 0.075, s * 0.1], [1.38, 0.026, 0.026, 0.105 * b, s * 0.092 * b]], 6, 3.5), col, Limb.Body);
}

/** Magazine pouches in a row across the front, magazines showing. */
function mags(k: Kit, n: number, z: number, y = 1.15): void {
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * 0.082;
    k.put(at(pad(0.074, 0.12, 0.044), x, y, z), C.pouch, Limb.Body);
    k.put(at(box(0.052, 0.04, 0.02), x, y + 0.068, z), C.black, Limb.Body);
  }
}

/** A white cross on green, laid flat on something: `ry` turns it to face that way. */
function cross(k: Kit, size: number, x: number, y: number, z: number, ry: number, limb: number): void {
  const face = (w: number, h: number, up: number, col: number) => k.put(box(w, h, 0.004).translate(0, 0, up).rotateY(ry).translate(x, y, z), col, limb);
  face(size, size, 0, C.green);
  face(size * 0.72, size * 0.24, 0.0025, C.white);
  face(size * 0.24, size * 0.72, 0.0025, C.white);
}

/** Hard knee pads on both legs. */
const kneePads = (k: Kit) => {
  for (const s of [-1, 1]) {
    k.put(loft([[0.43, 0.034, 0.012, -0.058, s * 0.098], [0.455, 0.052, 0.022, -0.06, s * 0.098], [0.53, 0.054, 0.024, -0.062, s * 0.098], [0.555, 0.038, 0.012, -0.058, s * 0.098]], 8, 3), C.pad, s < 0 ? Limb.ShinL : Limb.ShinR);
    k.put(loft([[0.478, 0.066, 0.07, 0, s * 0.098], [0.5, 0.066, 0.07, 0, s * 0.098]], 8), C.strap, s < 0 ? Limb.ShinL : Limb.ShinR);
  }
};
/** A pouch on the outside of a thigh. */
const thighPouch = (k: Kit, s: 1 | -1, w: number, h: number, col: number) => k.put(at(pad(0.05, h, w), s * 0.2, 0.74, 0), col, s < 0 ? Limb.ThighL : Limb.ThighR);
/** A holstered pistol on the right thigh. */
const holster = (k: Kit) => {
  k.put(at(pad(0.034, 0.17, 0.06), 0.196, 0.78, -0.005, 0.08), C.black, Limb.ThighR);
  k.put(at(box(0.024, 0.07, 0.036), 0.2, 0.885, 0.022, 0.3), C.gun, Limb.ThighR, Stuff.Metal);
};

const DRESS: Record<Role, (k: Kit) => void> = {
  /** Line infantry: high-cut helmet and headset, magazines across the chest, a small pack, a tube across the back. */
  rifleman(k) {
    frame(k, 1);
    helmet(k, 1.69, false);
    headset(k);
    glasses(k);
    carrier(k, 1);
    mags(k, 3, -0.168);
    k.put(at(pad(0.12, 0.05, 0.03), 0, 1.32, -0.158), C.pouch, Limb.Body);
    k.put(at(pad(0.27, 0.32, 0.13), 0, 1.27, 0.2), C.vest, Limb.Body);
    k.put(at(pad(0.2, 0.14, 0.05), 0, 1.2, 0.28), C.pouch, Limb.Body);
    // The radio on the left shoulder strap, its aerial bent back over the shoulder.
    k.put(at(pad(0.05, 0.11, 0.04), -0.155, 1.3, -0.12), C.black, Limb.Body);
    k.put(lay(rod(0.005, 0.003, 0.42, 4).translate(0, 0.21, 0), [-0.11, 1.36, 0.17], [-0.17, 1.78, 0.26]), C.black, Limb.Body);
    // A disposable launcher slung across the pack.
    const tube = (g: THREE.BufferGeometry, col: number) => k.put(g.rotateZ(-0.72).translate(0.02, 1.27, 0.335), col, Limb.Body);
    tube(rod(0.042, 0.042, 0.82, 10), C.olive);
    for (const y of [-0.41, 0.41]) tube(rod(0.052, 0.05, 0.05, 10).translate(0, y, 0), C.black);
    tube(rod(0.0435, 0.0435, 0.025, 10).translate(0, 0.3, 0), C.brass);
    thighPouch(k, -1, 0.11, 0.15, C.pouch);
    holster(k);
  },
  /** A big square aid bag with a cross on it, more pouches than magazines, a rolled litter on top. */
  medic(k) {
    frame(k, 0.98);
    helmet(k, 1.65, true);
    for (const s of [-1, 1]) cross(k, 0.05, s * 0.106, 1.68, 0.03, s * Math.PI / 2, Limb.Head);
    carrier(k, 0.98, C.pouch);
    k.put(at(pad(0.13, 0.12, 0.05), -0.07, 1.15, -0.165), C.vest, Limb.Body);
    k.put(at(pad(0.13, 0.12, 0.05), 0.07, 1.15, -0.165), C.vest, Limb.Body);
    cross(k, 0.062, -0.07, 1.15, -0.193, Math.PI, Limb.Body);
    // Shears and a tourniquet on the chest, where a hand finds them.
    k.put(at(box(0.02, 0.09, 0.012), 0.06, 1.31, -0.162, 0, 0, 0.3), C.cord, Limb.Body);
    k.put(at(pad(0.09, 0.035, 0.03), -0.05, 1.32, -0.16), C.black, Limb.Body);
    k.put(at(pad(0.33, 0.4, 0.17), 0, 1.25, 0.22), C.pouch, Limb.Body);
    cross(k, 0.17, 0, 1.28, 0.306, 0, Limb.Body);
    for (const s of [-1, 1]) k.put(at(pad(0.06, 0.24, 0.12), s * 0.185, 1.2, 0.21), C.vest, Limb.Body);
    k.put(at(rod(0.052, 0.052, 0.42, 9), 0, 1.5, 0.21, 0, 0, Math.PI / 2), C.scarf, Limb.Body);
    for (const s of [-1, 1]) k.put(at(rod(0.0545, 0.0545, 0.02, 9), s * 0.12, 1.5, 0.21, 0, 0, Math.PI / 2), C.strap, Limb.Body);
    thighPouch(k, -1, 0.13, 0.17, C.pouch);
    thighPouch(k, 1, 0.13, 0.17, C.pouch);
    cross(k, 0.07, 0.227, 0.75, 0, Math.PI / 2, Limb.ThighR);
    cross(k, 0.07, -0.227, 0.75, 0, -Math.PI / 2, Limb.ThighL);
  },
  /** Goggles, knee pads and tools: a shovel and cutters on the back, a coil of cord at the hip. */
  engineer(k) {
    frame(k, 1.02);
    helmet(k, 1.66, false);
    k.put(loft([[1.742, 0.07, 0.022, -0.124], [1.755, 0.08, 0.03, -0.122], [1.785, 0.078, 0.028, -0.112], [1.797, 0.066, 0.018, -0.104]], 10, 3.2), C.black, Limb.Head);
    k.put(loft([[1.753, 0.068, 0.012, -0.145], [1.785, 0.064, 0.012, -0.134]], 8, 3.2), C.brass, Limb.Head, Stuff.Metal);
    k.put(at(rod(0.016, 0.016, 0.05, 7), 0.112, 1.715, -0.03, Math.PI / 2), C.black, Limb.Head, Stuff.Metal);
    carrier(k, 1.02, C.tanDark);
    // Tool pouches, a tape measure's worth of pockets, and charges in their wrappers.
    for (const [x, w] of [[-0.09, 0.075], [0, 0.085], [0.09, 0.075]] as const) k.put(at(pad(w, 0.13, 0.06), x, 1.14, -0.172), C.tan, Limb.Body);
    for (const x of [-0.045, 0, 0.045]) k.put(at(box(0.036, 0.1, 0.024), x, 1.315, -0.162), C.scarf, Limb.Body);
    k.put(at(box(0.15, 0.014, 0.03), 0, 1.315, -0.163), C.black, Limb.Body);
    k.put(at(pad(0.3, 0.34, 0.12), 0, 1.24, 0.195), C.tanDark, Limb.Body);
    // Shovel, blade up, and bolt cutters, handles up, crossed behind.
    const tool = (g: THREE.BufferGeometry, tilt: number, z: number, col: number, stuff: Stuff = Stuff.Plain) => k.put(g.rotateZ(tilt).translate(0, 1.26, z), col, Limb.Body, stuff);
    tool(rod(0.014, 0.014, 0.62), 0.38, 0.272, C.wood);
    tool(loft([[0.27, 0.03, 0.006], [0.31, 0.075, 0.008], [0.42, 0.072, 0.008], [0.49, 0.02, 0.005]], 8, 2.6), 0.38, 0.272, C.steel, Stuff.Metal);
    tool(rod(0.03, 0.03, 0.02, 6).rotateZ(Math.PI / 2).scale(1.5, 1, 1).translate(0, -0.31, 0), 0.38, 0.272, C.wood);
    for (const s of [-1, 1]) tool(rod(0.011, 0.011, 0.44, 6).rotateZ(s * 0.05).translate(s * 0.022, 0.12, 0), -0.45, 0.292, C.cord);
    tool(box(0.055, 0.12, 0.022).translate(0, -0.15, 0), -0.45, 0.292, C.steel, Stuff.Metal);
    // The coil.
    for (const y of [0, 0.02]) k.put(at(new THREE.TorusGeometry(0.075, 0.012, 5, 12), -0.195 - y, 0.93, 0.03, 0, Math.PI / 2), C.cord, Limb.Body);
    kneePads(k);
    thighPouch(k, 1, 0.12, 0.17, C.tan);
  },
  /** A wide-brimmed hat instead of a helmet, a scarf, strips of cloth on the shoulders, very little to carry. */
  marksman(k) {
    frame(k, 0.95);
    // The hat: crown, brim drooping at the sides, band in the team's colour.
    k.put(loft([[1.7, 0.093, 0.116, 0.004], [1.76, 0.092, 0.113, 0.004], [1.8, 0.086, 0.104, 0.004], [1.812, 0.06, 0.075, 0.004]], 14), C.cover, Limb.Head, Stuff.Cloth);
    const brim = loft([[1.7, 0.17, 0.19, 0], [1.712, 0.172, 0.192, 0], [1.716, 0.09, 0.112, 0.004]], 16), p = brim.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) - Math.max(0, Math.abs(p.getX(i)) - 0.09) * 0.32 + Math.max(0, p.getZ(i) - 0.1) * -0.2);
    brim.computeVertexNormals();
    k.put(brim, C.clothDark, Limb.Head, Stuff.Cloth);
    k.put(loft([[1.714, 0.0945, 0.1175, 0.004], [1.718, 0.0955, 0.1185, 0.004], [1.738, 0.0955, 0.118, 0.004], [1.742, 0.0935, 0.1155, 0.004]], 14), C.white, Limb.Head, Stuff.Team);
    // The scarf, wound up over the chin.
    k.put(loft([[1.44, 0.11, 0.1, 0.002], [1.475, 0.118, 0.112, -0.006], [1.515, 0.092, 0.098, -0.01], [1.55, 0.078, 0.09, -0.008], [1.57, 0.07, 0.08, -0.002]], 12), C.scarf, Limb.Body);
    k.put(loft([[1.525, 0.05, 0.06, -0.03], [1.55, 0.066, 0.084, -0.02], [1.58, 0.074, 0.094, -0.014], [1.615, 0.0755, 0.1, -0.012], [1.632, 0.073, 0.099, -0.008]], 12), C.scarf, Limb.Head);
    k.put(lay(loft([[0, 0.05, 0.02], [0.1, 0.06, 0.02], [0.17, 0.015, 0.012]], 6), [0.03, 1.47, -0.105], [0.05, 1.3, -0.15]), C.scarf, Limb.Body);
    // A light chest rig on crossed straps.
    for (const s of [-1, 1]) k.put(lay(box(0.03, 0.34, 0.012).translate(0, 0.17, 0), [s * -0.09, 1.14, 0.118], [s * 0.1, 1.46, 0.07]), C.web, Limb.Body);
    k.put(loft([[1.1, 0.155, 0.112], [1.105, 0.16, 0.115], [1.2, 0.168, 0.122], [1.205, 0.163, 0.118]], 12, 2.4), C.web, Limb.Body);
    for (const x of [-0.1, -0.034, 0.034, 0.1]) k.put(at(pad(0.06, 0.1, 0.036), x, 1.155, -0.128 + Math.abs(x) * 0.12), C.pouch, Limb.Body);
    // Strips of garnish over the shoulders and down the back, no two the same length.
    for (let i = 0; i < 34; i++) {
      const r = (n: number) => (Math.sin(i * 91.7 + n * 47.3) * 43758.5) % 1, u = Math.abs(r(1)), v = Math.abs(r(2)), w = Math.abs(r(3));
      const a = Math.PI * (0.02 + 0.96 * ((i + 0.5) / 34)), row = i % 3, y = 1.455 - row * 0.085;
      const x = Math.cos(a) * (0.165 + row * 0.022), z = Math.sin(a) * (0.09 + row * 0.03) + 0.015;
      k.put(lay(loft([[0, 0.02, 0.005], [0.07 + 0.05 * u, 0.017, 0.006], [0.12 + 0.08 * u, 0.003, 0.003]], 4), [x, y, z], [x * 1.22 + (v - 0.5) * 0.06, y - 0.16, z * 1.3 + 0.02]), [C.olive, C.scarf, C.pouch, C.tanDark][Math.floor(w * 4)], Limb.Body);
    }
    // A sleeping mat across the small of the back.
    k.put(at(rod(0.055, 0.055, 0.34, 9), 0, 1.06, 0.16, 0, 0, Math.PI / 2), C.olive, Limb.Body);
    holster(k);
  },
  /** The heavy one: collar and shoulder plates, a belt of rounds across the chest, ammunition at both hips. */
  gunner(k) {
    const b = 1.1;
    frame(k, b);
    helmet(k, 1.64, true);
    headset(k);
    // Goggles down.
    k.put(loft([[1.622, 0.066, 0.024, -0.084], [1.635, 0.078, 0.034, -0.082], [1.675, 0.079, 0.034, -0.08], [1.686, 0.07, 0.024, -0.076]], 10, 3), C.black, Limb.Head);
    k.put(loft([[1.636, 0.066, 0.012, -0.112], [1.674, 0.066, 0.012, -0.11]], 8, 3), C.lens, Limb.Head, Stuff.Metal);
    carrier(k, b);
    k.put(loft([[1.455, 0.115, 0.118, 0.004], [1.47, 0.122, 0.124, 0.004], [1.535, 0.108, 0.116, -0.002], [1.54, 0.094, 0.1, -0.002]], 12), C.vest, Limb.Body);
    for (const s of [-1, 1]) k.put(lay(loft([[0, 0.042, 0.06], [0.03, 0.062, 0.084], [0.12, 0.066, 0.084], [0.14, 0.05, 0.066]], 9, 2.8), [s * 0.195, 1.478, 0.005], [s * 0.27, 1.31, 0.0]), C.vest, Limb.Body);
    // Groin plate.
    k.put(loft([[0.83, 0.05, 0.012, -0.135], [0.86, 0.075, 0.02, -0.14], [1.0, 0.085, 0.022, -0.142], [1.02, 0.07, 0.015, -0.138]], 8, 3.4), C.vest, Limb.Body);
    // The belt, from the left shoulder to the right hip: links and brass, side by side.
    for (let i = 0; i < 15; i++) {
      const t = i / 14, x = -0.12 + t * 0.255, y = 1.42 - t * 0.3, z = -0.158 - 0.016 * Math.sin(t * Math.PI);
      k.put(at(rod(0.0095, 0.0085, 0.062, 5), x, y, z, 0, 0, -0.86), C.brass, Limb.Body, Stuff.Metal);
      k.put(at(rod(0.0055, 0.002, 0.02, 5).translate(0, 0.04, 0), x, y, z, 0, 0, -0.86), C.cord, Limb.Body, Stuff.Metal);
    }
    for (const s of [-1, 1]) {
      k.put(at(pad(0.09, 0.16, 0.15), s * 0.205, 1.0, 0.02), C.olive, Limb.Body);
      k.put(at(pad(0.095, 0.03, 0.155), s * 0.205, 1.075, 0.02), C.vest, Limb.Body);
    }
    k.put(at(pad(0.35, 0.44, 0.19), 0, 1.24, 0.24), C.vest, Limb.Body);
    k.put(at(pad(0.26, 0.17, 0.07), 0, 1.13, 0.36), C.pouch, Limb.Body);
    // The spare barrel in its bag, standing above the shoulder.
    k.put(at(rod(0.032, 0.032, 0.6, 8), 0.2, 1.32, 0.25, 0, 0, -0.06), C.web, Limb.Body);
    k.put(at(rod(0.013, 0.013, 0.1, 7), 0.22, 1.66, 0.25, 0, 0, -0.06), C.steel, Limb.Body, Stuff.Metal);
    kneePads(k);
  },
};

/** The body of a class, without arms: 3300 to 4300 triangles. */
export function bodyGeometry(role: Role): THREE.BufferGeometry {
  const k = new Kit();
  DRESS[role](k);
  return finish(k.loose());
}

/** Darken what faces down or lies in a fold, then share the corners that are alike. */
function finish(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.attributes.normal, c = g.attributes.color, limb = g.attributes.limb;
  for (let i = 0; i < c.count; i++) {
    if (limb.getX(i) >= 4.9 && limb.getX(i) < 5.9) continue;
    const s = 0.86 + 0.14 * Math.min(1, n.getY(i) + 1);
    c.setXYZ(i, c.getX(i) * s, c.getY(i) * s, c.getZ(i) * s);
  }
  const out = mergeVertices(g, 1e-5);
  g.dispose();
  out.computeBoundingSphere();
  return out;
}

/* ---- Arms and weapons ------------------------------------------------------------ */

/** A weapon in the hands: where it is, which way it points (pitch and yaw), and both shoulders. */
interface Pose {
  gun: V;
  pitch: number;
  yaw: number;
  right: V;
  left: V;
  /** Which way the elbows fall. */
  poleR: V;
  poleL: V;
}
/** At rest across the chest, muzzle down to the left. */
const REST: Pose = { gun: [0.03, 1.21, -0.28], pitch: -0.24, yaw: 0.62, right: [0.2, 1.425, 0.005], left: [-0.2, 1.425, 0.005], poleR: [0.8, -0.75, 0.55], poleL: [-0.75, -0.8, 0.3] };
/** In the shoulder, the eye behind the sight, the body turned side on. */
const AIMED: Pose = { gun: [0.066, 1.527, -0.29], pitch: 0, yaw: 0, right: [0.175, 1.43, 0.1], left: [-0.165, 1.425, -0.1], poleR: [0.75, -1, 0.1], poleL: [-0.3, -1, 0.05] };

/** Weapon models for a soldier seen from outside: simple, but each its own shape. Hands in the weapon's own axes. */
interface Held {
  build: (put: (g: THREE.BufferGeometry, col: number) => void) => void;
  right: V;
  left: V;
  /** Moved from the usual place, at rest and aimed. */
  rest?: V;
  aimed?: V;
}
const grip = (z: number, tilt = 0.3) => at(box(0.03, 0.1, 0.044), 0, -0.095, z, tilt);
const dot = (put: (g: THREE.BufferGeometry, col: number) => void, z: number, y = 0.06) => {
  put(at(box(0.026, 0.026, 0.05), 0, y - 0.017, z), C.gun);
  put(at(bore(0.021, 0.021, 0.045, 8), 0, y + 0.012, z), C.black);
};
const HELD: Record<Exclude<ArmLook, 'launcher' | 'seeker'>, Held> = {
  rifle: {
    build(put) {
      put(at(box(0.036, 0.075, 0.215), 0, -0.012, -0.02), C.gun);
      put(at(bore(0.026, 0.025, 0.25, 8), 0, 0.004, -0.25), C.tan);
      put(at(bore(0.0095, 0.0085, 0.17, 6), 0, 0.004, -0.45), C.steel);
      put(at(bore(0.013, 0.013, 0.05, 6), 0, 0.004, -0.55), C.black);
      put(at(box(0.026, 0.09, 0.06), 0, -0.095, -0.082, 0.08), C.gun);
      put(at(box(0.025, 0.08, 0.056), 0, -0.165, -0.098, 0.24), C.black);
      put(grip(0.048), C.black);
      put(at(bore(0.015, 0.015, 0.16, 6), 0, 0, 0.16), C.black);
      put(at(box(0.036, 0.08, 0.12), 0, -0.022, 0.235), C.gun);
      put(at(box(0.038, 0.115, 0.016), 0, -0.035, 0.3), C.black);
      put(at(rod(0.014, 0.016, 0.075, 6), 0, -0.055, -0.3), C.black);
      dot(put, -0.02);
    },
    right: [0, -0.09, 0.052], left: [0, -0.045, -0.29],
  },
  smg: {
    build(put) {
      put(at(box(0.042, 0.07, 0.27), 0, 0, -0.05), C.gun);
      put(at(bore(0.011, 0.011, 0.12, 6), 0, 0.004, -0.24), C.black);
      put(grip(0.03, 0.2), C.black);
      put(at(box(0.022, 0.09, 0.036), 0, -0.18, 0.05, 0.2), C.steel);
      put(at(box(0.028, 0.085, 0.032), 0, -0.075, -0.15, -0.06), C.black);
      for (const s of [-1, 1]) put(at(box(0.007, 0.007, 0.19), s * 0.016, 0.012, 0.17), C.steel);
      put(at(box(0.042, 0.09, 0.014), 0, -0.012, 0.265), C.black);
      dot(put, -0.03, 0.064);
    },
    right: [0, -0.08, 0.034], left: [0, -0.075, -0.15], rest: [0.0, 0.0, 0.03],
  },
  shotgun: {
    build(put) {
      put(at(box(0.036, 0.064, 0.21), 0, -0.012, -0.02), C.steel);
      put(at(bore(0.0125, 0.0115, 0.48, 7), 0, 0.012, -0.35), C.gun);
      put(at(bore(0.0135, 0.0135, 0.4, 7), 0, -0.022, -0.32), C.black);
      put(at(bore(0.026, 0.026, 0.17, 8), 0, -0.02, -0.3), C.tan);
      put(grip(0.084, 0.42), C.tanDark);
      put(at(box(0.036, 0.07, 0.17), 0, -0.032, 0.17, 0.1), C.tan);
      put(at(box(0.038, 0.1, 0.07), 0, -0.052, 0.27, 0.06), C.tan);
      put(at(box(0.04, 0.115, 0.018), 0, -0.06, 0.31), C.black);
      put(at(box(0.016, 0.044, 0.11), -0.026, -0.01, -0.035), 0x8c2f22);
      put(at(box(0.004, 0.012, 0.012), 0, 0.0285, -0.565), C.brass);
    },
    right: [0, -0.078, 0.082], left: [0, -0.045, -0.3],
  },
  marksman: {
    build(put) {
      put(at(box(0.04, 0.08, 0.24), 0, -0.012, -0.035), C.tan);
      put(at(bore(0.027, 0.025, 0.35, 8), 0, 0.004, -0.33), C.tan);
      put(at(bore(0.0105, 0.0095, 0.2, 6), 0, 0.004, -0.59), C.steel);
      put(at(bore(0.0195, 0.0195, 0.2, 8), 0, 0.004, -0.76), C.black);
      put(at(box(0.028, 0.12, 0.08), 0, -0.105, -0.088, 0.08), C.black);
      put(grip(0.052), C.black);
      put(at(bore(0.016, 0.016, 0.12, 6), 0, 0, 0.15), C.black);
      put(at(box(0.036, 0.1, 0.17), 0, -0.012, 0.25), C.tanDark);
      put(at(box(0.04, 0.13, 0.018), 0, -0.04, 0.343), C.black);
      for (const s of [-1, 1]) put(at(box(0.01, 0.01, 0.2), s * 0.02, -0.036, -0.38), C.black);
      // The long scope.
      put(at(bore(0.016, 0.016, 0.22, 8), 0, 0.082, -0.05), C.black);
      put(at(bore(0.018, 0.03, 0.1, 9), 0, 0.082, -0.2), C.black);
      put(at(bore(0.028, 0.02, 0.07, 9), 0, 0.082, 0.09), C.black);
      put(at(box(0.024, 0.05, 0.13), 0, 0.05, -0.05), C.steel);
      put(at(rod(0.012, 0.012, 0.03, 6), 0, 0.106, -0.05), C.black);
    },
    right: [0, -0.094, 0.054], left: [0, -0.045, -0.3], aimed: [0, -0.012, -0.02],
  },
  machinegun: {
    build(put) {
      put(at(box(0.054, 0.094, 0.31), 0, -0.008, -0.06), C.gun);
      put(at(bore(0.014, 0.012, 0.36, 7), 0, 0.012, -0.42), C.steel);
      put(at(bore(0.017, 0.017, 0.055, 7), 0, 0.012, -0.62), C.black);
      put(at(box(0.05, 0.04, 0.2), 0, -0.022, -0.3), C.olive);
      put(at(bore(0.008, 0.008, 0.26, 5), 0, -0.026, -0.42), C.black);
      put(grip(0.062), C.black);
      put(at(box(0.042, 0.055, 0.12), 0, -0.012, 0.14), C.black);
      put(at(box(0.042, 0.105, 0.13), 0, -0.036, 0.235), C.black);
      put(at(box(0.044, 0.13, 0.018), 0, -0.045, 0.308), C.black);
      for (const s of [-1, 1]) put(at(box(0.012, 0.012, 0.25), s * 0.03, -0.05, -0.41), C.black);
      put(at(box(0.014, 0.014, 0.11), 0.045, 0.045, -0.3, 0, 0, 0.5), C.black);
      // The box of a hundred, with the belt coming up out of it.
      put(at(box(0.09, 0.12, 0.135), -0.022, -0.115, -0.09), C.olive);
      for (let i = 0; i < 5; i++) put(at(box(0.007, 0.009, 0.05), -0.036 - Math.sin(i * 0.5) * 0.012, 0.02 - i * 0.014, -0.09), C.brass);
      dot(put, -0.05, 0.072);
    },
    right: [0, -0.094, 0.064], left: [0, -0.05, -0.31], rest: [0.01, -0.03, 0.0], aimed: [0, -0.008, 0],
  },
  pistol: {
    build(put) {
      put(at(box(0.028, 0.034, 0.19), 0, 0.012, -0.055), C.gun);
      put(at(box(0.026, 0.02, 0.15), 0, -0.012, -0.05), C.tanDark);
      put(at(box(0.03, 0.1, 0.046), 0, -0.062, 0.022, 0.22), C.tanDark);
      put(at(box(0.012, 0.004, 0.045), 0, -0.046, -0.03), C.tanDark);
    },
    right: [0, -0.07, 0.03], left: [-0.03, -0.085, 0.012], rest: [-0.03, -0.05, -0.06], aimed: [-0.03, 0.045, -0.26],
  },
};

/** Where the elbow is, for an arm of these two lengths from shoulder to hand. */
function elbow(s: V, h: V, a: number, b: number, pole: V): V {
  const S = new THREE.Vector3(...s), d = new THREE.Vector3(...h).sub(S), far = d.length(), len = Math.min(far, (a + b) * 0.995);
  d.normalize();
  const along = (a * a - b * b + len * len) / (2 * len), out = Math.sqrt(Math.max(0, a * a - along * along));
  const p = new THREE.Vector3(...pole), side = p.addScaledVector(d, -p.dot(d)).normalize();
  return S.addScaledVector(d, along).addScaledVector(side, out).toArray();
}

/** The arms with a weapon in them, in one pose. */
function holding(look: ArmLook, aim: boolean): THREE.BufferGeometry {
  const k = new Kit(), tube = look === 'launcher' || look === 'seeker', base = aim ? AIMED : REST;
  const m = tube ? armModel(look) : null, held = tube ? null : HELD[look as keyof typeof HELD];
  const off = (aim ? held?.aimed : held?.rest) ?? [0, 0, 0];
  // A tube lies on the shoulder; at rest it hangs across the chest like a rifle.
  const gun: V = tube && aim ? [0.185, 1.545, -0.2] : [base.gun[0] + off[0], base.gun[1] + off[1], base.gun[2] + off[2]];
  const place = <T extends THREE.BufferGeometry>(g: T) => g.rotateX(base.pitch).rotateY(base.yaw).translate(gun[0], gun[1], gun[2]);
  const point = (v: V): V => new THREE.Vector3(...v).applyAxisAngle(new THREE.Vector3(1, 0, 0), base.pitch).applyAxisAngle(UP, base.yaw).add(new THREE.Vector3(...gun)).toArray();
  const right = m?.right ?? held!.right, left = m?.left ?? held!.left;
  for (const [s, shoulder, h, pole] of [[1, base.right, point(right), base.poleR], [-1, base.left, point(left), base.poleL]] as const) {
    const e = elbow(shoulder, h, 0.285, 0.27, pole), up = gap(shoulder, e), fore = gap(e, h) - 0.03;
    // Shoulder and sleeve in one, then the forearm, a cuff, and the gloved hand round the grip.
    k.put(lay(loft([[-0.055, 0.03, 0.034], [-0.03, 0.062, 0.068], [0.03, 0.071, 0.076], [0.12, 0.059, 0.062], [up - 0.02, 0.048, 0.05], [up + 0.03, 0.036, 0.038]], 9), shoulder, e), C.cloth, Limb.Arms, Stuff.Cloth);
    k.put(lay(loft([[-0.03, 0.035, 0.037], [0.0, 0.049, 0.05], [0.08, 0.049, 0.049], [fore - 0.03, 0.036, 0.037], [fore, 0.033, 0.034]], 9), e, h), C.clothDark, Limb.Arms, Stuff.Cloth);
    k.put(lay(loft([[fore - 0.035, 0.037, 0.038], [fore + 0.005, 0.036, 0.037]], 8), e, h), C.glove, Limb.Arms);
    k.put(lay(loft([[up * 0.36, 0.0665, 0.071], [up * 0.38, 0.0675, 0.072], [up * 0.56, 0.0615, 0.065], [up * 0.58, 0.06, 0.063]], 10), shoulder, e), C.white, Limb.Arms, Stuff.Team);
    const [hx, hy, hz] = s > 0 ? right : left;
    k.put(place(at(pad(0.062, 0.092, 0.074, 0.72), hx + s * 0.008, hy, hz)), C.glove, Limb.Arms);
    k.put(place(at(pad(0.05, 0.07, 0.034, 0.7), hx - s * 0.006, hy - 0.004, hz - 0.045)), C.pad, Limb.Arms);
  }
  if (m) k.put(place(m.body.clone()), C.olive, Limb.Gun);
  else held!.build((g, col) => k.put(place(g), col, Limb.Gun, Stuff.Metal));
  return k.loose();
}

/**
 * Arms and weapon, 900 to 1900 triangles. `position` is the weapon at rest across the chest; `raised` and
 * `raisedN` are the same corners with it in the shoulder, for the shader to go between.
 */
export function heldGeometry(look: ArmLook): THREE.BufferGeometry {
  const g = holding(look, false), up = holding(look, true);
  g.setAttribute('raised', up.attributes.position);
  g.setAttribute('raisedN', up.attributes.normal);
  return finish(g);
}

/* ---- Cloth ------------------------------------------------------------------------ */

const CLOTH_VERT = /* glsl */ `
varying float vStuff;
varying float vWho;
varying vec3 vRest;
`;
const CLOTH_FRAG = /* glsl */ `
varying float vStuff;
varying float vWho;
varying vec3 vRest;
float clothHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float clothNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(clothHash(i), clothHash(i + vec3(1, 0, 0)), f.x), mix(clothHash(i + vec3(0, 1, 0)), clothHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(clothHash(i + vec3(0, 0, 1)), clothHash(i + vec3(1, 0, 1)), f.x), mix(clothHash(i + vec3(0, 1, 1)), clothHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
// Four colours in soft-edged patches, wider than they are tall. Far off they run together into one.
vec3 camouflage(vec3 p, float who) {
  vec3 mean = vec3(0.150, 0.138, 0.075);
  float far = smoothstep(0.012, 0.05, length(fwidth(p)));
  if (far > 0.99) return mean;
  vec3 q = p * vec3(9.0, 15.0, 9.0) + who * 31.0;
  float a = clothNoise(q) * 0.7 + clothNoise(q * 2.3 + 4.0) * 0.3, b = clothNoise(q * 1.25 + 19.0) * 0.7 + clothNoise(q * 3.1 + 7.0) * 0.3;
  vec3 c = vec3(0.196, 0.172, 0.098);
  c = mix(c, vec3(0.090, 0.105, 0.047), smoothstep(0.50, 0.55, a));
  c = mix(c, vec3(0.098, 0.066, 0.036), smoothstep(0.58, 0.62, b));
  c = mix(c, vec3(0.300, 0.262, 0.165), smoothstep(0.68, 0.71, clothNoise(q * vec3(1.6, 2.2, 1.6) + 41.0)));
  // The weave, only close up.
  c *= 0.95 + 0.1 * clothHash(floor(p * 420.0)) * (1.0 - smoothstep(0.0008, 0.003, length(fwidth(p))));
  return mix(c, mean, far);
}
vec3 skinTone(float who) {
  float t = fract(who * 5.77);
  return mix(mix(vec3(0.50, 0.29, 0.19), vec3(0.33, 0.17, 0.10), smoothstep(0.0, 0.55, t)), vec3(0.10, 0.048, 0.028), smoothstep(0.55, 1.0, t));
}
`;

/**
 * Make a vertex-coloured material draw soldiers: camouflage where there is cloth, skin where there is skin, a little shine
 * on metal. `who` is GLSL for the number that makes each soldier different (0 to 1).
 */
export function clothe(sh: { vertexShader: string; fragmentShader: string }, who: string): void {
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>\nattribute float stuff;${CLOTH_VERT}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\nvStuff = stuff;\nvWho = ${who};\nvRest = position;`);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>\n${CLOTH_FRAG}`)
    .replace('#include <color_fragment>', '#include <color_fragment>\nif (vStuff > 1.5 && vStuff < 2.5) diffuseColor.rgb = vColor.rgb * camouflage(vRest, vWho);\nelse if (vStuff > 2.5 && vStuff < 3.5) diffuseColor.rgb = vColor.rgb * skinTone(vWho);')
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nif (vStuff > 3.5) roughnessFactor = 0.5;\nelse if (vStuff > 2.5) roughnessFactor = 0.7;');
}
