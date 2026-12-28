import { canopy, inlet, propellerBlade } from './jetHardware';
import { JetPaint } from './jetPaint';
import { airfoilGeo, mirrorX } from './jetWing';
import * as THREE from 'three';
import type { Station } from '../data/aircraftVisual';
import { OSPREY_HELI, OSPREY_ID } from '../data/osprey';
import { isFoot, isGround, isJet, kindOf, type FormKind, type GroundData, type JetData, type VehicleSpec } from '../data/vehicles';
import { LOADOUTS } from '../data/weapons';
import { OspreyJoints } from '../sim/ospreyJoints';
import type { CockpitFrame } from './cockpit';
import { bevelBox, hullSide, PartBatch, skinTextures, stationAt } from './heliDetail';
import { buildHeliModel, loft, type HeliModel } from './heliModel';
import { bombGeometry, merge, paint as tint } from './ordnance';
import { buildOspreyModel, restOsprey, type OspreyMotion, type OspreyParts } from './ospreyModel';
import { CrewStation, GunshipDeck, JetCockpit, jetTub, type CrewGeo } from './vehicleInteriors';
import { bodyGeometry, clothe, heldGeometry, roleOf, Stuff } from './soldierModel';
import { weather } from './weathering';
import { buildB52Model } from './b52Model';
import { buildA10Model } from './a10Model';
import { lavBody, type BodyKit } from './lavModel';
import { carrierBody, wreckerBody } from './truckModels';

/**
 * Models for the jets and ground vehicles. They return the helicopter model's
 * shape (so shared code can pose, scorch and light any vehicle) with the rotor
 * parts empty, plus their own moving parts.
 *
 * Built like the helicopters: a lofted, panelled and riveted skin (jets) or a
 * cast and welded armour skin with chipped paint and dust (ground vehicles),
 * and a few hundred small parts (hatches, periscopes, bolts, track links,
 * lights, antennas, stowage) merged per material so they cost a handful of draws.
 */
export interface VehicleModel extends HeliModel {
  kind: 'heli' | 'jet' | 'ground' | 'foot';
  /** Ground: turret (rotation.y), gun cradle (rotation.x), road wheels, and the muzzle point. */
  turret?: THREE.Group;
  gun?: THREE.Group;
  wheels?: { obj: THREE.Object3D; x: number; z: number; y: number; /** Share of the steering lock it turns through. */ steers: number }[];
  /** Propellers of a vehicle that swims: they turn about z while it is afloat. */
  screws?: THREE.Object3D[];
  /** Jets: gear legs (scaled by travel), afterburner flames, elevons and rudders. */
  gear?: THREE.Group;
  flames?: THREE.Mesh[];
  /** Pitch/roll surfaces: `userData.side` −1 left / +1 right, `userData.roll` and `userData.pitch` how much they follow each. */
  elevons?: THREE.Object3D[];
  rudders?: THREE.Object3D[];
  /** Bombs on their racks: `userData.kind` is the bomb's kind, `userData.n` its place in that type's release order. */
  bombs?: THREE.Object3D[];
  /** Bomb bay doors, hinged along their outer edges: `userData.side` −1 left / +1 right. */
  bayDoors?: THREE.Object3D[];
  /** Radar antennas that turn while the engine runs. */
  spinners?: THREE.Object3D[];
  /** Rotary gun barrel clusters: they spin up about their own axis (z) while the gun fires. */
  gatlings?: THREE.Object3D[];
  /** Propellers: the blades (turned about z) and the disc they blur into at speed. */
  props?: { blades: THREE.Object3D; blur: THREE.Mesh }[];
  /** Ground: the interior view's eye in turret axes, and in body axes as the turret turns (kept by the game). */
  crewLocal?: THREE.Vector3;
  crewEye?: THREE.Vector3;
  /** Where the gunner's sight looks from, when that is not the crew's eye. */
  sightEye?: THREE.Vector3;
  /** The admin Osprey: its moving parts, posed by `poseOsprey` in every shape. */
  osprey?: { parts: OspreyParts; motion: OspreyMotion; blur: THREE.MeshBasicMaterial; flame: THREE.MeshBasicMaterial };
  /** What the interior view hides (by default the shell). */
  hideInside?: THREE.Object3D[];
}

type V3 = [number, number, number];
const E = (x = 0, y = 0, z = 0) => new THREE.Euler(x, y, z);
const P = (x: number, y: number, z: number) => ({ x, y, z });

/** Small parts, merged per material and parent. */
export class Kit {
  readonly batch = new PartBatch();
  box(p: THREE.Object3D, m: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
    this.batch.add(bevelBox(w, h, d), m, p, P(x, y, z), E(rx, ry, rz));
  }
  /** A cylinder along an axis: 'y' up, 'x' with `rTop` toward +X, 'z' with `rTop` toward −Z (forward). */
  cyl(p: THREE.Object3D, m: THREE.Material, rTop: number, rBot: number, len: number, x: number, y: number, z: number, axis: 'x' | 'y' | 'z' = 'y', segs = 12, rx = 0, ry = 0, rz = 0): void {
    const g = new THREE.CylinderGeometry(rTop, rBot, len, segs);
    if (axis === 'z') g.rotateX(-Math.PI / 2);
    else if (axis === 'x') g.rotateZ(-Math.PI / 2);
    this.batch.add(g, m, p, P(x, y, z), E(rx, ry, rz));
  }
  sphere(p: THREE.Object3D, m: THREE.Material, r: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, segs = 12): void {
    this.batch.add(new THREE.SphereGeometry(r, segs, Math.max(6, segs >> 1)), m, p, P(x, y, z), undefined, P(sx, sy, sz));
  }
  geo(p: THREE.Object3D, m: THREE.Material, g: THREE.BufferGeometry, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s?: V3): void {
    this.batch.add(g, m, p, P(x, y, z), E(rx, ry, rz), s ? P(s[0], s[1], s[2]) : undefined);
  }
  /** A thin rod between two points. */
  rod(p: THREE.Object3D, m: THREE.Material, r: number, a: V3, b: V3, segs = 6): void {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    const g = new THREE.CylinderGeometry(r, r, len, segs);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len)));
    this.batch.add(g, m, p, P((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2));
  }
}

/** An empty rotor set, so the shared animation code has something to touch. */
export function noRotor() {
  const hidden = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const g = new THREE.PlaneGeometry(0.01, 0.01);
  return {
    rotor: new THREE.Group(), blades: new THREE.Object3D(), rotorBlur: new THREE.Mesh(g, hidden),
    tailRotor: new THREE.Group(), tailBlades: new THREE.Object3D(), tailBlur: new THREE.Mesh(g, hidden.clone()),
    bladeTilts: [] as THREE.Group[], droop: 0,
  };
}

/** Nav lights (red, green, white), a beacon and a landing light, at the given points. */
export function lights(parent: THREE.Object3D, at: [V3, V3, V3], beaconAt: V3, size = 0.08) {
  const navLights = [0xff2a1a, 0x1aff4a, 0xffffff].map((c) => new THREE.MeshBasicMaterial({ color: c }));
  const bulb = new THREE.SphereGeometry(size, 10, 8);
  at.forEach((p, i) => {
    const m = new THREE.Mesh(bulb, navLights[i]);
    m.position.set(...p);
    parent.add(m);
  });
  const beacon = new THREE.MeshBasicMaterial({ color: 0xff2010 });
  const b = new THREE.Mesh(bulb, beacon);
  b.position.set(...beaconAt);
  parent.add(b);
  const landingLight = new THREE.SpotLight(0xfff2d8, 0, 260, 0.5, 0.55, 1.2);
  return { navLights, beacon, landingLight };
}

/** A flat planform (outline in x/z, body axes) given thickness. */
export function plateGeo(outline: [number, number][], thick: number): THREE.BufferGeometry {
  const s = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, z)));
  const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: true, bevelThickness: thick * 0.4, bevelSize: Math.min(thick * 0.6, 0.06), bevelSegments: 2, steps: 1 });
  g.rotateX(Math.PI / 2).translate(0, thick / 2, 0);
  g.computeVertexNormals();
  return g;
}

export function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

export function finish(root: THREE.Group, kit: Kit): THREE.MeshStandardMaterial[] {
  kit.batch.flush();
  const mats = new Set<THREE.MeshStandardMaterial>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const mat = m.material as THREE.MeshStandardMaterial;
    const lit = !!mat.isMeshStandardMaterial;
    m.castShadow = lit && !mat.transparent;
    m.receiveShadow = lit;
    if (lit && !mat.transparent) mats.add(mat);
  });
  return [...mats];
}

/** A small deterministic random sequence. */
function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The black inside of a bore or exhaust (per model, so scorching one wreck leaves others alone). */
export const sootMaterial = () => new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 1, metalness: 0 });

// ---- Armour skin ---------------------------------------------------------------------------

type ArmourTex = { map: THREE.CanvasTexture; bump: THREE.CanvasTexture; rough: THREE.CanvasTexture };
const armourCache = new Map<string, ArmourTex>();

/**
 * The ground vehicles' skin: cast and rolled steel under matte paint. Mottled
 * paint, chips worn through to primer and bare metal, dust and rain streaks
 * running down, weld beads and bolt rows; a three-colour disruptive pattern
 * for the green vehicles. Same 4 m tile as the aircraft skin (boxUV).
 */
function armourTextures(camo: boolean): ArmourTex {
  const key = camo ? 'camo' : 'plain';
  const hit = armourCache.get(key);
  if (hit) return hit;
  const S = 1024, rnd = rng(camo ? 0x51a3 : 0x7e21);
  const mk = (fill: string) => {
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d')!;
    g.fillStyle = fill;
    g.fillRect(0, 0, S, S);
    return { c, g };
  };
  const col = mk(camo ? 'rgb(74,86,50)' : 'rgb(240,236,228)');
  const bump = mk('rgb(128,128,128)');
  const rough = mk('rgb(225,225,225)');
  const wrap = (x: number, y: number, r: number, f: (x: number, y: number) => void) => {
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
      if (x + ox + r < 0 || x + ox - r > S || y + oy + r < 0 || y + oy - r > S) continue;
      f(x + ox, y + oy);
    }
  };
  if (camo) {
    // Disruptive pattern: large blobs of brown and black over the green.
    for (const [rgb, n] of [['72,58,38', 26], ['32,32,27', 18]] as const) {
      for (let i = 0; i < n; i++) {
        const cx = rnd() * S, cy = rnd() * S, k = 9, R = 60 + rnd() * 100;
        const pts: [number, number][] = [];
        for (let j = 0; j < k; j++) {
          const a = (j / k) * Math.PI * 2, r = R * (0.55 + rnd() * 0.6);
          pts.push([Math.cos(a) * r * 1.6, Math.sin(a) * r]);
        }
        wrap(cx, cy, R * 2, (x, y) => {
          col.g.fillStyle = `rgb(${rgb})`;
          col.g.beginPath();
          const mid = (j: number) => [(pts[j % k][0] + pts[(j + 1) % k][0]) / 2, (pts[j % k][1] + pts[(j + 1) % k][1]) / 2];
          const m0 = mid(0);
          col.g.moveTo(x + m0[0], y + m0[1]);
          for (let j = 1; j <= k; j++) {
            const m = mid(j);
            col.g.quadraticCurveTo(x + pts[j % k][0], y + pts[j % k][1], x + m[0], y + m[1]);
          }
          col.g.closePath();
          col.g.fill();
        });
      }
    }
  }
  // Mottled paint.
  for (let i = 0; i < 1400; i++) {
    const x = rnd() * S, y = rnd() * S, r = 6 + rnd() * rnd() * 80;
    const dark = rnd() < 0.7, a = 0.02 + rnd() * 0.05;
    wrap(x, y, r, (px, py) => {
      for (const [g, rgb] of [[col.g, dark ? '30,26,20' : '255,250,235'], [rough.g, dark ? '255,255,255' : '160,160,160']] as const) {
        const gr = g.createRadialGradient(px, py, 0, px, py, r);
        gr.addColorStop(0, `rgba(${rgb},${a})`);
        gr.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = gr;
        g.fillRect(px - r, py - r, r * 2, r * 2);
      }
    });
  }
  // Streaks: dust and rain run down the sides (v follows height on side faces).
  for (let i = 0; i < 260; i++) {
    const x = rnd() * S, y = rnd() * S, len = 30 + rnd() * 160, w = 1 + rnd() * 5;
    const gr = col.g.createLinearGradient(x, y, x, y - len);
    gr.addColorStop(0, `rgba(70,58,40,${0.05 + rnd() * 0.1})`);
    gr.addColorStop(1, 'rgba(70,58,40,0)');
    col.g.fillStyle = gr;
    col.g.fillRect(x, y - len, w, len);
  }
  // Chips: worn through to dark primer or bare steel.
  for (let i = 0; i < 380; i++) {
    const x = rnd() * S, y = rnd() * S, r = 0.8 + rnd() * rnd() * 5;
    const bareSteel = rnd() < 0.35;
    col.g.fillStyle = bareSteel ? 'rgba(120,120,116,0.55)' : 'rgba(40,38,32,0.65)';
    col.g.beginPath(); col.g.ellipse(x, y, r * (1 + rnd()), r, rnd() * 3, 0, Math.PI * 2); col.g.fill();
    bump.g.fillStyle = 'rgb(100,100,100)';
    bump.g.beginPath(); bump.g.arc(x, y, r, 0, Math.PI * 2); bump.g.fill();
    rough.g.fillStyle = bareSteel ? 'rgb(90,90,90)' : 'rgb(255,255,255)';
    rough.g.beginPath(); rough.g.arc(x, y, r, 0, Math.PI * 2); rough.g.fill();
  }
  // Plate edges and weld beads, with bolt rows along some of them.
  const px = S / 4;
  for (let i = 0; i < 7; i++) {
    const horiz = rnd() < 0.5;
    const at = rnd() * S, from = rnd() * S, len = (0.6 + rnd() * 1.6) * px;
    const [x0, y0, x1, y1] = horiz ? [from, at, from + len, at] : [at, from, at, from + len];
    const bolted = rnd() < 0.5;
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
      col.g.strokeStyle = 'rgba(25,22,18,0.35)';
      col.g.lineWidth = 2;
      col.g.beginPath(); col.g.moveTo(x0 + ox, y0 + oy); col.g.lineTo(x1 + ox, y1 + oy); col.g.stroke();
      bump.g.strokeStyle = 'rgb(175,175,175)';
      bump.g.lineWidth = 4;
      bump.g.beginPath(); bump.g.moveTo(x0 + ox, y0 + oy); bump.g.lineTo(x1 + ox, y1 + oy); bump.g.stroke();
      if (!bolted) continue;
      for (let s = 10; s < len; s += 22) {
        const bx = horiz ? x0 + s : x0 + 9, by = horiz ? y0 + 9 : y0 + s;
        bump.g.fillStyle = 'rgb(215,215,215)';
        bump.g.beginPath(); bump.g.arc(bx + ox, by + oy, 3, 0, Math.PI * 2); bump.g.fill();
        col.g.fillStyle = 'rgba(30,28,22,0.3)';
        col.g.beginPath(); col.g.arc(bx + ox, by + oy, 2.6, 0, Math.PI * 2); col.g.fill();
      }
    }
  }
  // Fine grain of the cast surface.
  const img = bump.g.getImageData(0, 0, S, S);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (rnd() - 0.5) * 18;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  bump.g.putImageData(img, 0, 0);
  const tex = (c: HTMLCanvasElement, srgb: boolean) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  const out = { map: tex(col.c, true), bump: tex(bump.c, false), rough: tex(rough.c, false) };
  armourCache.set(key, out);
  return out;
}

// ---- Jets ------------------------------------------------------------------------------

interface JetShape {
  paint: number;
  accent: number;
  /** Soft-edged two-tone camouflage on the upper surfaces (F-16), or one flat grey. */
  camo: boolean;
  /** Fuselage: [fraction of length from the nose, half width, half height, centre height, squareness]. */
  fuselage: [number, number, number, number, number][];
  /** Intake: under the chin, caret intakes on the cheeks, or bump (DSI) intakes. */
  intake: 'chin' | 'caret' | 'dsi';
  /** Wing root x, root leading edge z (from the CG), root chord, tip chord, leading-edge sweep (deg). */
  wing: [number, number, number, number, number];
  /** Fins: x of each, cant (rad), height, root chord, tip chord, sweep (deg). */
  fins: { x: number[]; cant: number; h: number; root: number; tip: number; sweep: number };
  nozzle: 'round' | '2d' | 'big';
  nozzleX: number[];
  canopy: { t: number; len: number; w: number; h: number; framed: boolean };
}

const JET_SHAPE: Record<string, JetShape> = {
  f16: {
    paint: 0x6c737a, accent: 0x545b63, camo: true, intake: 'chin', nozzle: 'round', nozzleX: [0],
    fuselage: [
      [0, 0.04, 0.04, -0.02, 2], [0.03, 0.16, 0.16, -0.02, 2], [0.08, 0.32, 0.33, 0, 2], [0.14, 0.44, 0.48, 0.05, 2.1],
      [0.2, 0.52, 0.6, 0.1, 2.3], [0.27, 0.58, 0.68, 0.08, 2.5], [0.34, 0.66, 0.72, 0.05, 2.6], [0.42, 0.74, 0.72, 0.02, 2.8],
      [0.52, 0.8, 0.7, 0, 3], [0.64, 0.8, 0.68, 0, 3], [0.76, 0.72, 0.62, 0.02, 2.8], [0.86, 0.62, 0.56, 0.05, 2.5],
      [0.94, 0.55, 0.52, 0.05, 2.2], [1, 0.5, 0.5, 0.05, 2],
    ],
    wing: [0.7, -2.4, 5.4, 1.0, 40],
    fins: { x: [0], cant: 0, h: 2.7, root: 3.9, tip: 1.3, sweep: 47 },
    canopy: { t: 0.225, len: 3.6, w: 0.44, h: 0.52, framed: false },
  },
  f22: {
    paint: 0x626a72, accent: 0x535b63, camo: false, intake: 'caret', nozzle: '2d', nozzleX: [-0.58, 0.58],
    fuselage: [
      [0, 0.04, 0.03, -0.05, 2], [0.03, 0.2, 0.14, -0.05, 2.2], [0.08, 0.42, 0.3, -0.02, 2.6], [0.14, 0.6, 0.44, 0.05, 3],
      [0.2, 0.74, 0.54, 0.1, 3.2], [0.28, 0.95, 0.6, 0.05, 3.6], [0.36, 1.2, 0.62, 0, 4], [0.48, 1.38, 0.6, 0, 4],
      [0.62, 1.42, 0.58, 0, 4], [0.76, 1.32, 0.54, 0.02, 3.6], [0.88, 1.15, 0.46, 0.05, 3.4], [0.96, 1.05, 0.4, 0.05, 3],
      [1, 1.0, 0.38, 0.05, 3],
    ],
    wing: [1.1, -3.6, 7.9, 1.4, 42],
    fins: { x: [-1.3, 1.3], cant: 0.45, h: 2.4, root: 3.9, tip: 1.6, sweep: 24 },
    canopy: { t: 0.2, len: 4.2, w: 0.5, h: 0.5, framed: false },
  },
  f35: {
    paint: 0x535a60, accent: 0x464c52, camo: false, intake: 'dsi', nozzle: 'big', nozzleX: [0],
    fuselage: [
      [0, 0.04, 0.04, -0.02, 2], [0.03, 0.18, 0.16, -0.02, 2.2], [0.08, 0.38, 0.34, 0, 2.4], [0.14, 0.55, 0.52, 0.06, 2.6],
      [0.21, 0.68, 0.64, 0.1, 2.8], [0.29, 0.85, 0.72, 0.05, 3], [0.38, 1.05, 0.74, 0.02, 3.2], [0.5, 1.1, 0.74, 0, 3.2],
      [0.64, 1.05, 0.72, 0, 3], [0.76, 0.92, 0.66, 0.02, 2.8], [0.87, 0.76, 0.6, 0.05, 2.5], [0.95, 0.66, 0.58, 0.05, 2.2],
      [1, 0.62, 0.58, 0.05, 2],
    ],
    wing: [0.95, -2.9, 6.3, 1.2, 35],
    fins: { x: [-1.0, 1.0], cant: 0.4, h: 2.1, root: 3.1, tip: 1.3, sweep: 33 },
    canopy: { t: 0.215, len: 3.4, w: 0.48, h: 0.5, framed: true },
  },
};

/** A missile like the jets carry: white body, grey radome, mid-body wings and tail fins, 3 m long. */
function aamGeometry(): THREE.BufferGeometry {
  const L = 3.0, r = 0.09;
  const along = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2);
  const parts = [
    tint(along(new THREE.CylinderGeometry(r, r, L * 0.86, 12)).translate(0, 0, 0.12), 0xdcdcd6),
    tint(along(new THREE.ConeGeometry(r, 0.42, 12)).translate(0, 0, -L / 2 + 0.07), 0x8e9294),
    tint(along(new THREE.CylinderGeometry(r * 1.03, r * 1.03, 0.05, 12)).translate(0, 0, -0.95), 0xc9a83a),
    tint(along(new THREE.CylinderGeometry(r * 1.03, r * 1.03, 0.05, 12)).translate(0, 0, -0.85), 0x7a5a30),
    tint(along(new THREE.CylinderGeometry(r * 0.8, r * 0.9, 0.1, 12)).translate(0, 0, L / 2 + 0.05), 0x2a2b2c),
  ];
  for (const a of [0, Math.PI / 2]) {
    parts.push(tint(new THREE.BoxGeometry(0.4, 0.01, 0.34).rotateZ(a).translate(0, 0, -0.35), 0xcfcfca));
    parts.push(tint(new THREE.BoxGeometry(0.44, 0.012, 0.26).rotateZ(a).translate(0, 0, L / 2 - 0.2), 0xcfcfca));
  }
  return merge(parts);
}

export function buildJetModel(d: JetData): VehicleModel {
  if (d.id === 'b52') return buildB52Model(d);
  if (d.id === 'a10') return buildA10Model(d);
  const sh = JET_SHAPE[d.id] ?? JET_SHAPE.f16;
  const L = d.body.length, span = d.wing.span, z0 = -L / 2;
  const root = new THREE.Group(), exterior = new THREE.Group(), shell = new THREE.Group(), cockpit = new THREE.Group();
  root.add(exterior, cockpit);
  exterior.add(shell);
  const kit = new Kit();
  const skin = skinTextures();
  const skinned = (p: THREE.MeshStandardMaterialParameters) =>
    new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.22, ...skin, ...p });
  const body = skinned({ vertexColors: true });
  const paint = skinned({ color: sh.paint });
  const accent = skinned({ color: sh.accent });
  const dark = skinned({ color: 0x24272b, roughness: 0.7, metalness: 0.35 });
  const radome = new THREE.MeshStandardMaterial({ color: new THREE.Color(sh.paint).multiplyScalar(0.82), roughness: 0.45, metalness: 0.1 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x9a9ea2, roughness: 0.35, metalness: 0.85 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xd6dade, roughness: 0.12, metalness: 1 });
  const heat = new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.5, metalness: 0.8 });
  const soot = sootMaterial();
  const rubber = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.92, metalness: 0 });
  const white = new THREE.MeshStandardMaterial({ color: 0xd8d8d2, roughness: 0.55, metalness: 0.1 });
  const glass = new THREE.MeshPhysicalMaterial({ color: d.id === 'f22' ? 0x927242 : 0x294455, roughness: 0.12, metalness: 0.38, transparent: true, opacity: 0.52, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.6 });
  const pilotMat = new THREE.MeshStandardMaterial({ color: 0x5a5f4a, roughness: 0.8 });
  const helmet = new THREE.MeshStandardMaterial({ color: 0x6b6e66, roughness: 0.5, metalness: 0.1 });
  const visor = new THREE.MeshStandardMaterial({ color: 0x1a1a18, roughness: 0.05, metalness: 0.9 });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0x30ff70, toneMapped: false });

  // Fuselage, with camouflage painted into the vertex colours.
  const st: Station[] = sh.fuselage.map(([t, w, h, y, p]) => [z0 + t * L, w, h, y, p]);
  const paintC = new THREE.Color(sh.paint), accentC = new THREE.Color(sh.accent);
  const paintSkin = (fus: THREE.BufferGeometry) => {
    const pos = fus.attributes.position, col = fus.attributes.color;
    const lightC = paintC.clone().lerp(new THREE.Color(0xffffff), 0.12), c = new THREE.Color(), w = new THREE.Color(0xffffff);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      if (sh.camo) {
        const n = Math.sin(z * 0.55 + Math.sin(x * 1.3) * 1.4) + Math.sin(z * 0.23 - x * 0.9 + 1.7) * 0.8;
        const top = THREE.MathUtils.smoothstep(y, -0.1, 0.25);
        c.copy(paintC).lerp(accentC, THREE.MathUtils.smoothstep(n, 0.1, 0.5) * top);
        c.lerp(lightC, (1 - top) * 0.7);
      } else {
        // One grey, with the edge-treatment panels a touch lighter.
        const edge = Math.abs(Math.sin(z * 1.9 + Math.abs(x) * 2.5)) > 0.96 ? 0.07 : 0;
        c.copy(paintC).lerp(w, edge);
      }
      col.setXYZ(i, c.r, c.g, c.b);
    }
    return fus;
  };
  mesh(paintSkin(loft(st, paintC, accentC, undefined, 36)), body, shell);
  // Radome: the nose cone a shade darker.
  const r0 = st[2];
  kit.geo(exterior, radome, new THREE.ConeGeometry(r0[1] * 1.02, r0[0] - z0 + 0.15, 24).rotateX(-Math.PI / 2), 0, r0[3], z0 + (r0[0] - z0) / 2 - 0.05);
  if (d.id === 'f16') kit.cyl(exterior, metal, 0.012, 0.03, 1.0, 0, -0.02, z0 - 0.45, 'z', 6);

  // Canopy: a bubble with its sill and frames, the pilot in the seat under it.
  const cz = z0 + sh.canopy.t * L;
  const atC = st.find((s) => s[0] >= cz)!;
  const sillY = atC[3] + atC[2] * 0.72;
  canopy(kit, shell, { glass, dark, paint, metal, pilotMat, helmet, visor }, sh.canopy, sillY, cz);
  // From the cockpit: the same skin, finely sliced round the cockpit and opened under the canopy.
  const eye = new THREE.Vector3(0, sillY + 0.29, cz + 0.12);
  {
    const tub = jetTub(eye.z, cz, sh.canopy.len);
    const fine: Station[] = st.filter((s) => s[0] < tub.zFront - 0.6 || s[0] > tub.zBack + 0.6);
    for (let z = tub.zFront - 0.6; z <= tub.zBack + 0.6; z += 0.1) {
      const s = stationAt(st, z);
      fine.push([z, s.w, s.h, s.y, s.p]);
    }
    fine.sort((a, b) => a[0] - b[0]);
    const skin = paintSkin(loft(fine, paintC, accentC, undefined, 48)).toNonIndexed();
    const pos = skin.attributes.position, nor = skin.attributes.normal, col = skin.attributes.color, uv = skin.attributes.uv;
    const keep: number[] = [];
    const half = sh.canopy.len / 2;
    for (let i = 0; i < pos.count; i += 3) {
      const x = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
      const y = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3;
      const z = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
      const open = z > tub.zFront && z < tub.zBack && y > sillY - 0.08 &&
        Math.abs(x) < sh.canopy.w * Math.sqrt(Math.max(0, 1 - ((z - cz) / half) ** 2)) + 0.03;
      if (!open) keep.push(i, i + 1, i + 2);
    }
    const cut = new THREE.BufferGeometry();
    const take = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) =>
      new THREE.Float32BufferAttribute(keep.flatMap((i) => Array.from({ length: a.itemSize }, (_, k) => a.getComponent(i, k))), a.itemSize);
    cut.setAttribute('position', take(pos));
    if (nor) cut.setAttribute('normal', take(nor));
    if (col) cut.setAttribute('color', take(col));
    if (uv) cut.setAttribute('uv', take(uv));
    skin.dispose();
    mesh(cut, body, cockpit);
  }
  // Dorsal spine behind the canopy.
  const spine: Station[] = [[cz + sh.canopy.len * 0.45, 0.24, 0.1, sillY - 0.08, 2.2], [z0 + L * 0.5, 0.36, 0.16, sillY - 0.12, 2.4], [z0 + L * 0.82, 0.3, 0.12, sillY - 0.2, 2.4]];
  mesh(loft(spine, paintC, paintC, undefined, 18), body, exterior);

  // Intakes.
  const intakeZ = z0 + L * 0.3;
  const atI = st.find((q) => q[0] >= intakeZ)!;
  const cowl = { soot, dark, paint, metal };
  if (sh.intake === 'chin') {
    inlet(kit, exterior, cowl, 'chin', 0, atI[3] - atI[2] - 0.2, intakeZ);
  } else {
    for (const side of [-1, 1]) {
      const x = side * (atI[1] + 0.149);
      inlet(kit, exterior, cowl, sh.intake, x, atI[3] - 0.05, intakeZ);
      if (sh.intake === 'dsi') kit.sphere(exterior, paint, 1, side * (atI[1] - 0.195), atI[3], intakeZ - 0.19, 0.32, 0.36, 1.08, 16);
    }
  }

  // Wings with flaperons, LERX, pylons, rails and formation lights.
  const [wx, wz, cr, ct, sweep] = sh.wing;
  const semi = span / 2 - wx;
  const tipLE = semi * Math.tan((sweep * Math.PI) / 180);
  const elevons: THREE.Object3D[] = [];
  const flapC = ct * 0.55;
  const markings = new JetPaint(d.id, st);
  const wingAt = (x: number) => {
    const f = (x - wx) / semi;
    const le = wz + f * tipLE;
    const te = wz + cr - flapC + Math.max(0, (f - 0.6) / 0.4) * (tipLE + ct - cr + flapC);
    return { x, y: -0.08, le, c: te - le, t: 0.066 + f * 0.02 };
  };
  markings.wing(wx + 0.38, span / 2 - 0.08, wingAt);
  for (const sx of [-1, 1]) {
    const wing = airfoilGeo([0, 0.25, 0.6, 0.8, 1].map(u => wingAt(wx + semi * u)));
    kit.geo(exterior, paint, sx > 0 ? wing : mirrorX(wing));
    kit.geo(exterior, paint, plateGeo([[0, 0], [sx * 0.38, L * 0.14], [sx * 0.5, L * 0.2], [0, L * 0.21]], 0.06), sx * (wx - 0.15), -0.02, wz - L * 0.2);
    // Flaperon: hinged along the inboard trailing edge.
    const hinge = new THREE.Group();
    const fl = semi * 0.6;
    hinge.position.set(sx * (wx + fl / 2), -0.06, wz + cr - flapC);
    hinge.userData = { side: sx, roll: 1, pitch: 0.3 };
    kit.geo(hinge, accent, plateGeo([[-fl / 2, 0], [fl / 2, 0], [fl / 2, flapC], [-fl / 2, flapC]], 0.05));
    exterior.add(hinge);
    elevons.push(hinge);
    for (const k of [0.35, 0.62]) {
      const pz = wz + tipLE * k + (cr - (cr - ct) * k) * 0.35;
      kit.box(exterior, paint, 0.08, 0.28, 1.4, sx * (wx + semi * k), -0.25, pz);
    }
    kit.box(exterior, paint, 0.1, 0.1, ct + 1.2, sx * (span / 2 - 0.03), -0.06, wz + tipLE + ct * 0.4);
    kit.box(exterior, glowMat, 0.02, 0.06, 0.8, sx * (atI[1] + 0.02), atI[3], z0 + L * 0.55);
  }

  // Horizontal tails: all-moving stabilators.
  const tz = z0 + L * 0.8, tc = L * 0.17, tSemi = span * 0.27;
  for (const sx of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(sx * (sh.nozzleX.length > 1 ? 1.2 : 0.75), 0, tz + tc * 0.5);
    pivot.userData = { side: sx, roll: 0.5, pitch: 1 };
    kit.geo(pivot, paint, plateGeo([[0, -tc * 0.5], [sx * tSemi, -tc * 0.5 + tSemi * 0.85], [sx * tSemi, tc * 0.3], [0, tc * 0.5]], 0.07));
    exterior.add(pivot);
    elevons.push(pivot);
  }

  // Fins and rudders.
  const rudders: THREE.Object3D[] = [];
  const F = sh.fins;
  const finZ = z0 + L * 0.66;
  const finTipLE = F.h * Math.tan((F.sweep * Math.PI) / 180);
  for (const x of F.x) {
    const sx = Math.sign(x);
    const fin = new THREE.Group();
    fin.position.set(x, sillY - 0.2, finZ);
    fin.rotation.z = -sx * F.cant;
    const finHeight = F.h * 0.56;
    const finWidth = THREE.MathUtils.lerp(F.root * 0.73, F.tip * 0.7, 0.56);
    markings.fin(fin.position, fin.rotation.z, finHeight, finTipLE * 0.56 + finWidth * 0.52, Math.min(1.16, finWidth * 0.58), 0.077);
    // Fillet at the root of the vertical stabiliser.
    kit.geo(fin, paint, plateGeo([[0, -0.82], [0.42, 0.36], [0.12, F.root * 0.66], [-0.34, F.root * 0.68], [-0.34, -0.2]], 0.16), 0, 0, 0, 0, 0, Math.PI / 2);
    kit.geo(fin, paint, plateGeo([[0, 0], [F.h, finTipLE], [F.h, finTipLE + F.tip * 0.7], [F.h * 0.12, F.root * 0.72], [0, F.root * 0.75]], 0.08), 0, 0, 0, 0, 0, Math.PI / 2);
    const rud = new THREE.Group();
    rud.position.set(0, F.h * 0.12, F.root * 0.72);
    const rh = F.h * 0.8;
    kit.geo(rud, accent, plateGeo([[0, 0], [rh, finTipLE + F.tip * 0.7 - F.root * 0.72 - 0.1], [rh, finTipLE + F.tip - F.root * 0.72], [0, F.root * 0.28]], 0.06), 0, 0, 0, 0, 0, Math.PI / 2);
    fin.add(rud);
    rudders.push(rud);
    kit.box(fin, dark, 0.1, 0.22, 0.5, 0, F.h, finTipLE + F.tip * 0.4);
    exterior.add(fin);
  }

  // Engine nozzles and afterburner flames (a hot core and shock diamonds inside).
  const flames: THREE.Mesh[] = [];
  const zEnd = z0 + L;
  for (const x of sh.nozzleX) {
    if (sh.nozzle === '2d') {
      for (const s of [-1, 1]) kit.box(exterior, heat, 0.06, 0.62, 1.2, x + s * 0.48, 0.05, zEnd - 0.1);
      for (const s of [-1, 1]) kit.box(exterior, heat, 0.96, 0.05, 1.0, x, 0.05 + s * 0.26, zEnd, s * 0.12);
      kit.box(exterior, soot, 0.9, 0.5, 0.05, x, 0.05, zEnd - 0.6);
    } else {
      const r = sh.nozzle === 'big' ? 0.62 : 0.5;
      kit.geo(exterior, heat, new THREE.CylinderGeometry(r * 0.945, r * 1.04, 0.98, 24, 1, true).rotateX(Math.PI / 2), x, 0.05, zEnd - 0.3);
      // Recess the dark exhaust throat inside the overlapping nozzle petals.
      kit.geo(exterior, soot, new THREE.CircleGeometry(r * 0.96, 24), x, 0.05, zEnd + 0.06);
      kit.geo(exterior, metal, new THREE.TorusGeometry(r * 0.64, 0.016, 4, 20), x, 0.05, zEnd + 0.09);
      const n = sh.nozzle === 'big' ? 20 : 16;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        kit.geo(exterior, i % 2 ? heat : dark, new THREE.BoxGeometry(r * 5.96 / n, 0.036, 0.75), x + Math.cos(a) * r * 0.94, 0.05 + Math.sin(a) * r * 0.94, zEnd + 0.4, 0, 0, a + Math.PI / 2);
      }
      kit.geo(exterior, metal, new THREE.TorusGeometry(r * 1.02, 0.04, 6, 24), x, 0.05, zEnd - 0.2);
    }
    const flameMat = new THREE.MeshBasicMaterial({ color: 0xff9a40, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const fr = sh.nozzle === '2d' ? 0.38 : sh.nozzle === 'big' ? 0.5 : 0.42;
    // Base at the nozzle, stretching back as the game scales it along z.
    const fl = new THREE.Mesh(new THREE.ConeGeometry(fr, 3.6, 18, 1, true).rotateX(Math.PI / 2).translate(0, 0, 1.8), flameMat);
    if (sh.nozzle === '2d') fl.scale.set(1.4, 0.7, 1);
    fl.position.set(x, 0.05, zEnd + 0.4);
    fl.renderOrder = 30;
    const core = new THREE.Mesh(new THREE.ConeGeometry(fr * 0.55, 2.4, 14, 1, true).rotateX(Math.PI / 2).translate(0, 0, 1.2), flameMat);
    core.renderOrder = 31;
    fl.add(core);
    for (const k of [0.7, 1.4, 2.1]) {
      const dia = new THREE.Mesh(new THREE.SphereGeometry(fr * (0.42 - k * 0.08), 10, 8), flameMat);
      dia.scale.set(1, 1, 1.8);
      dia.position.z = k;
      dia.renderOrder = 32;
      fl.add(dia);
    }
    exterior.add(fl);
    flames.push(fl);
  }

  // Landing gear: oleo struts, torque links, wheels with hubs, doors, taxi light.
  const gear = new THREE.Group();
  d.gear.points.forEach((p, i) => {
    const nose = i === 0;
    const r = nose ? 0.26 : 0.36, wy = p[1] + r - d.gear.stroke * 0.5 + 0.02;
    const top = -0.45, len = top - wy;
    kit.cyl(gear, metal, 0.08, 0.08, len * 0.6, p[0], top - len * 0.3, p[2]);
    kit.cyl(gear, chrome, 0.055, 0.055, len * 0.45, p[0], wy + len * 0.28, p[2]);
    kit.box(gear, metal, 0.05, len * 0.35, 0.05, p[0], wy + len * 0.35, p[2] + 0.12, 0.25);
    const off = nose ? 0 : Math.sign(p[0]) * 0.12;
    for (const s of nose ? [-0.13, 0.13] : [0]) {
      kit.geo(gear, rubber, new THREE.TorusGeometry(r * 0.72, r * 0.28, 8, 18).rotateY(Math.PI / 2), p[0] + off + s, wy, p[2]);
      kit.cyl(gear, metal, r * 0.52, r * 0.52, 0.14, p[0] + off + s, wy, p[2], 'x', 16);
      kit.cyl(gear, dark, r * 0.27, r * 0.27, 0.157, p[0] + off + s, wy, p[2], 'x', 10);
    }
    kit.cyl(gear, metal, 0.04, 0.04, nose ? 0.4 : 0.3, p[0] + off * 0.5, wy, p[2], 'x', 6);
    kit.box(gear, paint, 0.03, len * 0.8, nose ? 0.7 : 1.1, p[0] + (nose ? 0.3 : Math.sign(p[0]) * 0.32), top - len * 0.35, p[2] + (nose ? -0.2 : 0.1));
    if (nose) kit.box(gear, white, 0.14, 0.1, 0.06, p[0], wy + len * 0.55, p[2] - 0.12);
  });
  exterior.add(gear);

  // Gun port, refuelling door, blade antennas, static ports, targeting window.
  const gunMz = LOADOUTS[d.id]?.gun?.muzzles[0];
  if (gunMz) kit.box(exterior, soot, 0.12, 0.08, 0.6, gunMz[0], gunMz[1], gunMz[2] + 0.2);
  kit.box(exterior, dark, 0.25, 0.01, 0.5, 0, sillY - 0.03, z0 + L * 0.42);
  for (const [x, y, z, h] of [[0, sillY - 0.05, z0 + L * 0.46, 0.22], [0, -0.75, z0 + L * 0.36, 0.18], [0.25, -0.72, z0 + L * 0.6, 0.14]] as const) {
    kit.box(exterior, dark, 0.02, h, 0.2, x, y + h / 2, z, 0.35);
  }
  for (const sx of [-1, 1]) kit.sphere(exterior, dark, 0.035, sx * 0.3, 0.05, z0 + L * 0.1, 0.3, 1, 1, 6);
  if (d.id === 'f35') kit.box(exterior, glass, 0.3, 0.18, 0.4, 0, -0.32, z0 + L * 0.12, 0.4);

  // Missiles on their rails (the launch points), bombs on the inboard pylons.
  const mg = aamGeometry();
  const mmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.25 });
  const missiles: THREE.Object3D[] = [];
  for (const rail of LOADOUTS[d.id]?.missile?.rails ?? []) {
    const m = new THREE.Mesh(mg, mmat);
    // Mount the visual rail on the swept wing, retaining the loadout's lateral station.
    const section = wingAt(Math.min(span / 2, Math.abs(rail[0])));
    const mountZ = section.le + section.c * 0.42;
    m.position.set(rail[0], rail[1] - 0.1, mountZ - 0.23);
    exterior.add(m);
    missiles.push(m);
    kit.box(exterior, dark, 0.06, 0.1, 2.2, rail[0], rail[1] + 0.02, mountZ);
    kit.box(exterior, paint, 0.08, 0.145, 0.76, rail[0], -0.13, mountZ);
  }
  const bombs: THREE.Object3D[] = [];
  const bg = bombGeometry();
  const bmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.1 });
  const nB = LOADOUTS[d.id]?.bombs?.[0]?.count ?? 2;
  for (let i = 0; i < nB; i++) {
    const sx = i % 2 ? 1 : -1, kk = 0.35 + Math.floor(i / 2) * 0.27;
    const b = new THREE.Mesh(bg, bmat);
    b.userData = { kind: LOADOUTS[d.id]?.bombs?.[0]?.kind, n: i };
    b.position.set(sx * (wx + semi * kk), -0.55, wz + tipLE * kk + (cr - (cr - ct) * kk) * 0.35);
    exterior.add(b);
    bombs.push(b);
  }

  const L2 = lights(exterior, [[-span / 2, -0.06, wz + tipLE + ct * 0.5], [span / 2, -0.06, wz + tipLE + ct * 0.5], [F.x[0] + Math.sign(F.x[0]) * Math.sin(F.cant) * F.h, sillY - 0.2 + F.h * Math.cos(F.cant), finZ + finTipLE + F.tip * 0.4 + 0.25]], [0, -0.8, z0 + L * 0.5], 0.07);
  L2.landingLight.position.set(0, -0.8, z0 + 5);
  L2.landingLight.target.position.set(0, -6, z0 - 30);
  root.add(L2.landingLight, L2.landingLight.target);
  markings.finish(exterior);
  const materials = finish(root, kit);
  // The cockpit interior is built the first time the cockpit camera is used.
  let interior: JetCockpit | null = null;
  return {
    kind: 'jet', root, exterior, shell, cockpit, ...noRotor(),
    eye, ...L2, exhaust: new THREE.Vector3(0, 0.05, zEnd + 0.3), materials, missiles,
    gear, flames, rudders, elevons, bombs,
    updateCockpit: (f: CockpitFrame) => {
      if (!interior) {
        interior = new JetCockpit({ id: d.id, eye, sillY, cz, canopy: sh.canopy, engines: d.engine.count });
        cockpit.add(interior.group);
      }
      interior.update(f);
    },
    dispose: () => {
      interior?.dispose();
      root.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    },
  };
}

// ---- Gunship ---------------------------------------------------------------------------------

/**
 * The AC-130U: a C-130 airframe in gunship grey. Round fuselage on a flat floor line with the
 * tail swept up over the ramp, the flight deck's windscreen, eyebrow and side windows painted
 * into the skin, a high wing with four turboprops on long nacelles and the big drop tanks
 * between them, main gear in sponsons along the belly, the tall fin. Down the left side: the
 * 25 mm Gatling ahead of the wing, the twin miniguns at the paratroop door, the 40 mm and the
 * 105 mm howitzer behind the wing, each in its own port; the sensor ball under the nose and
 * flare and chaff pods along both sides.
 */
export function buildGunshipModel(d: JetData): VehicleModel {
  const root = new THREE.Group(), exterior = new THREE.Group(), shell = new THREE.Group(), cockpit = new THREE.Group();
  root.add(exterior, cockpit);
  exterior.add(shell);
  const kit = new Kit();
  const skin = skinTextures();
  const skinned = (p: THREE.MeshStandardMaterialParameters) =>
    new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.18, ...skin, ...p });
  const greyC = new THREE.Color(0x4b5258), darkC = new THREE.Color(0x3d4348);
  const body = skinned({ vertexColors: true });
  const paint = skinned({ color: greyC });
  const accent = skinned({ color: darkC });
  const dark = skinned({ color: 0x24272b, roughness: 0.75, metalness: 0.3 });
  const radome = new THREE.MeshStandardMaterial({ color: 0x3a4045, roughness: 0.5, metalness: 0.05 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x8e9296, roughness: 0.38, metalness: 0.85 });
  const gunmetal = new THREE.MeshStandardMaterial({ color: 0x2c2e30, roughness: 0.42, metalness: 0.8 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xd6dade, roughness: 0.12, metalness: 1 });
  const heat = new THREE.MeshStandardMaterial({ color: 0x4a4038, roughness: 0.5, metalness: 0.8 });
  const soot = sootMaterial();
  const rubber = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.92, metalness: 0 });
  const prop = new THREE.MeshStandardMaterial({ color: 0x1c1d1f, roughness: 0.6, metalness: 0.2 });
  const tip = new THREE.MeshStandardMaterial({ color: 0xc8b23a, roughness: 0.5, metalness: 0.1 });
  const lens = new THREE.MeshStandardMaterial({ color: 0x0a1014, roughness: 0.04, metalness: 0.9 });

  // Fuselage: blunt radome, the flight deck, a long constant section, the tail swept up over the ramp.
  const st: Station[] = [
    [-13.4, 0.3, 0.3, -0.7, 2], [-12.9, 1.05, 1.0, -0.75, 2.1], [-12.2, 1.6, 1.45, -0.8, 2.2], [-11.2, 2.0, 1.85, -0.65, 2.4],
    [-10.2, 2.15, 2.0, -0.5, 2.6], [-8.5, 2.2, 2.0, -0.52, 2.8], [3, 2.2, 1.98, -0.55, 2.8], [5, 2.15, 1.715, -0.285, 2.75],
    [7, 2.0, 1.465, -0.035, 2.65], [9.5, 1.7, 1.225, 0.225, 2.5], [12, 1.2, 0.925, 0.625, 2.3], [14.6, 0.5, 0.4, 1.2, 2],
  ];
  const fine: Station[] = [];
  for (let z = -13.4; z <= 14.6 + 1e-6; z += z < -7 ? 0.1 : 0.4) {
    const s = stationAt(st, z);
    fine.push([z, s.w, s.h, s.y, s.p]);
  }
  // Windows and doors painted into the skin: the windscreen, eyebrow and side windows, the chin windows.
  const glassC = new THREE.Color(0x0b1216), frameC = darkC.clone(), seam = greyC.clone().multiplyScalar(0.7);
  const fus = loft(fine, greyC, greyC, undefined, 64);
  {
    const pos = fus.attributes.position, col = fus.attributes.color, c = new THREE.Color();
    const post = (x: number, every: number, w: number) => Math.abs(x - Math.round(x / every) * every) < w;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), ax = Math.abs(x);
      c.copy(greyC);
      // Underside a touch lighter, top a touch darker.
      c.lerp(new THREE.Color(0x5a6168), THREE.MathUtils.smoothstep(-y, 0.5, 2.0) * 0.6);
      const wind = z > -12.05 && z < -11.2 && y > 0.45 && ax < 1.7;
      const brow = z > -11.15 && z < -10.7 && y > 1.32 && ax > 0.3 && ax < 1.35;
      const side = ax > 1.55 && y > (x < 0 && z < -9.7 ? 0.1 : 0.42) && y < 1.1 && ((z > -11.05 && z < -9.7) || (z > -9.45 && z < -8.65));
      const chin = z > -12.5 && z < -11.75 && y < -0.15 && y > -1.05 && ax > 0.35 && ax < 1.15;
      if (wind) c.copy(post(x, 0.57, 0.05) || z > -11.27 ? frameC : glassC);
      else if (brow) c.copy(post(x, 0.5, 0.04) ? frameC : glassC);
      else if (side) c.copy(Math.abs(z + 10.38) < 0.05 || Math.abs(z + 9.57) < 0.12 ? frameC : glassC);
      else if (chin) c.copy(post(x, 0.75, 0.05) ? frameC : glassC);
      // Crew door on the left, the paratroop doors either side aft, the ramp's hinge line.
      else if ((x < 0 && Math.abs(z + 8.0) < 0.75 && y < 0.2 && y > -2.2 && (Math.abs(z + 8.75) < 0.03 || Math.abs(z + 7.25) < 0.03 || Math.abs(y - 0.18) < 0.03)) ||
        (Math.abs(z - 6.3) < 0.62 && y > -1.6 && y < 0.6 && (Math.abs(z - 5.7) < 0.03 || Math.abs(z - 6.9) < 0.03)) ||
        (Math.abs(z - 8.0) < 0.04 && y < -0.3)) c.copy(seam);
      col.setXYZ(i, c.r, c.g, c.b);
    }
  }
  mesh(fus, body, shell);
  kit.geo(exterior, radome, new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(-Math.PI / 2), 0, -0.72, -13.05, 0, 0, 0, [0.92, 0.88, 0.62]);
  // Windscreen wipers, pitot tubes, the boarding step.
  for (const sx of [-1, 1]) {
    kit.box(exterior, dark, 0.03, 0.02, 0.6, sx * 0.55, 0.62, -11.85, 0.55);
    kit.cyl(exterior, metal, 0.012, 0.025, 0.5, sx * 1.6, -0.2, -12.35, 'z', 6);
  }

  // Fit window gaskets to the curved fuselage rather than laying flat panes on it.
  for (const side of [-1, 1]) {
    for (const [z, width] of [[-10.73, 0.54], [-10.02, 0.51], [-9.08, 0.71]]) {
      const outline: THREE.Vector3[] = [];
      const height = z < -9.7 && side < 0 ? 0.89 : 0.63;
      for (let i = 0; i < 24; i++) {
        const a = i * Math.PI / 12;
        const corner = (n: number) => Math.sign(n) * Math.abs(n) ** 0.31;
        const py = 1.09 - height * 0.5 + height * 0.5 * corner(Math.sin(a));
        const pz = z + width * 0.5 * corner(Math.cos(a));
        outline.push(new THREE.Vector3(side * (hullSide(st, pz, py) + 0.012), py, pz));
      }
      kit.geo(shell, dark, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(outline, true), 24, 0.034, 5, true));
    }
    for (const z of [-7.92, -2.75, 2.3, 6.36]) {
      const x = side * hullSide(st, z, -0.13);
      kit.geo(exterior, dark, new THREE.TorusGeometry(0.203, 0.032, 5, 16).rotateY(Math.PI / 2), x, -0.13, z);
      kit.sphere(exterior, lens, 1, x, -0.13, z, 0.045, 0.194, 0.194, 12);
    }
  }

  // Main gear sponsons along the belly, the APU and air-conditioning bulges on them.
  for (const sx of [-1, 1]) {
    const sp: Station[] = [[-2.8, 0.25, 0.3, -1.6, 2], [-1.6, 0.5, 0.72, -1.7, 2.4], [3.0, 0.52, 0.75, -1.7, 2.4], [4.6, 0.25, 0.35, -1.4, 2]];
    const g = loft(sp, greyC, greyC, undefined, 24).translate(sx * 2.0, 0, 0);
    kit.geo(exterior, paint, g);
    kit.sphere(exterior, paint, 1, sx * 2.35, -1.25, -2.3, 0.25, 0.3, 0.7, 10);
    kit.box(exterior, soot, 0.03, 0.18, 0.25, sx * 2.52, -1.3, -1.9);
  }

  // Wing: thick, high, with the centre section faired over the fuselage; ailerons outboard, flaps inboard.
  const wy = 1.85, semi = 20.2;
  const markings = new JetPaint(d.id, st);
  const wingAt = (x: number) => {
    const le = -2.2 + x / semi * 1.3;
    const te = x < 13 ? 1.9 - 0.35 * x / 13 : 1.55 - 0.55 * (x - 13) / (semi - 13);
    return { x, y: wy, le, c: te - le, t: 0.16 - 0.045 * (x / semi) };
  };
  markings.wing(2.4, semi - 0.18, wingAt);
  const elevons: THREE.Object3D[] = [];
  kit.box(exterior, paint, 3.0, 0.6, 5.2, 0, 1.6, 0.25);
  for (const sx of [-1, 1]) {
    const wing = airfoilGeo([0, 3.5, 7.6, 11, 13, 16, semi].map(wingAt));
    kit.geo(exterior, paint, sx > 0 ? wing : mirrorX(wing));
    // Flaps (inboard), fixed; the trailing edge closed behind them.
    kit.geo(exterior, accent, plateGeo([[sx * 1.5, 1.9], [sx * 13, 1.55], [sx * 13, 2.35], [sx * 1.5, 2.7]], 0.12), 0, wy - 0.1, 0);
    const ail = new THREE.Group();
    ail.position.set(sx * 16.6, wy - 0.05, 1.3);
    ail.userData = { side: sx, roll: 1, pitch: 0 };
    kit.geo(ail, accent, plateGeo([[-sx * 3.4, -0.08], [sx * 3.4, -0.3], [sx * 3.4, 0.4], [-sx * 3.4, 0.7]], 0.1));
    exterior.add(ail);
    elevons.push(ail);
    kit.box(exterior, paint, 0.35, 0.45, 1.6, sx * (semi - 0.1), wy, 0.0);
    // Flap track fairings under the wing.
    for (const k of [3.2, 6.8, 11.8]) kit.box(exterior, paint, 0.16, 0.22, 1.4, sx * k, wy - 0.3, 2.0);
  }

  // Engines: long nacelles under the wing, spinners and four-bladed propellers, exhausts outboard.
  const props: { blades: THREE.Object3D; blur: THREE.Mesh }[] = [];
  const P = d.engine.prop!;
  const R = P.diameter / 2;
  const nac: Station[] = [[-5.2, 0.5, 0.55, 1.5, 2], [-4.5, 0.62, 0.86, 1.3, 2.2], [-2.5, 0.66, 0.92, 1.25, 2.4], [0.5, 0.62, 0.8, 1.42, 2.4], [3.0, 0.4, 0.45, 1.62, 2.2], [4.2, 0.12, 0.12, 1.72, 2]];
  const blurMat = new THREE.MeshBasicMaterial({ color: 0x202224, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
  for (const ex of [-10.1, -5.3, 5.3, 10.1]) {
    kit.geo(exterior, paint, loft(nac, greyC, greyC, undefined, 24), ex);
    kit.cyl(exterior, metal, 0.41, 0.5, 0.29, ex, 1.45, -5.41, 'z', 20);
    kit.geo(exterior, dark, new THREE.TorusGeometry(0.47, 0.04, 5, 20), ex, 1.45, -5.32);
    // Oil cooler scoop under the spinner, the exhaust stub on the outboard side.
    kit.box(exterior, paint, 0.5, 0.35, 1.4, ex, 0.55, -4.3);
    kit.box(exterior, soot, 0.4, 0.22, 0.05, ex, 0.55, -5.0);
    const out = Math.sign(ex);
    kit.cyl(exterior, heat, 0.17, 0.2, 0.7, ex + out * 0.6, 1.55, -0.6, 'z', 12);
    kit.geo(exterior, soot, new THREE.CircleGeometry(0.15, 12).rotateY(Math.PI), ex + out * 0.6, 1.55, -0.24);
    // Spinner and the propeller, which turns about the nacelle's axis.
    kit.geo(exterior, dark, new THREE.ConeGeometry(0.44, 0.95, 20).rotateX(-Math.PI / 2), ex, 1.45, -5.95);
    const hub = new THREE.Group();
    hub.position.set(ex, 1.45, -5.6);
    exterior.add(hub);
    const blades = new THREE.Group();
    hub.add(blades);
    for (let b = 0; b < P.blades; b++) {
      // All four blades turn together. Merge their three finishes at the hub.
      const angle = (b / P.blades) * Math.PI * 2 + 0.4;
      const place = (g: THREE.BufferGeometry, mat: THREE.Material) => kit.geo(blades, mat, g.rotateZ(angle));
      place(propellerBlade(R), prop);
      place(new THREE.BoxGeometry(0.245, 0.14, 0.058).rotateY(0.14).translate(0, R - 0.06, 0), tip);
      place(new THREE.CylinderGeometry(0.11, 0.13, 0.25, 10).translate(0, 0.32, 0), dark);
    }
    const blur = new THREE.Mesh(new THREE.CircleGeometry(R, 48), blurMat);
    blur.position.set(ex, 1.45, -5.62);
    blur.renderOrder = 3;
    exterior.add(blur);
    props.push({ blades, blur });
  }
  // External tanks between the engines, on pylons.
  for (const sx of [-1, 1]) {
    const tk: Station[] = [[-3.7, 0.15, 0.15, 0.95, 2], [-2.8, 0.46, 0.46, 0.92, 2], [1.6, 0.5, 0.5, 0.92, 2], [3.9, 0.18, 0.18, 1.0, 2]];
    kit.geo(exterior, paint, loft(tk, greyC, greyC, undefined, 20), sx * 7.7);
    kit.box(exterior, paint, 0.14, 0.42, 2.6, sx * 7.7, 1.45, -0.2);
  }

  // Empennage: the tall fin and rudder, the tailplane and elevators, a dorsal fillet.
  const rudders: THREE.Object3D[] = [];
  const fin = new THREE.Group();
  fin.position.set(0, 1.35, 8.8);
  markings.fin(fin.position, 0, 4.1, 3.34, 1.83, 0.276);
  markings.finish(exterior);
  kit.geo(fin, paint, plateGeo([[0, 0], [7.0, 3.3], [7.0, 4.6], [0, 4.4]], 0.3), 0, 0, 0, 0, 0, Math.PI / 2);
  const rud = new THREE.Group();
  rud.position.set(0, 0.3, 4.4);
  kit.geo(rud, accent, plateGeo([[0, 0], [6.6, 0.2], [6.6, 1.25], [0, 1.5]], 0.22), 0, 0, 0, 0, 0, Math.PI / 2);
  fin.add(rud);
  rudders.push(rud);
  kit.box(fin, dark, 0.32, 0.16, 1.2, 0, 7.0, 4.0);
  exterior.add(fin);
  kit.geo(exterior, paint, plateGeo([[0, 0], [0.3, 0], [0.1, 3.2], [0, 3.3]], 0.25), 0, 1.5, 6.2, 0, 0, Math.PI / 2);
  for (const sx of [-1, 1]) {
    kit.geo(exterior, paint, plateGeo([[0, 11.3], [sx * 7.9, 12.6], [sx * 7.9, 13.6], [0, 13.6]], 0.22), 0, 1.75, 0);
    const el = new THREE.Group();
    el.position.set(0, 1.75, 13.6);
    el.userData = { side: sx, roll: 0, pitch: 1 };
    kit.geo(el, accent, plateGeo([[0, 0], [sx * 7.9, 0], [sx * 7.6, 0.75], [0, 0.95]], 0.14));
    exterior.add(el);
    elevons.push(el);
  }

  // Landing gear: twin nose wheels, tandem mains; the gear retracts into the nose and the sponsons.
  const gear = new THREE.Group();
  d.gear.points.forEach((p, i) => {
    const nose = i === 0;
    const r = nose ? 0.42 : 0.58, gyc = p[1] + r - d.gear.stroke * 0.5 + 0.02;
    const top = nose ? -1.9 : -1.6, len = top - gyc;
    kit.cyl(gear, metal, 0.11, 0.11, len * 0.6, p[0], top - len * 0.3, p[2]);
    kit.cyl(gear, chrome, 0.075, 0.075, len * 0.45, p[0], gyc + len * 0.28, p[2]);
    for (const dz of nose ? [0] : [-0.72, 0.72]) {
      for (const s of nose ? [-0.24, 0.24] : [0]) {
        kit.cyl(gear, rubber, r, r, nose ? 0.28 : 0.42, p[0] + s, gyc, p[2] + dz, 'x', 20);
        kit.cyl(gear, metal, r * 0.55, r * 0.55, nose ? 0.3 : 0.44, p[0] + s, gyc, p[2] + dz, 'x', 12);
      }
      if (!nose) kit.box(gear, metal, 0.12, 0.12, 1.6, p[0], gyc + 0.05, p[2]);
    }
    if (nose) kit.box(gear, paint, 0.6, 0.04, 1.3, 0, top - 0.02, p[2] - 0.2);
  });
  exterior.add(gear);

  // The guns down the left side, each in its port; rotary barrels spin as they fire.
  const gatlings: THREE.Object3D[] = [];
  const battery = LOADOUTS[d.id]?.battery ?? [];
  battery.forEach((g, i) => {
    const [mx, my, mz] = g.muzzle;
    const big = g.blast > 2, mid = g.blast > 0.8;
    const rot = !big && !mid;
    const portW = big ? 0.95 : mid ? 0.6 : 0.5, portH = big ? 0.8 : 0.5;
    kit.box(exterior, soot, 0.06, portH, portW, -2.02 + (i === 0 ? 0.05 : 0), my, mz);
    kit.box(exterior, dark, 0.08, portH + 0.12, 0.06, -2.04, my, mz - portW / 2 - 0.03);
    kit.box(exterior, dark, 0.08, portH + 0.12, 0.06, -2.04, my, mz + portW / 2 + 0.03);
    if (!rot) {
      // Howitzer and Bofors: a barrel out through the port, the howitzer with its muzzle brake.
      const len = big ? 1.4 : 1.1, r = big ? 0.085 : 0.05;
      kit.cyl(exterior, gunmetal, r * 0.9, r * 1.15, len, mx + len / 2, my, mz, 'x', 14);
      if (big) {
        kit.box(exterior, gunmetal, 0.3, 0.24, 0.24, mx + 0.12, my, mz);
        kit.box(exterior, soot, 0.31, 0.06, 0.26, mx + 0.12, my, mz);
        kit.box(exterior, gunmetal, 0.5, 0.45, 0.5, -1.6, my, mz);
      } else {
        kit.cyl(exterior, gunmetal, 0.07, 0.07, 0.22, mx + 0.1, my, mz, 'x', 10);
        for (let k = 0; k < 4; k++) kit.box(exterior, soot, 0.2, 0.015, 0.015, mx + 0.1, my + Math.cos(k * 1.57) * 0.07, mz + Math.sin(k * 1.57) * 0.07);
      }
      return;
    }
    // Rotary guns: a barrel cluster on a turning drum, the miniguns as a side-by-side pair.
    const pairs = g.damage < 15 ? [-0.18, 0.18] : [0];
    for (const dz of pairs) {
      const spin = new THREE.Group();
      spin.position.set(mx + 0.3, my, mz + dz);
      spin.rotation.y = Math.PI / 2;
      const drum = new THREE.Group();
      drum.userData = { gun: i };
      spin.add(drum);
      const n = g.damage < 15 ? 6 : 5, rr = g.damage < 15 ? 0.035 : 0.06, len = g.damage < 15 ? 0.55 : 0.85;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        kit.cyl(drum, gunmetal, g.damage < 15 ? 0.008 : 0.014, g.damage < 15 ? 0.008 : 0.014, len, Math.cos(a) * rr, Math.sin(a) * rr, -len / 2 + 0.3, 'z', 6);
      }
      kit.cyl(drum, gunmetal, rr + 0.02, rr + 0.02, 0.06, 0, 0, -len + 0.36, 'z', 10);
      kit.cyl(drum, gunmetal, rr + 0.03, rr + 0.03, 0.25, 0, 0, 0.25, 'z', 12);
      exterior.add(spin);
      gatlings.push(drum);
    }
  });

  // Sensors: the infrared and TV ball under the nose, a second ball on the left sponson, the strike radar bump.
  const [sxB, syB, szB] = d.gunship!.sensor;
  kit.sphere(exterior, dark, 0.36, sxB + 0.12, syB + 0.2, szB, 1, 1, 1, 20);
  kit.cyl(exterior, dark, 0.2, 0.26, 0.25, sxB + 0.12, syB + 0.58, szB);
  kit.box(exterior, lens, 0.18, 0.16, 0.03, sxB + 0.05, syB + 0.12, szB - 0.34, 0.25);
  kit.box(exterior, lens, 0.1, 0.1, 0.03, sxB + 0.24, syB + 0.12, szB - 0.33, 0.25);
  kit.sphere(exterior, dark, 0.28, -2.45, -1.95, -1.2, 1, 1, 1, 16);
  kit.box(exterior, lens, 0.03, 0.14, 0.14, -2.73, -1.98, -1.2);
  kit.sphere(exterior, radome, 1, 0, 1.4, -6.5, 0.6, 0.3, 1.2, 16);
  // Flare and chaff pods at the dispensers, satellite and radio antennas, the refuelling probe fairing.
  for (const p of LOADOUTS[d.id]?.dispensers ?? []) {
    const out = Math.sign(p[0]) || 1;
    kit.box(exterior, dark, 0.16, 0.34, 0.6, p[0] + out * 0.05, p[1], p[2]);
    for (let k = 0; k < 3; k++) kit.box(exterior, soot, 0.02, 0.07, 0.07, p[0] + out * 0.14, p[1] - 0.1 + k * 0.1, p[2] - 0.15);
  }
  kit.box(exterior, dark, 0.04, 0.5, 0.35, 0, 1.6, -8.5, 0.35);
  kit.box(exterior, dark, 0.04, 0.35, 0.3, 0, 1.6, 5.0, 0.35);
  kit.box(exterior, dark, 0.04, 0.3, 0.25, 0.4, -2.5, -4.0, -0.35);
  kit.sphere(exterior, paint, 1, 0, 1.45, -9.4, 0.35, 0.14, 0.6, 12);
  kit.cyl(exterior, paint, 0.12, 0.16, 2.4, 1.6, 1.0, -12.2, 'z', 10);

  const L2 = lights(exterior, [[-semi, wy, 0.2], [semi, wy, 0.2], [0, 1.4, 15.0]], [0, 1.6, -4.4], 0.1);
  L2.landingLight.position.set(0, -2.1, -11.5);
  L2.landingLight.target.position.set(0, -12, -60);
  root.add(L2.landingLight, L2.landingLight.target);
  const materials = finish(root, kit);
  blurMat.needsUpdate = true;
  const eye = new THREE.Vector3(-0.62, 0.76, -10.4);
  let interior: GunshipDeck | null = null;
  return {
    kind: 'jet', root, exterior, shell, cockpit, ...noRotor(),
    eye, ...L2, exhaust: new THREE.Vector3(-5.9, 1.55, -0.2), materials, missiles: [],
    gear, flames: [], rudders, elevons, bombs: [], gatlings, props,
    updateCockpit: (f: CockpitFrame) => {
      if (!interior) {
        interior = new GunshipDeck(eye);
        cockpit.add(interior.group);
      }
      interior.update(f);
    },
    dispose: () => {
      interior?.dispose();
      root.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    },
  };
}

// ---- Ground vehicles -----------------------------------------------------------------------

/** A hull from a side profile (z, y pairs) extruded across its width, centred. */
function profileGeo(profile: [number, number][], width: number, bevel = 0.05): THREE.BufferGeometry {
  const s = new THREE.Shape(profile.map(([z, y]) => new THREE.Vector2(z, y)));
  const g = new THREE.ExtrudeGeometry(s, { depth: width, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2 });
  g.rotateY(-Math.PI / 2).translate(width / 2, 0, 0);
  g.computeVertexNormals();
  return g;
}

/** 2D convex hull (monotone chain) of [z, y] points. */
function hull2(pts: [number, number][]): [number, number][] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: [number, number][] = [], up: [number, number][] = [];
  for (const q of p) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
    lo.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop();
    up.push(q);
  }
  return [...lo.slice(0, -1), ...up.slice(0, -1)];
}

export function buildGroundModel(d: GroundData): VehicleModel {
  const root = new THREE.Group(), exterior = new THREE.Group(), shell = new THREE.Group(), cockpit = new THREE.Group();
  root.add(exterior, cockpit);
  exterior.add(shell);
  const kit = new Kit();
  const L = d.body.length, W = d.body.width, run = d.running, t = d.turret;
  const desert = d.class === 'mbt' || d.class === 'light';
  const tx = armourTextures(!desert);
  const armour = (color: number, rough = 0.82) =>
    new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0.12, map: tx.map, bumpMap: tx.bump, bumpScale: 1.6, roughnessMap: tx.rough });
  const body = armour(desert ? 0xb59c70 : 0xffffff);
  const bodyDark = armour(desert ? 0x9a845c : 0xc8c8c8);
  const mud = armour(0x6a5a44, 0.95);
  const dark = armour(0x34362f, 0.8);
  const steel = new THREE.MeshStandardMaterial({ color: 0x4a4c4e, roughness: 0.45, metalness: 0.7, bumpMap: tx.bump, bumpScale: 0.8 });
  const bare = new THREE.MeshStandardMaterial({ color: 0x8a8c8e, roughness: 0.3, metalness: 0.9 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x1a1a19, roughness: 0.95, metalness: 0, bumpMap: tx.bump, bumpScale: 2 });
  const cloth = new THREE.MeshStandardMaterial({ color: desert ? 0x8c7a56 : 0x55603e, roughness: 0.98, metalness: 0, bumpMap: tx.bump, bumpScale: 3 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x2a3a40, roughness: 0.05, metalness: 0.4, transparent: true, opacity: 0.7, clearcoat: 1 });
  const optic = new THREE.MeshStandardMaterial({ color: 0x10181c, roughness: 0.05, metalness: 0.9, envMapIntensity: 2 });
  const lamp = new THREE.MeshStandardMaterial({ color: 0xe8e4d8, roughness: 0.1, metalness: 0.6, emissive: 0x403a30 });
  const amber = new THREE.MeshStandardMaterial({ color: 0xc87020, roughness: 0.3, emissive: 0x301000 });
  const soot = sootMaterial();
  const wheels: NonNullable<VehicleModel['wheels']> = [];
  const spinners: THREE.Object3D[] = [];
  const gatlings: THREE.Object3D[] = [];
  const turret = new THREE.Group();
  const gun = new THREE.Group();
  turret.position.set(0, t.y, t.z);
  gun.position.set(0, t.gunY, 0);
  turret.add(gun);
  exterior.add(turret);
  let muzzleZ = -t.barrel;
  // Where the interior view sits, in turret axes. The Humvee's gunner stands in the roof ring behind the .50 cal.
  let crew: CrewGeo = { cls: d.class, eye: new THREE.Vector3(0, 0.66, 0.8), outline: [], th: 0, floorY: 0, ringR: 0.5, gunY: t.gunY };
  const rnd = rng(d.id.length * 977 + d.id.charCodeAt(0));

  /** A smoke grenade launcher cluster: tubes angled up and out. */
  const smokeLaunchers = (parent: THREE.Object3D, x: number, y: number, z: number, side: number, n = 4) => {
    kit.box(parent, dark, 0.3, 0.12, 0.35, x, y - 0.06, z);
    for (let i = 0; i < n; i++) kit.cyl(parent, dark, 0.045, 0.05, 0.28, x, y + 0.08, z - 0.15 + (i / Math.max(1, n - 1)) * 0.3, 'z', 8, 0.6, side * 0.6, 0);
  };
  /** A periscope block with its glass. */
  const periscope = (parent: THREE.Object3D, x: number, y: number, z: number, ry = 0) => {
    kit.box(parent, dark, 0.16, 0.1, 0.12, x, y, z, 0, ry);
    kit.box(parent, optic, 0.12, 0.06, 0.01, x - Math.sin(ry) * 0.065, y + 0.01, z - Math.cos(ry) * 0.065, 0, ry);
  };
  /** A whip antenna on a spring base. */
  const antenna = (parent: THREE.Object3D, x: number, y: number, z: number, h: number) => {
    kit.cyl(parent, dark, 0.04, 0.05, 0.12, x, y + 0.06, z);
    kit.cyl(parent, dark, 0.006, 0.012, h, x, y + 0.12 + h / 2, z, 'y', 5, 0.06, 0, 0.04);
  };
  /** A machine gun on a pintle: receiver, barrel, flash hider, ammunition box, grips. */
  const mgun = (parent: THREE.Object3D, x: number, y: number, z: number, heavy: boolean) => {
    const s = heavy ? 1 : 0.7;
    kit.cyl(parent, dark, 0.03, 0.03, 0.3, x, y - 0.15, z + 0.1);
    kit.box(parent, steel, 0.14 * s, 0.15 * s, 0.6 * s, x, y, z);
    kit.cyl(parent, steel, 0.022 * s, 0.026 * s, 1.1 * s, x, y + 0.01, z - 0.85 * s, 'z', 8);
    kit.cyl(parent, steel, 0.04 * s, 0.04 * s, 0.12 * s, x, y + 0.01, z - 1.4 * s, 'z', 8);
    kit.box(parent, cloth, 0.14, 0.2, 0.3, x - 0.16, y - 0.05, z + 0.05);
    kit.box(parent, steel, 0.12, 0.05, 0.06, x, y - 0.02, z + 0.34 * s);
  };
  /** Rows of bolt heads along the top and bottom edges of a plate. */
  const bolts = (parent: THREE.Object3D, x: number, y: number, z: number, w: number, h: number, n: number, axis: 'x' | 'z') => {
    for (let i = 0; i < n; i++) {
      const u = -w / 2 + 0.06 + (i / Math.max(1, n - 1)) * (w - 0.12);
      for (const v of [-h / 2 + 0.05, h / 2 - 0.05]) {
        if (axis === 'x') kit.cyl(parent, steel, 0.022, 0.022, 0.03, x, y + v, z + u, 'x', 6);
        else kit.cyl(parent, steel, 0.022, 0.022, 0.03, x + u, y + v, z, 'z', 6);
      }
    }
  };

  const parts: BodyKit = { d, kit, exterior, shell, turret, gun, cockpit, body, bodyDark, mud, dark, steel, bare, rubber, cloth, glass, optic, lamp, amber, soot, smokeLaunchers, periscope, antenna };
  let screws: THREE.Object3D[] | undefined;
  let cabSkin: THREE.Object3D[] = [], trays: THREE.Object3D[] = [];

  if (d.tracked) {
    const mbt = d.class === 'mbt';
    const yb = run.y + 0.02;
    const yd = t.y - 0.04;
    const ys = run.y + run.radius + 0.22;
    const zf = -L / 2, zr = L / 2;
    const inner = run.track - 0.68;
    // Lower hull between the tracks.
    const lower: [number, number][] = mbt
      ? [[zf + 0.85, yb], [zf + 0.05, yb + 0.5], [zf + 0.12, ys + 0.05], [zr, ys + 0.05], [zr, yb + 0.3], [zr - 0.6, yb]]
      : [[zf + 0.6, yb], [zf, yb + 0.55], [zf, ys + 0.05], [zr, ys + 0.05], [zr, yb + 0.25], [zr - 0.45, yb]];
    kit.geo(shell, mud, profileGeo(lower, inner));
    // Upper hull: sponsons over the tracks out to full width.
    const upper: [number, number][] = mbt
      ? [[zf + 0.1, ys], [zf + 0.05, ys + 0.12], [zf + 2.0, yd], [zr - 0.3, yd], [zr, yd - 0.12], [zr, ys]]
      : [[zf + 0.05, ys], [zf, ys + 0.2], [zf + 1.4, yd - 0.05], [zf + 1.6, yd], [zr - 0.1, yd], [zr, yd - 0.08], [zr, ys]];
    kit.geo(shell, body, profileGeo(upper, W - 0.66));
    // Fenders over the tracks, and the segmented, bolted side skirts with rubber flaps.
    for (const sx of [-1, 1]) {
      kit.box(shell, body, 0.36, 0.05, L * 0.99, sx * (W / 2 - 0.16), ys + 0.05, 0);
      const n = mbt ? 7 : 6, seg = (L * 0.94) / n, h = mbt ? 0.82 : 0.7;
      for (let i = 0; i < n; i++) {
        const z = -L * 0.47 + seg * (i + 0.5), y = ys + 0.02 - h / 2;
        kit.box(shell, i === 0 ? bodyDark : body, 0.07, h, seg - 0.03, sx * (W / 2 - 0.03), y, z);
        bolts(shell, sx * (W / 2 + 0.01), y, z, seg - 0.03, h, 4, 'x');
        kit.box(shell, rubber, 0.05, 0.08, seg - 0.03, sx * (W / 2 - 0.03), y - h / 2 - 0.03, z);
      }
      if (mbt) {
        kit.box(shell, steel, 0.08, 0.06, 1.6, sx * (W / 2 - 0.25), ys + 0.1, zr - 1.6);
        kit.cyl(shell, bare, 0.025, 0.025, 1.4, sx * (W / 2 - 0.3), ys + 0.14, zr - 1.6, 'z', 6);
      } else {
        kit.box(shell, body, 0.35, 0.35, 1.2, sx * (W / 2 - 0.2), ys + 0.25, zr - 1.0);
      }
      // Headlights in guards; tow eyes front and back.
      const hx = sx * (W / 2 - 0.42);
      kit.box(shell, steel, 0.22, 0.2, 0.12, hx, ys + 0.18, zf + 0.12);
      kit.box(shell, lamp, 0.12, 0.08, 0.02, hx, ys + 0.2, zf + 0.05);
      for (const o of [-0.12, 0.12]) kit.box(shell, steel, 0.03, 0.26, 0.2, hx + o, ys + 0.18, zf + 0.12);
      kit.geo(shell, steel, new THREE.TorusGeometry(0.1, 0.03, 6, 12), sx * 0.7, yb + 0.35, zf + 0.15, 0, Math.PI / 2);
      kit.geo(shell, steel, new THREE.TorusGeometry(0.1, 0.03, 6, 12), sx * 0.7, yb + 0.3, zr - 0.05, 0, Math.PI / 2);
      kit.box(shell, dark, 0.18, 0.12, 0.06, sx * (W / 2 - 0.4), yd - 0.12, zr + 0.02);
    }
    kit.box(shell, steel, 0.16, 0.12, 0.2, 0, yb + 0.4, zr + 0.1);
    if (mbt) {
      // Driver's hatch and periscopes at the top of the glacis.
      kit.cyl(shell, body, 0.42, 0.44, 0.08, 0, yd - 0.16, zf + 1.6, 'y', 16, -0.18);
      for (const a of [-0.45, 0, 0.45]) periscope(shell, Math.sin(a) * 0.38, yd - 0.1, zf + 1.3 + (1 - Math.cos(a)) * 0.3, a);
      // Engine deck grilles with slats, and the exhaust grille across the back.
      for (const sx of [-1, 0, 1]) {
        kit.box(shell, dark, 0.8, 0.03, 1.1, sx * 0.9, yd + 0.01, zr - 1.4);
        for (let k = 0; k < 9; k++) kit.box(shell, steel, 0.76, 0.04, 0.03, sx * 0.9, yd + 0.03, zr - 1.9 + k * 0.12);
      }
      kit.box(shell, dark, W - 1.0, 0.45, 0.06, 0, yd - 0.3, zr + 0.01);
      for (let k = 0; k < 6; k++) kit.box(shell, steel, W - 1.05, 0.03, 0.06, 0, yd - 0.48 + k * 0.07, zr + 0.03);
    } else {
      // IFV: trim vane, applique armour tiles, rear ramp with door, driver's hatch, exhaust grille.
      kit.box(shell, bodyDark, W - 0.9, 0.42, 0.06, 0, ys + 0.42, zf + 0.12, -0.3);
      bolts(shell, 0, ys + 0.42, zf + 0.08, W - 1.0, 0.42, 7, 'z');
      for (const sx of [-1, 1]) {
        for (let i = 0; i < 6; i++) for (let j = 0; j < 2; j++) {
          const z = zf + 1.4 + i * 0.75, y = ys + 0.2 + j * 0.32;
          kit.box(shell, j === 0 ? body : bodyDark, 0.06, 0.29, 0.72, sx * (W / 2 - 0.3), y, z);
          kit.cyl(shell, steel, 0.025, 0.025, 0.04, sx * (W / 2 - 0.26), y, z, 'x', 6);
        }
      }
      kit.box(shell, bodyDark, 1.5, yd - yb - 0.35, 0.08, 0, (yd + yb) / 2 + 0.1, zr + 0.02);
      kit.box(shell, bodyDark, 0.55, 0.8, 0.04, 0.35, (yd + yb) / 2 + 0.1, zr + 0.07);
      kit.cyl(shell, steel, 0.05, 0.05, 1.3, 0, yb + 0.25, zr + 0.05, 'x', 8);
      periscope(shell, -0.6, yd + 0.04, zf + 1.65);
      kit.cyl(shell, body, 0.3, 0.32, 0.06, -0.6, yd + 0.02, zf + 1.95);
      kit.box(shell, dark, 0.5, 0.04, 0.6, 0.8, yd - 0.02, zf + 1.7);
      for (let k = 0; k < 5; k++) kit.box(shell, steel, 0.46, 0.05, 0.03, 0.8, yd, zf + 1.45 + k * 0.12);
    }

    // Running gear: road wheels (they turn), idler, drive sprocket, return rollers, track links.
    const zIdler = run.z[0] - run.radius * 1.55, zSprocket = run.z[run.z.length - 1] + run.radius * 1.55;
    const yIdler = run.y + 0.12, ySprocket = run.y + 0.2;
    const rIdler = run.radius * 0.85, rSprocket = run.radius * 0.95;
    const yRet = run.y + run.radius + 0.12;
    const retZ = [0, 1, 2].map((k) => run.z[0] + ((k + 0.5) / 3) * (run.z[run.z.length - 1] - run.z[0]));
    for (const sx of [-1, 1]) {
      const x = sx * (run.track / 2);
      for (const z of run.z) {
        const w = new THREE.Group();
        w.rotation.order = 'YXZ';
        w.position.set(x, run.y, z);
        // Twin discs with rubber tyres (a gap for the guide horns), hub and bolts.
        for (const off of [-0.17, 0.17]) {
          kit.cyl(w, rubber, run.radius, run.radius, 0.2, off, 0, 0, 'x', 20);
          kit.cyl(w, dark, run.radius * 0.8, run.radius * 0.8, 0.22, off, 0, 0, 'x', 18);
        }
        kit.cyl(w, steel, run.radius * 0.3, run.radius * 0.3, 0.56, 0, 0, 0, 'x', 10);
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          kit.cyl(w, bare, 0.025, 0.025, 0.58, 0, Math.cos(a) * run.radius * 0.2, Math.sin(a) * run.radius * 0.2, 'x', 5);
        }
        exterior.add(w);
        wheels.push({ obj: w, x, z, y: run.y, steers: 0 });
        kit.box(exterior, steel, 0.12, 0.1, 0.5, x - sx * 0.35, run.y + 0.05, z - 0.2, 0.3);
      }
      kit.cyl(exterior, dark, rIdler, rIdler, 0.5, x, yIdler, zIdler, 'x', 18);
      kit.cyl(exterior, steel, rIdler * 0.35, rIdler * 0.35, 0.56, x, yIdler, zIdler, 'x', 10);
      kit.cyl(exterior, dark, rSprocket * 0.88, rSprocket * 0.88, 0.5, x, ySprocket, zSprocket, 'x', 18);
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        kit.box(exterior, steel, 0.48, 0.09, 0.09, x, ySprocket + Math.cos(a) * rSprocket, zSprocket + Math.sin(a) * rSprocket, a);
      }
      kit.cyl(exterior, steel, rSprocket * 0.4, rSprocket * 0.4, 0.56, x, ySprocket, zSprocket, 'x', 10);
      for (const z of retZ) kit.cyl(exterior, dark, 0.1, 0.1, 0.4, x, yRet, z, 'x', 10);
      // The track: links laid along the belt that wraps everything.
      const thick = 0.08, tw = 0.62;
      const circles: [number, number, number][] = [
        ...run.z.map((z): [number, number, number] => [z, run.y, run.radius]),
        [zIdler, yIdler, rIdler], [zSprocket, ySprocket, rSprocket],
        ...retZ.map((z): [number, number, number] => [z, yRet, 0.1]),
      ];
      const pts: [number, number][] = [];
      for (const [cz, cy, r] of circles) for (let k = 0; k < 32; k++) {
        const a = (k / 32) * Math.PI * 2;
        pts.push([cz + Math.cos(a) * (r + thick / 2), cy + Math.sin(a) * (r + thick / 2)]);
      }
      const path = hull2(pts);
      const segs = path.map((a, i) => {
        const b = path[(i + 1) % path.length];
        return { a, b, len: Math.hypot(b[0] - a[0], b[1] - a[1]) };
      });
      const total = segs.reduce((s, g) => s + g.len, 0);
      const n = Math.floor(total / 0.17), step = total / n;
      // Centre of the belt, so the guide horns can point toward it.
      const cyMid = (yRet + run.y) / 2, czMid = (zIdler + zSprocket) / 2;
      let si = 0, acc = 0;
      for (let i = 0; i < n; i++) {
        const s = i * step;
        while (si < segs.length - 1 && acc + segs[si].len < s) acc += segs[si++].len;
        const g = segs[si], f = (s - acc) / Math.max(1e-6, g.len);
        const z = g.a[0] + (g.b[0] - g.a[0]) * f, y = g.a[1] + (g.b[1] - g.a[1]) * f;
        const ang = Math.atan2(g.b[1] - g.a[1], g.b[0] - g.a[0]);
        kit.box(exterior, rubber, tw, thick, step * 0.8, x, y, z, ang);
        kit.box(exterior, steel, tw + 0.04, thick * 0.6, 0.04, x, y, z + Math.cos(ang) * step * 0.42, ang);
        const toMid = Math.hypot(czMid - z, cyMid - y) || 1;
        kit.box(exterior, steel, 0.06, 0.07, 0.08, x, y + ((cyMid - y) / toMid) * 0.06, z + ((czMid - z) / toMid) * 0.06, ang);
      }
    }

    // Turret: faceted body, ring, hatches, sights, stowage.
    const tw2 = mbt ? W * 0.74 : W * 0.5, tl = mbt ? L * 0.52 : L * 0.34, th = mbt ? 0.82 : 0.72;
    const tf = -tl * 0.5, tr = tl * 0.5;
    const outline: [number, number][] = mbt
      ? [[-tw2 * 0.28, tf], [tw2 * 0.28, tf], [tw2 * 0.5, tf + tl * 0.3], [tw2 * 0.5, tr - tl * 0.12], [tw2 * 0.42, tr + 0.4], [-tw2 * 0.42, tr + 0.4], [-tw2 * 0.5, tr - tl * 0.12], [-tw2 * 0.5, tf + tl * 0.3]]
      : [[-tw2 * 0.35, tf], [tw2 * 0.35, tf], [tw2 * 0.5, tf + tl * 0.35], [tw2 * 0.5, tr], [-tw2 * 0.5, tr], [-tw2 * 0.5, tf + tl * 0.35]];
    kit.geo(turret, body, plateGeo(outline, th));
    kit.cyl(turret, dark, tw2 * 0.45, tw2 * 0.47, 0.12, 0, -0.04, 0, 'y', 24);
    const cupX = mbt ? tw2 * 0.22 : -tw2 * 0.18, cupZ = tr * 0.25;
    // The commander, head up in the cupola over the fighting compartment.
    crew = { cls: d.class, eye: new THREE.Vector3(cupX, th + 0.12, cupZ), outline: outline.map(([x, z]): [number, number] => [x, z]), th, floorY: mbt ? -1.05 : -0.95, ringR: tw2 * 0.45, gunY: t.gunY, skin: body };
    // Inside, the hull is hidden (its deck would cover the basket): the deck and glacis the blocks
    // look out on are drawn here instead, open over the turret ring.
    {
      const hw = (W - 0.66) / 2, deckZ0 = mbt ? zf + 2.0 : zf + 1.6, deckZ1 = mbt ? zr - 0.3 : zr - 0.1;
      const deck = new THREE.Shape([new THREE.Vector2(-hw, -deckZ0), new THREE.Vector2(hw, -deckZ0), new THREE.Vector2(hw, -deckZ1), new THREE.Vector2(-hw, -deckZ1)]);
      const hole = new THREE.Path();
      hole.absarc(0, -t.z, tw2 * 0.5, 0, Math.PI * 2, false);
      deck.holes.push(hole);
      kit.geo(cockpit, body, new THREE.ShapeGeometry(deck, 24).rotateX(-Math.PI / 2), 0, yd, 0);
      const gz0 = mbt ? zf + 0.05 : zf, gy0 = mbt ? ys + 0.12 : ys + 0.2, gl = Math.hypot(deckZ0 - gz0, yd - gy0);
      kit.geo(cockpit, body, new THREE.PlaneGeometry(hw * 2, gl).rotateX(-Math.PI / 2), 0, (yd + gy0) / 2, (deckZ0 + gz0) / 2, -Math.atan2(yd - gy0, deckZ0 - gz0));
      for (const sx of [-1, 1]) kit.geo(cockpit, body, new THREE.PlaneGeometry(0.36, L * 0.99).rotateX(-Math.PI / 2), sx * (W / 2 - 0.16), ys + 0.076, 0);
    }
    kit.cyl(turret, body, 0.38, 0.4, 0.22, cupX, th + 0.11, cupZ, 'y', 16);
    kit.cyl(turret, bodyDark, 0.32, 0.32, 0.06, cupX, th + 0.25, cupZ, 'y', 16);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      periscope(turret, cupX + Math.sin(a) * 0.36, th + 0.12, cupZ - Math.cos(a) * 0.36, a);
    }
    if (mbt) {
      mgun(turret, cupX, th + 0.55, cupZ - 0.2, true);
      kit.cyl(turret, body, 0.33, 0.35, 0.08, -tw2 * 0.22, th + 0.04, cupZ, 'y', 16);
      mgun(turret, -tw2 * 0.22, th + 0.4, cupZ - 0.1, false);
      // Gunner's sight "doghouse" and the commander's thermal viewer.
      kit.box(turret, body, 0.5, 0.32, 0.6, tw2 * 0.28, th + 0.16, tf + 0.55);
      kit.box(turret, optic, 0.36, 0.2, 0.02, tw2 * 0.28, th + 0.18, tf + 0.24);
      kit.cyl(turret, dark, 0.14, 0.16, 0.25, -tw2 * 0.3, th + 0.12, tf + 0.7);
      kit.box(turret, dark, 0.28, 0.24, 0.3, -tw2 * 0.3, th + 0.36, tf + 0.7);
      kit.box(turret, optic, 0.2, 0.14, 0.02, -tw2 * 0.3, th + 0.37, tf + 0.54);
      // Wind sensor and antennas.
      kit.cyl(turret, dark, 0.015, 0.015, 0.6, 0, th + 0.3, tr - 0.2);
      kit.box(turret, dark, 0.15, 0.04, 0.04, 0, th + 0.62, tr - 0.2);
      antenna(turret, -tw2 * 0.4, th, tr - 0.1, 2.6);
      antenna(turret, tw2 * 0.4, th, tr - 0.1, 2.2);
      // Bustle rack: a rail cage with bedrolls and boxes.
      const rz0 = tr - 0.2, rz1 = tr + 1.0;
      for (const sx of [-1, 1]) for (const y of [th * 0.4, th * 0.95]) kit.rod(turret, steel, 0.025, [sx * tw2 * 0.46, y, rz0], [sx * tw2 * 0.46, y, rz1]);
      for (const y of [th * 0.4, th * 0.95]) kit.rod(turret, steel, 0.025, [-tw2 * 0.46, y, rz1], [tw2 * 0.46, y, rz1]);
      for (let k = 0; k <= 5; k++) {
        const x = -tw2 * 0.46 + (k / 5) * tw2 * 0.92;
        kit.rod(turret, steel, 0.02, [x, th * 0.4, rz1], [x, th * 0.95, rz1]);
      }
      for (let k = 0; k < 4; k++) {
        const x = -tw2 * 0.3 + k * tw2 * 0.2;
        if (k % 2) kit.cyl(turret, cloth, 0.2, 0.2, tw2 * 0.18, x, th * 0.62, tr + 0.55, 'x', 10);
        else kit.box(turret, k ? cloth : bodyDark, tw2 * 0.18, 0.4 + rnd() * 0.12, 0.7, x, th * 0.6, tr + 0.5, 0, (rnd() - 0.5) * 0.2);
      }
      for (const sx of [-1, 1]) {
        smokeLaunchers(turret, sx * tw2 * 0.5, th * 0.7, tf + tl * 0.33, sx, 6);
        kit.box(turret, body, 0.25, 0.4, tl * 0.45, sx * (tw2 * 0.5 + 0.12), th * 0.45, tr - tl * 0.3);
      }
    } else {
      kit.cyl(turret, body, 0.3, 0.32, 0.08, tw2 * 0.18, th + 0.04, tr * 0.2, 'y', 14);
      kit.box(turret, body, 0.36, 0.34, 0.44, tw2 * 0.15, th + 0.17, tf + 0.4);
      kit.box(turret, optic, 0.28, 0.2, 0.02, tw2 * 0.15, th + 0.2, tf + 0.17);
      antenna(turret, -tw2 * 0.4, th, tr - 0.1, 2.0);
      for (const sx of [-1, 1]) smokeLaunchers(turret, sx * tw2 * 0.5, th * 0.6, tf + 0.3, sx, 4);
      // TOW launcher box on the left, two tubes with caps.
      kit.box(turret, body, 0.55, 0.62, 1.4, -tw2 * 0.5 - 0.35, th * 0.75, 0.3);
      for (const y of [0.17, -0.17]) kit.cyl(turret, dark, 0.11, 0.11, 0.05, -tw2 * 0.5 - 0.35, th * 0.75 + y, -0.42, 'z', 12);
      kit.box(turret, steel, 0.2, 0.15, 0.5, -tw2 * 0.5 - 0.06, th * 0.6, 0.3);
    }
    // Gun: mantlet (canvas-covered on the tank), barrel with sleeve bands, fume extractor, muzzle sensor.
    const mw = mbt ? 0.9 : 0.42;
    kit.box(gun, mbt ? cloth : body, mw, 0.5, 0.5, 0, 0, tf - 0.05);
    kit.box(gun, body, mw + 0.1, 0.56, 0.2, 0, 0, tf + 0.12);
    const rb = mbt ? 0.1 : 0.05;
    const bz0 = tf - 0.25;
    kit.cyl(gun, mbt ? bodyDark : steel, rb * 0.86, rb, t.barrel, 0, 0, bz0 - t.barrel / 2, 'z', 16);
    if (mbt) {
      for (let k = 1; k < 6; k++) kit.cyl(gun, dark, rb * 1.12, rb * 1.12, 0.05, 0, 0, bz0 - (k / 6) * t.barrel * 0.95, 'z', 16);
      const ez = bz0 - t.barrel * 0.42;
      kit.cyl(gun, bodyDark, 0.17, 0.17, 0.95, 0, 0, ez, 'z', 18);
      kit.cyl(gun, bodyDark, 0.136, 0.17, 0.12, 0, 0, ez - 0.53, 'z', 18);
      kit.cyl(gun, bodyDark, 0.17, 0.136, 0.12, 0, 0, ez + 0.53, 'z', 18);
      kit.box(gun, dark, 0.08, 0.08, 0.18, 0, rb + 0.06, bz0 - t.barrel + 0.15);
      kit.cyl(gun, soot, rb * 0.75, rb * 0.75, 0.02, 0, 0, bz0 - t.barrel - 0.005, 'z', 14);
      kit.cyl(gun, dark, 0.04, 0.04, 0.2, 0.36, 0.02, tf - 0.32, 'z', 8);
    } else {
      kit.cyl(gun, steel, 0.09, 0.09, 0.8, 0, 0, bz0 - 0.3, 'z', 12);
      kit.cyl(gun, steel, 0.07, 0.07, 0.22, 0, 0, bz0 - t.barrel + 0.05, 'z', 10);
      kit.box(gun, dark, 0.2, 0.02, 0.14, 0, 0, bz0 - t.barrel + 0.05);
      kit.cyl(gun, dark, 0.03, 0.03, 0.5, 0.22, 0.02, tf - 0.2, 'z', 8);
    }
    muzzleZ = bz0 - t.barrel;
  } else {
    const light = d.class === 'light', lav = d.class === 'lav', wrecker = d.class === 'repair';
    const zf = -L / 2, zr = L / 2;
    const yFrame = run.y + run.radius * 0.3;
    // Chassis rails, cross members, axles and differentials (the LAV's hull is its own frame).
    if (!lav) {
      for (const sx of [-1, 1]) kit.box(shell, dark, 0.14, 0.26, L * 0.92, sx * (run.track / 2 - 0.45), yFrame, 0);
      for (let k = 0; k < 6; k++) kit.box(shell, dark, run.track - 0.9, 0.12, 0.12, 0, yFrame, -L * 0.42 + k * L * 0.17);
      for (const z of run.z) {
        kit.cyl(shell, dark, 0.08, 0.08, run.track - 0.25, 0, run.y, z, 'x', 10);
        kit.sphere(shell, dark, 0.22, 0, run.y, z, 1, 0.8, 0.9, 10);
      }
    }

    if (lav) ({ crew, muzzleZ, screws } = lavBody(parts));
    else if (wrecker) ({ crew, muzzleZ, hide: cabSkin } = wreckerBody(parts));
    else if (d.class === 'drone') ({ crew, muzzleZ, hide: cabSkin, missiles: trays = [] } = carrierBody(parts));
    else if (light) {
      // Humvee: wide, low hood; armoured cab; cargo bed; flared fenders.
      const yb = run.y + 0.25, yh = run.y + 0.98, yr = t.y - 0.02;
      const zc0 = zf + 1.55, zc1 = zr - 1.05;
      kit.geo(shell, body, profileGeo([[zf + 0.4, yb - 0.08], [zf + 0.05, yb], [zf, yb + 0.42], [zf + 0.12, yh - 0.05], [zc0, yh], [zr, yh - 0.02], [zr, yb]], W - 0.18));
      for (let k = 0; k < 8; k++) kit.box(shell, dark, 0.06, 0.01, 0.5, -0.5 + k * 0.14, yh + 0.005, zf + 0.6);
      kit.box(shell, dark, W - 0.7, 0.4, 0.04, 0, yb + 0.5, zf - 0.005);
      for (let k = 0; k < 7; k++) kit.box(shell, bodyDark, 0.05, 0.38, 0.05, -0.45 + k * 0.15, yb + 0.5, zf - 0.02);
      for (const sx of [-1, 1]) {
        kit.cyl(shell, steel, 0.09, 0.09, 0.06, sx * (W / 2 - 0.32), yb + 0.55, zf - 0.03, 'z', 12);
        kit.cyl(shell, lamp, 0.07, 0.07, 0.02, sx * (W / 2 - 0.32), yb + 0.55, zf - 0.06, 'z', 12);
        for (const z of run.z) kit.box(shell, body, 0.42, 0.08, run.radius * 2.4, sx * (run.track / 2), run.y + run.radius + 0.12, z, 0, 0, sx * -0.12);
        for (const [z0, z1] of [[zc0 + 0.05, zc0 + 1.0], [zc0 + 1.05, zc1 - 0.05]]) {
          const zm = (z0 + z1) / 2, dl = z1 - z0;
          kit.box(shell, bodyDark, 0.08, yh - yb - 0.1, dl - 0.04, sx * (W / 2 - 0.05), (yh + yb) / 2 + 0.05, zm);
          kit.box(shell, body, 0.1, 0.5, dl - 0.08, sx * (W / 2 - 0.06), yh + 0.27, zm);
          kit.box(shell, glass, 0.02, 0.38, dl - 0.25, sx * (W / 2 - 0.0), yh + 0.29, zm);
          kit.box(shell, steel, 0.04, 0.04, 0.14, sx * (W / 2), (yh + yb) / 2 + 0.2, z1 - 0.15);
          for (const y of [yb + 0.3, yh - 0.1]) kit.cyl(shell, steel, 0.025, 0.025, 0.1, sx * (W / 2 - 0.01), y, z0 + 0.05, 'y', 6);
        }
        kit.rod(shell, steel, 0.015, [sx * (W / 2 - 0.05), yh + 0.25, zc0 + 0.1], [sx * (W / 2 + 0.25), yh + 0.35, zc0 + 0.05]);
        kit.box(shell, dark, 0.05, 0.22, 0.16, sx * (W / 2 + 0.27), yh + 0.35, zc0 + 0.05);
        kit.box(shell, glass, (W - 0.5) / 2 - 0.06, 0.45, 0.03, (sx * (W - 0.5)) / 4, yh + 0.3, zc0 - 0.02, -0.12);
        kit.box(shell, body, 0.1, yr - yh, 0.12, sx * (W / 2 - 0.1), (yr + yh) / 2, zc0);
        kit.box(shell, dark, 0.12, 0.12, 0.03, sx * (W / 2 - 0.18), yh - 0.15, zr + 0.03);
        kit.box(shell, mud, 0.04, 0.4, 0.4, sx * (W / 2 - 0.2), yb + 0.1, zr + 0.02);
      }
      kit.box(shell, body, W - 0.15, 0.08, zc1 - zc0 + 0.1, 0, yr - 0.04, (zc0 + zc1) / 2);
      kit.box(shell, body, 0.1, yr - yh, 0.12, 0, (yr + yh) / 2, zc0);
      kit.box(shell, body, W - 0.15, yr - yh, 0.06, 0, (yr + yh) / 2, zc1);
      kit.box(shell, bodyDark, W - 0.3, 0.06, zr - zc1, 0, yh - 0.25, (zc1 + zr) / 2);
      kit.box(shell, body, W - 0.2, 0.35, 0.06, 0, yh - 0.05, zr);
      kit.cyl(shell, rubber, run.radius * 0.95, run.radius * 0.95, 0.3, 0.3, yh + 0.2, zr - 0.35, 'y', 16, Math.PI / 2 - 0.2);
      // Brush guard and winch.
      kit.rod(shell, steel, 0.035, [-0.6, yb + 0.15, zf - 0.12], [0.6, yb + 0.15, zf - 0.12]);
      for (const sx of [-1, 1]) kit.rod(shell, steel, 0.035, [sx * 0.6, yb + 0.15, zf - 0.12], [sx * 0.6, yb + 0.7, zf - 0.08]);
      kit.box(shell, dark, 0.5, 0.2, 0.2, 0, yb + 0.2, zf - 0.02);
      antenna(shell, -W / 2 + 0.25, yh - 0.05, zr - 0.15, 2.4);
      antenna(shell, W / 2 - 0.25, yh - 0.05, zr - 0.15, 2.0);
      // Gunner's ring, armoured shield with a window, and the .50 cal.
      kit.geo(turret, dark, new THREE.TorusGeometry(0.5, 0.06, 6, 24).rotateX(Math.PI / 2), 0, 0.02, 0);
      kit.box(turret, body, 1.0, 0.6, 0.05, 0, 0.42, -0.48);
      kit.box(turret, glass, 0.32, 0.2, 0.06, 0, 0.62, -0.48);
      for (const sx of [-1, 1]) kit.box(turret, body, 0.05, 0.5, 0.55, sx * 0.55, 0.38, -0.28, 0, sx * 0.35);
      kit.box(turret, body, 1.0, 0.1, 0.08, 0, 0.12, -0.48);
      mgun(gun, 0, 0, 0.1, true);
      kit.box(turret, cloth, 0.25, 0.2, 0.35, 0.3, 0.1, 0.15);
    } else {
      // 6×6 truck: cab over the front axle, a mission body behind.
      const cabL = 2.1, yc0 = yFrame + 0.12, yc1 = yc0 + 1.75;
      const zc1 = zf + cabL;
      kit.geo(shell, body, profileGeo([[zf + 0.05, yc0], [zf, yc0 + 0.9], [zf + 0.25, yc1 - 0.05], [zf + 0.35, yc1], [zc1, yc1], [zc1, yc0]], W - 0.05));
      for (const sx of [-1, 1]) {
        kit.box(shell, glass, (W - 0.5) / 2 - 0.05, 0.62, 0.03, (sx * (W - 0.5)) / 4, yc1 - 0.5, zf + 0.15, -0.28);
        kit.box(shell, glass, 0.03, 0.5, 0.9, sx * (W / 2 - 0.01), yc1 - 0.5, zf + 0.9);
        kit.box(shell, dark, 0.02, 0.02, 0.45, sx * 0.4, yc1 - 0.82, zf + 0.06, 0, 0, sx * 0.5);
        kit.box(shell, bodyDark, 0.04, 1.1, 1.1, sx * (W / 2), yc0 + 0.75, zf + 1.0);
        kit.box(shell, steel, 0.04, 0.04, 0.15, sx * (W / 2 + 0.02), yc0 + 0.75, zf + 1.4);
        for (const k of [0, 1]) kit.box(shell, steel, 0.35, 0.03, 0.45, sx * (W / 2 - 0.1), yc0 - 0.15 - k * 0.3, zf + 1.0);
        kit.rod(shell, steel, 0.018, [(sx * W) / 2, yc1 - 0.3, zf + 0.35], [sx * (W / 2 + 0.35), yc1 - 0.2, zf + 0.3]);
        kit.box(shell, dark, 0.06, 0.4, 0.22, sx * (W / 2 + 0.37), yc1 - 0.3, zf + 0.3);
        kit.box(shell, steel, 0.32, 0.2, 0.08, sx * (W / 2 - 0.35), yc0 + 0.3, zf - 0.03);
        kit.cyl(shell, lamp, 0.08, 0.08, 0.02, sx * (W / 2 - 0.42), yc0 + 0.3, zf - 0.08, 'z', 12);
        kit.box(shell, amber, 0.08, 0.06, 0.02, sx * (W / 2 - 0.22), yc0 + 0.3, zf - 0.08);
        for (const z of run.z) kit.box(shell, bodyDark, 0.5, 0.05, run.radius * 2.3, sx * (run.track / 2), run.y + run.radius + 0.1, z);
        kit.cyl(shell, bodyDark, 0.28, 0.28, 1.2, sx * (run.track / 2 - 0.05), yFrame, (run.z[0] + run.z[1]) / 2 + 0.3, 'z', 14);
        // Stabiliser jacks at the corners of the mission body.
        for (const z of [zc1 + 0.3, zr - 0.3]) {
          kit.box(shell, steel, 0.18, 0.18, 0.18, sx * (W / 2 + 0.05), yFrame + 0.1, z);
          // Stowed for driving: the feet sit well clear of the ground.
          kit.cyl(shell, bare, 0.05, 0.05, 0.25, sx * (W / 2 + 0.05), yFrame - 0.08, z);
          kit.cyl(shell, steel, 0.16, 0.16, 0.04, sx * (W / 2 + 0.05), yFrame - 0.21, z);
        }
      }
      kit.box(shell, dark, W - 0.6, 0.45, 0.04, 0, yc0 + 0.45, zf - 0.02);
      for (let k = 0; k < 9; k++) kit.box(shell, bodyDark, 0.04, 0.43, 0.05, -0.85 + k * 0.21, yc0 + 0.45, zf - 0.04);
      kit.box(shell, steel, W + 0.05, 0.22, 0.15, 0, yc0 - 0.05, zf - 0.1);
      kit.cyl(shell, body, 0.4, 0.42, 0.08, 0.4, yc1 + 0.03, zf + 1.3);
      kit.cyl(shell, bodyDark, 0.14, 0.14, 1.4, -W / 2 + 0.25, yc1 - 0.3, zc1 + 0.15);
      kit.cyl(shell, steel, 0.08, 0.1, 1.6, W / 2 - 0.2, yc1 - 0.2, zc1 + 0.15);
      kit.cyl(shell, soot, 0.08, 0.08, 0.02, W / 2 - 0.2, yc1 + 0.61, zc1 + 0.15);
      // Mission body with access panels, latches and a generator at the back.
      const yDeck = t.y - 0.08;
      kit.box(shell, body, W, yDeck - yFrame - 0.1, zr - zc1 - 0.15, 0, (yDeck + yFrame + 0.1) / 2, (zc1 + zr) / 2 + 0.05);
      kit.box(shell, bodyDark, W + 0.04, 0.06, zr - zc1 - 0.1, 0, yDeck, (zc1 + zr) / 2 + 0.05);
      for (const sx of [-1, 1]) {
        for (let k = 0; k < 4; k++) {
          const z = zc1 + 0.6 + k * ((zr - zc1 - 1.0) / 3);
          kit.box(shell, bodyDark, 0.04, yDeck - yFrame - 0.35, 0.9, sx * (W / 2 + 0.01), (yDeck + yFrame) / 2 + 0.05, z);
          kit.box(shell, steel, 0.04, 0.04, 0.12, sx * (W / 2 + 0.03), (yDeck + yFrame) / 2 + 0.05, z + 0.3);
        }
        kit.box(shell, dark, 0.14, 0.1, 0.04, sx * (W / 2 - 0.2), yFrame + 0.25, zr + 0.02);
      }
      kit.box(shell, dark, 0.8, 0.5, 0.6, 0, yDeck + 0.25, zr - 0.5);
      for (let k = 0; k < 5; k++) kit.box(shell, steel, 0.76, 0.03, 0.02, 0, yDeck + 0.08 + k * 0.08, zr - 0.19);
      antenna(shell, -W / 2 + 0.2, yc1, zf + 1.9, 2.4);

      if (d.class === 'spaa') {
        // Turret with chamfered faces, a search radar turning on its mast at the back,
        // the tracking radar at the front, and a six-barrel rotary gun either side.
        kit.geo(turret, body, plateGeo([[-0.85, -1.1], [0.85, -1.1], [1.0, -0.6], [1.0, 1.1], [-1.0, 1.1], [-1.0, -0.6]], 1.0));
        kit.cyl(turret, dark, 0.9, 0.95, 0.12, 0, -0.04, 0, 'y', 24);
        kit.box(turret, bodyDark, 1.7, 0.05, 1.9, 0, 1.03, 0.05);
        for (let k = 0; k < 3; k++) periscope(turret, -0.5 + k * 0.5, 1.08, -0.95);
        kit.cyl(turret, body, 0.42, 0.42, 0.3, 0, 0.65, -1.2, 'z', 18);
        kit.cyl(turret, dark, 0.38, 0.32, 0.12, 0, 0.65, -1.4, 'z', 18);
        kit.cyl(turret, steel, 0.05, 0.05, 0.3, 0, 0.65, -1.55, 'z', 8);
        kit.cyl(turret, dark, 0.08, 0.1, 0.8, 0, 1.4, 0.75);
        const radar = new THREE.Group();
        radar.position.set(0, 1.85, 0.75);
        kit.geo(radar, dark, new THREE.CylinderGeometry(0.95, 0.95, 0.5, 24, 1, true, -0.7, 1.4).scale(1, 1, 0.35));
        kit.box(radar, steel, 0.06, 0.06, 0.5, 0, -0.05, -0.15);
        kit.box(radar, dark, 0.12, 0.1, 0.1, 0, -0.05, -0.42);
        turret.add(radar);
        spinners.push(radar);
        for (const sx of [-1, 1]) {
          const x = sx * 1.25, L = t.barrel;
          // Receiver and drive housing, the ammunition feed chute curling in from the turret side.
          kit.box(gun, body, 0.38, 0.55, 1.4, x, 0, 0.4);
          kit.box(gun, bodyDark, 0.4, 0.2, 0.6, x, 0.36, 0.5);
          kit.box(gun, dark, 0.22, 0.14, 0.3, x, 0.36, -0.15);
          kit.rod(gun, dark, 0.07, [x - sx * 0.19, 0.05, 0.7], [x - sx * 0.6, -0.1, 0.9]);
          kit.cyl(gun, dark, 0.15, 0.15, 0.12, x, 0, -0.3, 'z', 16);
          // The barrel cluster: six barrels round a spindle, held by a mid clamp and a muzzle clamp.
          const rot = new THREE.Group();
          rot.position.set(x, 0, 0);
          kit.cyl(rot, steel, 0.12, 0.13, 0.22, 0, 0, -0.45, 'z', 16);
          kit.cyl(rot, dark, 0.03, 0.03, L - 0.5, 0, 0, -(L + 0.1) / 2, 'z', 8);
          for (let i = 0; i < 6; i++) {
            const a = (i * Math.PI) / 3;
            kit.cyl(rot, steel, 0.024, 0.026, L - 0.5, Math.cos(a) * 0.08, Math.sin(a) * 0.08, -(L + 0.1) / 2, 'z', 8);
          }
          kit.cyl(rot, dark, 0.115, 0.115, 0.07, 0, 0, -L * 0.55, 'z', 16);
          kit.cyl(rot, dark, 0.11, 0.11, 0.1, 0, 0, -L + 0.28, 'z', 16);
          gun.add(rot);
          gatlings.push(rot);
        }
        kit.cyl(gun, dark, 0.06, 0.06, 2.5, 0, 0, 0.4, 'x', 10);
        muzzleZ = -t.barrel + 0.2;
        crew = {
          cls: d.class, eye: new THREE.Vector3(0, 0.85, -0.15), gunY: t.gunY, th: 0.98, floorY: 0.03, ringR: 0.9,
          outline: [[-0.85, -1.1], [0.85, -1.1], [1.0, -0.6], [1.0, 1.1], [-1.0, 1.1], [-1.0, -0.6]],
        };
      } else if (d.class === 'mlrs') {
        // Rocket artillery: a low turntable at the back, lift arms, and a six-cell pod that
        // swings round and up to fire. Stowed, the pod lies flat along the truck over the cab.
        kit.cyl(turret, dark, 0.85, 0.95, 0.3, 0, 0.05, 0, 'y', 24);
        kit.box(turret, bodyDark, 1.9, 0.25, 1.4, 0, 0.25, 0.2);
        for (const sx of [-1, 1]) {
          kit.box(turret, steel, 0.12, 0.5, 0.5, sx * 0.62, 0.55, 0.05);
          kit.rod(turret, bare, 0.06, [sx * 0.5, 0.25, -0.6], [sx * 0.5, 0.5, -1.4]);
        }
        const pl = t.barrel, pw = 1.08, ph = 0.98;
        // The pod: a box with stiffening bands, lifting eyes, and the cells' frangible caps at the mouth.
        kit.box(gun, body, pw, ph, pl, 0, 0, -pl / 2 + 0.35);
        for (let k = 0; k < 4; k++) kit.box(gun, bodyDark, pw + 0.04, ph + 0.04, 0.08, 0, 0, 0.2 - k * (pl - 0.4) / 3);
        for (const sx of [-1, 1]) {
          kit.geo(gun, steel, new THREE.TorusGeometry(0.07, 0.02, 6, 10), sx * 0.35, ph / 2 + 0.06, -0.3, 0, Math.PI / 2);
          kit.geo(gun, steel, new THREE.TorusGeometry(0.07, 0.02, 6, 10), sx * 0.35, ph / 2 + 0.06, -pl + 0.6, 0, Math.PI / 2);
          kit.box(gun, dark, 0.04, ph * 0.6, pl * 0.5, sx * (pw / 2 + 0.02), 0, -pl / 2);
        }
        const mouth = -pl + 0.35;
        for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) {
          const cx = (i - 1) * 0.32, cy = (j - 0.5) * 0.4;
          kit.cyl(gun, dark, 0.13, 0.13, 0.03, cx, cy, mouth - 0.01, 'z', 14);
          kit.cyl(gun, steel, 0.145, 0.145, 0.015, cx, cy, mouth - 0.005, 'z', 14);
        }
        // Lift rams from the turntable to the underside of the pod.
        for (const sx of [-1, 1]) kit.cyl(gun, bare, 0.05, 0.05, 1.2, sx * 0.4, -ph / 2 - 0.1, -0.9, 'z', 8, 0.25);
        muzzleZ = mouth;
        // The crew ride in the cab, in hull axes: the commander on the right with the fire-control
        // displays, the driver on the left.
        crew = {
          cls: d.class, hull: true, eye: new THREE.Vector3(0.45, yc1 - 0.42, zf + 1.15), gunY: t.gunY, th: yc1 - 0.03, floorY: yc0 + 0.05, ringR: 0,
          outline: [[-(W - 0.05) / 2, zf], [(W - 0.05) / 2, zf], [(W - 0.05) / 2, zc1], [-(W - 0.05) / 2, zc1]],
        };
      } else {
        // SAM: base with an equipment cabinet, a phased-array panel that sweeps, two four-cell launchers.
        kit.cyl(turret, dark, 0.75, 0.85, 0.5, 0, 0.2, 0, 'y', 20);
        kit.box(turret, body, 1.2, 0.8, 0.9, 0, 0.7, 0.6);
        for (let k = 0; k < 4; k++) kit.box(turret, steel, 1.0, 0.03, 0.02, 0, 0.45 + k * 0.15, 1.06);
        kit.cyl(turret, dark, 0.06, 0.08, 0.8, 0, 1.4, 0.6);
        const panel = new THREE.Group();
        panel.position.set(0, 1.9, 0.5);
        kit.box(panel, body, 1.4, 1.0, 0.18, 0, 0, 0);
        kit.box(panel, dark, 1.3, 0.9, 0.02, 0, 0, -0.1);
        for (let i = 0; i < 7; i++) for (let j = 0; j < 5; j++) kit.box(panel, steel, 0.12, 0.12, 0.02, -0.54 + i * 0.18, -0.36 + j * 0.18, -0.11);
        turret.add(panel);
        spinners.push(panel);
        for (const sx of [-1, 1]) {
          const x = sx * 1.05;
          kit.box(gun, body, 0.95, 0.95, 3.2, x, 0, -0.4);
          for (let k = 0; k < 3; k++) kit.box(gun, bodyDark, 0.99, 0.99, 0.08, x, 0, -1.7 + k * 1.3);
          for (let k = 0; k < 4; k++) {
            const cx = x + ((k % 2) - 0.5) * 0.44, cy = ((k >> 1) - 0.5) * 0.44;
            kit.cyl(gun, dark, 0.18, 0.18, 0.04, cx, cy, -2.02, 'z', 14);
            kit.cyl(gun, steel, 0.2, 0.2, 0.02, cx, cy, -2.0, 'z', 14);
          }
          kit.box(gun, steel, 0.2, 0.5, 0.4, sx * 0.5, 0, 0.6);
        }
        kit.cyl(gun, dark, 0.08, 0.08, 1.4, 0, 0, 0.6, 'x', 10);
        muzzleZ = -2.0;
        // The operator's cab between the launchers, glazed forward, at the sides and overhead.
        kit.box(turret, body, 1.1, 1.3, 1.2, 0, 1.1, -0.6);
        kit.box(turret, bodyDark, 1.16, 0.06, 1.26, 0, 1.76, -0.6);
        kit.box(turret, glass, 0.9, 0.55, 0.02, 0, 1.4, -1.21);
        for (const sx of [-1, 1]) kit.box(turret, glass, 0.02, 0.5, 0.55, sx * 0.555, 1.4, -0.85);
        kit.box(turret, glass, 0.8, 0.02, 0.8, 0, 1.79, -0.65);
        for (const sx of [-1, 1]) kit.box(turret, steel, 0.04, 0.04, 0.3, sx * 0.57, 0.9, -0.3);
        crew = {
          cls: d.class, eye: new THREE.Vector3(0, 1.35, -0.3), gunY: t.gunY, th: 1.75, floorY: 0.46, ringR: 0.8,
          outline: [[-0.55, -1.2], [0.55, -1.2], [0.55, 0], [-0.55, 0]],
        };
      }
    }

    // Wheels: tyre with sidewalls and tread blocks, rim, hub and nuts.
    for (const [axle, z] of run.z.entries()) {
      for (const sx of [-1, 1]) {
        const w = new THREE.Group();
        w.rotation.order = 'YXZ';
        w.position.set((sx * run.track) / 2, run.y, z);
        const r = run.radius, tw = light ? 0.34 : 0.4;
        kit.cyl(w, rubber, r * 0.96, r * 0.96, tw, 0, 0, 0, 'x', 24);
        for (const s of [-1, 1]) kit.geo(w, rubber, new THREE.TorusGeometry(r * 0.9, tw * 0.22, 6, 24).rotateY(Math.PI / 2), s * tw * 0.32);
        for (let k = 0; k < 22; k++) {
          const a = (k / 22) * Math.PI * 2;
          for (const s of [-1, 1]) kit.box(w, rubber, tw * 0.42, 0.05, 0.08, s * tw * 0.22, Math.cos(a) * r, Math.sin(a) * r, a, 0, s * 0.35);
        }
        kit.cyl(w, light ? bodyDark : dark, r * 0.6, r * 0.6, tw + 0.02, 0, 0, 0, 'x', 18);
        kit.cyl(w, steel, r * 0.25, r * 0.3, tw * 0.5 + 0.1, sx * tw * 0.3, 0, 0, 'x', 12);
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          kit.cyl(w, bare, 0.02, 0.02, 0.04, sx * (tw / 2 + 0.02), Math.cos(a) * r * 0.42, Math.sin(a) * r * 0.42, 'x', 6);
        }
        exterior.add(w);
        wheels.push({ obj: w, x: (sx * run.track) / 2, z, y: run.y, steers: axle === 0 ? 1 : axle < (run.steered ?? 1) ? 0.6 : 0 });
      }
    }
  }

  // Lights: tail lights (red), a blackout marker (green, small), a headlight (white); the beacon sits inside the hull.
  const H = d.body.height;
  const lt = lights(exterior, [[-W / 2 + 0.25, run.y + 0.9, L / 2 + 0.03], [W / 2 - 0.3, run.y + 0.9, L / 2 + 0.03], d.class === 'lav' ? [0.91, run.y + 1.03, -L / 2 + 0.25] : d.class === 'repair' || d.class === 'drone' ? [W / 2 - 0.39, run.y + 0.32, -L / 2 - 0.16] : [W / 2 - 0.35, run.y + 0.95, -L / 2 - 0.05]], [0, run.y + 0.5, 0], 0.045);
  lt.landingLight.position.set(0, run.y + 1, -L / 2);
  lt.landingLight.target.position.set(0, run.y - 1, -L / 2 - 30);
  root.add(lt.landingLight, lt.landingLight.target);
  const materials = finish(root, kit);
  // From inside a closed turret, its own armour and the hull would hide the compartment; the truck
  // cabins' turrets are hidden for the same reason, and the Humvee's open ring sees everything.
  const turretSkin = turret.children.filter((o) => (o as THREE.Mesh).isMesh);
  // The cab's outside panes are flat stand-ins: from the seat, the interior's own glass is what shows.
  const cabGlass = shell.children.filter((o) => (o as THREE.Mesh).material === glass);
  // In a tank or IFV the outside gun mount reaches back through the turret front, into the crew's space.
  const hideInside = d.class === 'mbt' || d.class === 'ifv' || d.class === 'lav' ? [shell, ...turretSkin, gun] : d.class === 'light' ? [] : [...(crew.hull ? [] : turretSkin), ...cabGlass, ...cabSkin];
  // A station in the truck's cab stays put; the others turn with the turret (the game keeps crewEye).
  const crewLocal = crew.hull ? undefined : crew.eye.clone();
  let station: CrewStation | null = null;
  return {
    kind: 'ground', root, exterior, shell, cockpit, ...noRotor(),
    eye: new THREE.Vector3(0, t.y + 1.2, t.z),
    crewLocal, crewEye: crewLocal ? crewLocal.clone().add(turret.position) : crew.eye.clone(), hideInside,
    ...lt, exhaust: new THREE.Vector3(0, H * 0.3 + run.y, L / 2), materials, missiles: trays,
    turret, gun, wheels, spinners, gatlings, screws,
    updateCockpit: (f: CockpitFrame) => {
      if (!station) {
        station = new CrewStation(crew, { y: t.y, z: t.z });
        cockpit.add(station.group);
      }
      station.update(f);
    },
    dispose: () => {
      station?.dispose();
      root.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    },
    // The muzzle in gun-cradle axes, for flashes.
    ...{ muzzleZ },
  } as VehicleModel;
}

/** Someone on foot, for the menu: in the world, players' soldiers are drawn with the squads. */
function buildSoldierModel(id: string): VehicleModel {
  const root = new THREE.Group(), exterior = new THREE.Group(), parts = [bodyGeometry(roleOf(id)), heldGeometry(LOADOUTS[id]?.arms?.[0].look ?? 'rifle')];
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 });
  mat.onBeforeCompile = (sh) => clothe(sh, '0.05');
  for (const geo of parts) {
    // The team's bands, in khaki.
    const col = geo.attributes.color, stuff = geo.attributes.stuff;
    for (let i = 0; i < col.count; i++) if (stuff.getX(i) === Stuff.Team) col.setXYZ(i, 0.16, 0.14, 0.08);
    exterior.add(new THREE.Mesh(geo, mat));
  }
  root.add(exterior);
  const none = () => new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0 }));
  const light = new THREE.SpotLight(0xffffff, 0);
  return {
    kind: 'foot', root, exterior, shell: new THREE.Group(), cockpit: new THREE.Group(), rotor: new THREE.Group(), blades: new THREE.Group(), rotorBlur: none(),
    tailRotor: new THREE.Group(), tailBlades: new THREE.Group(), tailBlur: none(), eye: new THREE.Vector3(0, 0.72, 0), beacon: new THREE.MeshBasicMaterial(), navLights: [],
    landingLight: light, bladeTilts: [], droop: 0, exhaust: new THREE.Vector3(), materials: [], missiles: [], updateCockpit: () => {},
    dispose: () => {
      for (const g of parts) g.dispose();
      mat.dispose();
    },
  };
}

/** Model for any vehicle. */
export function buildVehicleModel(spec: VehicleSpec): VehicleModel {
  if (isFoot(spec)) return buildSoldierModel(spec.id);
  // One model for all its shapes, whichever of them is asked for.
  if (spec.id === OSPREY_ID) {
    const o = buildOspreyModel(OSPREY_HELI);
    restOsprey(o.osprey!.parts, new OspreyJoints(), isJet(spec) ? 'jet' : isGround(spec) ? 'ground' : 'heli');
    weather(o.root, o.materials, 'heli');
    return o;
  }
  const m: VehicleModel = isJet(spec) ? (spec.gunship ? buildGunshipModel(spec) : buildJetModel(spec)) : isGround(spec) ? buildGroundModel(spec) : { ...buildHeliModel(spec), kind: 'heli' };
  weather(m.root, m.materials, kindOf(spec) as FormKind);
  return m;
}
