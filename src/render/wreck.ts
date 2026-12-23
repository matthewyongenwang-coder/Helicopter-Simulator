import * as THREE from 'three';
import { AIRCRAFT_VISUAL } from '../data/aircraftVisual';
import { OSPREY } from '../data/osprey';
import { kindOf, type VehicleSpec } from '../data/vehicles';
import { SurfaceKind, type Environment, type SphereContact, type SurfaceHit } from '../sim/types';
import type { Effects, TrailState } from './effects';
import type { Engine } from './engine';
import { skinTextures } from './heliDetail';
import type { VehicleModel } from './vehicleModels';

/** One part the airframe can shed. */
interface PartSpec {
  name: string;
  /** What it hangs from: when that goes, this goes with it. -1: the hull itself. */
  parent: number;
  /** Impact speed that tears it off, m/s. */
  strength: number;
  /** Extra kick when it goes, m/s along x (away from the centre line), up, and z. */
  kick?: [number, number, number];
}

interface Part extends PartSpec {
  mesh: THREE.Mesh;
  /** Centre in the vehicle's axes. */
  center: THREE.Vector3;
  /** Half-sizes about the centre. */
  half: THREE.Vector3;
  /** The outermost points, in the vehicle's axes: what touches the ground. */
  points: THREE.Vector3[];
  /** Surface area of skin, m²: stands in for mass. */
  area: number;
  chunk: Chunk | null;
}

/** One or more parts still joined together, flying on their own. */
interface Chunk {
  parts: Part[];
  group: THREE.Group;
  /** Centre in the vehicle's axes; contact points and half-sizes about it. */
  center: THREE.Vector3;
  points: THREE.Vector3[];
  p: { x: number; y: number; z: number };
  v: THREE.Vector3;
  q: THREE.Quaternion;
  /** Spin in world axes, rad/s. */
  w: THREE.Vector3;
  /** Inverse mass (per m² of skin) and inverse inertia about its own axes. */
  im: number;
  ii: THREE.Vector3;
  radius: number;
  /** How much the air slows it. */
  drag: number;
  still: number;
  asleep: boolean;
  burn: number;
  trail: TrailState;
  scrape: number;
  touching: boolean;
}

/** A piece hitting the ground hard, for sound and dust. */
export interface WreckHit {
  x: number;
  y: number;
  z: number;
  /** Speed into the surface, m/s. */
  speed: number;
  /** 0..1: how big the piece is. */
  size: number;
}

const STEP = 1 / 90;
const MAX_POINTS = 12;
const G = 9.81;

const hash = (x: number, y: number, z: number): number => {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
};
/** Ragged offset for the tear lines, m. */
const tear = (a: number, b: number): number => Math.sin(a * 4.3 + b * 2.1) * 0.5 + Math.sin(a * 11.3 - b * 7.7) * 0.3 + Math.sin(b * 17.9 + a * 3.1) * 0.2;

/** Directions whose farthest points make up a part's contact points. */
const PROBES: THREE.Vector3[] = [];
for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) PROBES.push(new THREE.Vector3(x, y, z).normalize());

/**
 * Burnt, torn metal. One material serves every wreck: paint, scorching and soot are baked into
 * the vertex colours, the inside faces show bare ribs, and torn edges glow for a while.
 */
let shared: THREE.MeshStandardMaterial | null = null;
const uGlowTime = { value: 0 };
function wreckMaterial(): THREE.MeshStandardMaterial {
  if (shared) return shared;
  const skin = skinTextures();
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, map: skin.map, bumpMap: skin.bump, bumpScale: 2.2, roughness: 0.9, metalness: 0.2, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uNow = uGlowTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 torn;\nvarying vec3 vTorn;\nvarying vec3 vAt;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTorn = torn;\nvAt = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNow;\nvarying vec3 vTorn;\nvarying vec3 vAt;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        if (!gl_FrontFacing) {
          // Inside the skin: primer, soot, and the frames and stringers it was riveted to.
          float frame = smoothstep(0.42, 0.46, abs(fract(vAt.z * 1.7) - 0.5));
          float stringer = smoothstep(0.43, 0.47, abs(fract((vAt.x + vAt.y) * 2.6) - 0.5));
          diffuseColor.rgb = mix(vec3(0.045, 0.048, 0.04), vec3(0.15, 0.15, 0.135), max(frame, stringer * 0.7)) * (0.35 + 0.65 * vTorn.y);
        }`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          // Torn metal, red hot at the lip, dulling over half a minute.
          float age = uNow - vTorn.z;
          float hot = vTorn.x * exp(-age * 0.12) * (0.6 + 0.4 * sin(uNow * 9.0 + vAt.x * 13.0 + vAt.y * 7.0));
          totalEmissiveRadiance += vec3(2.6, 0.55, 0.09) * hot * hot;
        }`,
      );
  };
  m.customProgramCacheKey = () => 'wreck';
  shared = m;
  return m;
}

/** A hidden scrap in the scene, so the wreck shader is built at load, not in the middle of a crash. */
export function warmWreckShader(scene: THREE.Scene): void {
  const g = new THREE.BufferGeometry();
  const z = new Float32Array(9);
  for (const [k, n] of [['position', 3], ['normal', 3], ['color', 3], ['torn', 3], ['uv', 2]] as const) g.setAttribute(k, new THREE.BufferAttribute(z.slice(0, n * 3), n));
  const m = new THREE.Mesh(g, wreckMaterial());
  m.frustumCulled = false;
  m.castShadow = true;
  scene.add(m);
}

/** Where a kind of vehicle comes apart, and which part a point of it belongs to. */
interface Plan {
  parts: PartSpec[];
  /** Part index for a point in vehicle axes. */
  at(x: number, y: number, z: number): number;
}

function planFor(d: VehicleSpec, shapes: boolean): Plan {
  if (shapes) {
    // Everything that moves is a part of its own (see build), wherever it was in changing shape: only the fuselage is cut.
    return {
      parts: [
        { name: 'hull', parent: -1, strength: Infinity },
        { name: 'nose', parent: 0, strength: 17, kick: [0, 2, -5] },
        { name: 'tail', parent: 0, strength: 9, kick: [1, 3, 4] },
      ],
      at(x, y, z) {
        const e = tear(x, y) * 0.35;
        return z > OSPREY.tail * 0.5 + e ? 2 : z < OSPREY.nose * 0.55 + e ? 1 : 0;
      },
    };
  }
  const L = d.body.length, W = d.body.width;
  const kind = kindOf(d);
  if (kind === 'heli') {
    const v = AIRCRAFT_VISUAL[d.id] ?? AIRCRAFT_VISUAL.medium;
    const front = v.fuselage[0][0], [bz0, , , bz1] = v.boom;
    const nose = front + (bz0 - front) * 0.3, tail = bz0 + (bz1 - bz0) * 0.16, tip = bz0 + (bz1 - bz0) * 0.68;
    const belly = v.fuselage.reduce((m, s) => Math.min(m, s[3] - s[2]), Infinity);
    return {
      parts: [
        { name: 'hull', parent: -1, strength: Infinity },
        { name: 'nose', parent: 0, strength: 17, kick: [0, 2, -5] },
        { name: 'boom', parent: 0, strength: 7, kick: [2, 2, 3] },
        { name: 'tip', parent: 2, strength: 13, kick: [3, 3, 4] },
        { name: 'gear-left', parent: 0, strength: 10, kick: [4, 2, 0] },
        { name: 'gear-right', parent: 0, strength: 12, kick: [4, 2, 0] },
      ],
      at(x, y, z) {
        const e = tear(x, y) * 0.3;
        if (z > tip + e) return 3;
        if (z > tail + e) return 2;
        if (y < belly - 0.04) return x < 0 ? 4 : 5;
        return z < nose + e ? 1 : 0;
      },
    };
  }
  if (kind === 'jet') {
    const half = W / 2, body = Math.min(2.6, Math.max(1.35, L * 0.08));
    const mid = body + (half - body) * 0.52;
    return {
      parts: [
        { name: 'hull', parent: -1, strength: Infinity },
        { name: 'nose', parent: 0, strength: 18, kick: [0, 2, -6] },
        { name: 'tail', parent: 0, strength: 13, kick: [1, 4, 5] },
        { name: 'wing-left', parent: 0, strength: 11, kick: [6, 4, 1] },
        { name: 'wing-right', parent: 0, strength: 15, kick: [6, 4, 1] },
        { name: 'tip-left', parent: 3, strength: 16, kick: [5, 5, 2] },
        { name: 'tip-right', parent: 4, strength: 9, kick: [5, 5, 2] },
      ],
      at(x, y, z) {
        const e = tear(y + z, z) * 0.35, f = tear(x, y) * 0.35, ax = Math.abs(x);
        if (z > L * 0.25 + f) return 2;
        if (ax > mid + e && z > -L * 0.3) return x < 0 ? 5 : 6;
        if (ax > body + e && z > -L * 0.3) return x < 0 ? 3 : 4;
        return z < -L * 0.22 + f ? 1 : 0;
      },
    };
  }
  // Ground vehicles: side skirts and the engine deck come off; the turret and wheels are parts of their own.
  return {
    parts: [
      { name: 'hull', parent: -1, strength: Infinity },
      { name: 'skirt-left', parent: 0, strength: 12, kick: [5, 3, 0] },
      { name: 'skirt-right', parent: 0, strength: 19, kick: [5, 3, 0] },
      { name: 'deck', parent: 0, strength: 20, kick: [1, 9, 3] },
    ],
    at(x, y, z) {
      const e = tear(z, y) * 0.12;
      if (Math.abs(x) > W * 0.44 + e * 0.4) return x < 0 ? 1 : 2;
      if (z > L * 0.24 + e && y > d.body.height * 0.02 + e) return 3;
      return 0;
    },
  };
}

/** Triangles with both edges together under this are left out, m. */
const SMALL = 0.07;
/** Floats per vertex: position 3, normal 3, uv 2, colour 3, torn 3. */
const FLOATS = 14;

/** A part's triangles as they are gathered, interleaved and growing as needed. */
class Builder {
  data = new Float32Array(FLOATS * 1536);
  n = 0;
  area = 0;
  /** Room for one more triangle; returns where it goes. */
  tri(): number {
    const at = this.n;
    this.n += FLOATS * 3;
    if (this.n > this.data.length) {
      const d = new Float32Array(this.data.length * 2);
      d.set(this.data);
      this.data = d;
    }
    return at;
  }
}

/** Area of the triangle at `o`, m². */
function areaOf(D: Float32Array, o: number): number {
  const b = o + FLOATS, c = b + FLOATS;
  const ux = D[b] - D[o], uy = D[b + 1] - D[o + 1], uz = D[b + 2] - D[o + 2], vx = D[c] - D[o], vy = D[c + 1] - D[o + 1], vz = D[c + 2] - D[o + 2];
  const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
  return Math.sqrt(x * x + y * y + z * z) * 0.5;
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _n = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();
const _q = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _nm = new THREE.Matrix3();

/**
 * A destroyed vehicle: its own model cut into the parts it would really break into. The hull
 * keeps following the simulated body; whatever the impact tore loose flies, tumbles, scrapes and
 * burns by itself, and more can come off when the hull hits again.
 */
export class Wreck {
  /** Hard knocks since the last `takeHits`, for sound. */
  readonly hits: WreckHit[] = [];
  /** What cutting the model up took, ms. */
  buildMs = 0;
  private parts: Part[] = [];
  private chunks: Chunk[] = [];
  private root = new THREE.Group();
  private acc = 0;
  private hit: SurfaceHit = { height: 0, nx: 0, ny: 1, nz: 0, kind: SurfaceKind.Terrain };
  private sc: SphereContact = { nx: 0, ny: 0, nz: 0, depth: 0 };
  /** The hull's motion, for parts that let go later. */
  private vel = new THREE.Vector3();
  private spin = new THREE.Vector3();
  private at = { x: 0, y: 0, z: 0 };

  constructor(private engine: Engine, private fx: Effects, private env: Environment, spec: VehicleSpec, model: VehicleModel) {
    const t0 = performance.now();
    this.build(spec, model);
    this.buildMs = performance.now() - t0;
    engine.scene.add(this.root);
  }

  /** Cut the model's meshes up: every triangle goes to the part it belongs to, split where a tear crosses it. */
  private build(d: VehicleSpec, model: VehicleModel): void {
    const shapes = model.osprey?.parts, plan = planFor(d, !!shapes);
    const specs = [...plan.parts];
    const root = model.root;
    root.updateMatrixWorld(true);
    _inv.copy(root.matrixWorld).invert();
    // Parts that are already things of their own: blades, the turret, wheels, propellers.
    const own = new Map<THREE.Object3D, number>();
    const single = (o: THREE.Object3D | undefined, s: PartSpec) => {
      if (!o) return;
      own.set(o, specs.length);
      specs.push(s);
    };
    if (shapes) {
      const each = (list: THREE.Object3D[], part: (i: number) => PartSpec) => list.forEach((o, i) => o.visible && single(o, part(i)));
      const at = specs.length;
      each(shapes.wings, (i) => ({ name: 'wing', parent: 0, strength: 12 + i * 4, kick: [6, 4, 1] }));
      each(shapes.nacelles, (i) => ({ name: 'nacelle', parent: at + i, strength: 9 + i * 5, kick: [5, 5, 1] }));
      each(shapes.folds, (i) => ({ name: 'blade', parent: at + 2 + (i < OSPREY.blades ? 0 : 1), strength: 2 + (i % 3), kick: [9, 5, 0] }));
      each(shapes.fins, (i) => ({ name: 'fin', parent: 2, strength: 8 + i * 5, kick: [4, 4, 3] }));
      each(shapes.tailplane, () => ({ name: 'tailplane', parent: 2, strength: 14, kick: [1, 5, 4] }));
      each(shapes.arms, (i) => ({ name: 'guns', parent: 0, strength: 15 + i * 4, kick: [5, 5, -1] }));
      each(shapes.pods, (i) => ({ name: 'pod', parent: 0, strength: 13 + i * 5, kick: [6, 3, 0] }));
      each(shapes.carriers, (i) => ({ name: 'wheel', parent: 0, strength: i % 3 === 1 ? 14 : 30, kick: [5, 3, 0] }));
      each(shapes.legs, (i) => ({ name: 'gear', parent: 0, strength: 10 + i * 3, kick: [3, 2, 0] }));
    } else if (kindOf(d) === 'heli') {
      model.bladeTilts.forEach((b, i) => single(b, { name: 'blade', parent: 0, strength: 2 + (i % 3), kick: [9, 5, 0] }));
      single(model.tailBlades, { name: 'tail-rotor', parent: 3, strength: 5, kick: [6, 4, 2] });
    } else {
      single(model.turret, { name: 'turret', parent: 0, strength: 21, kick: [1.5, 10, 1] });
      model.wheels?.forEach((w, i) => single(w.obj, { name: 'wheel', parent: 0, strength: i % 3 === 1 ? 14 : 40, kick: [5, 3, 0] }));
      model.props?.forEach((p) => single(p.blades, { name: 'prop', parent: 0, strength: 8, kick: [3, 6, -4] }));
    }
    const out = specs.map(() => new Builder());
    const reach = Math.max(d.body.length, d.body.width) * 0.5;

    const visit = (o: THREE.Object3D, part: number, force: boolean): void => {
      const mine = own.get(o);
      if (mine !== undefined) {
        part = mine;
        force = true;
      }
      if (o === model.cockpit || o === model.rotorBlur || o === model.tailBlur) return;
      if (!o.visible && !force && o !== model.shell && !model.hideInside?.includes(o) && o !== model.blades && o !== model.tailBlades) return;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) this.cut(mesh, part, plan, out, reach);
      for (const c of o.children) visit(c, part, force && part >= 0);
    };
    visit(model.exterior, -1, false);

    const mat = wreckMaterial();
    const map: number[] = [];
    specs.forEach((s, i) => {
      const b = out[i];
      map[i] = -1;
      if (!b.n) return;
      const geo = new THREE.BufferGeometry(), D = b.data;
      const buf = new THREE.InterleavedBuffer(D.slice(0, b.n), FLOATS);
      for (const [name, size, at] of [['position', 3, 0], ['normal', 3, 3], ['uv', 2, 6], ['color', 3, 8], ['torn', 3, 11]] as const) geo.setAttribute(name, new THREE.InterleavedBufferAttribute(buf, size, at));
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      const box = geo.boundingBox!;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = mesh.receiveShadow = true;
      // The outermost points along a spread of directions: enough to lie on the ground believably.
      const far = PROBES.map(() => -Infinity), idx = PROBES.map(() => 0);
      const count = b.n / FLOATS, stride = Math.max(1, Math.floor(count / 2500));
      for (let k = 0; k < count; k += stride) {
        const x = D[k * FLOATS], y = D[k * FLOATS + 1], z = D[k * FLOATS + 2];
        for (let j = 0; j < PROBES.length; j++) {
          const p = PROBES[j], v = p.x * x + p.y * y + p.z * z;
          if (v > far[j]) {
            far[j] = v;
            idx[j] = k;
          }
        }
      }
      const points: THREE.Vector3[] = [];
      for (const k of new Set(idx)) {
        const v = new THREE.Vector3(D[k * FLOATS], D[k * FLOATS + 1], D[k * FLOATS + 2]);
        if (!points.some((p) => p.distanceTo(v) < 0.3)) points.push(v);
      }
      map[i] = this.parts.length;
      this.parts.push({ ...s, mesh, center: box.getCenter(new THREE.Vector3()), half: box.getSize(new THREE.Vector3()).multiplyScalar(0.5), points, area: Math.max(0.3, b.area), chunk: null });
      this.root.add(mesh);
    });
    // Parents by their place among the parts that exist.
    for (const p of this.parts) p.parent = p.parent < 0 ? -1 : Math.max(0, map[p.parent] ?? 0);
  }

  private cut(mesh: THREE.Mesh, part: number, plan: Plan, out: Builder[], reach: number): void {
    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    // Glass shatters; lights, flames and blur discs are not solid.
    if (!mat.isMeshStandardMaterial || mat.transparent) return;
    const g = mesh.geometry, P = g.getAttribute('position'), N = g.getAttribute('normal'), U = g.getAttribute('uv'), C = mat.vertexColors ? g.getAttribute('color') : null;
    if (!P || !N) return;
    _m.multiplyMatrices(_inv, mesh.matrixWorld);
    _nm.getNormalMatrix(_m);
    const idx = g.index, n = idx ? idx.count : P.count;
    const base = mat.color, now = uGlowTime.value, e = _m.elements, ne = _nm.elements;
    // Every vertex once, in the vehicle's axes, with its burnt colour.
    const V0 = new Float32Array(P.count * FLOATS), where = new Uint8Array(P.count);
    for (let i = 0; i < P.count; i++) {
      const o = i * FLOATS, px = P.getX(i), py = P.getY(i), pz = P.getZ(i), nx = N.getX(i), ny = N.getY(i), nz = N.getZ(i);
      const x = e[0] * px + e[4] * py + e[8] * pz + e[12], y = e[1] * px + e[5] * py + e[9] * pz + e[13], z = e[2] * px + e[6] * py + e[10] * pz + e[14];
      const ax = ne[0] * nx + ne[3] * ny + ne[6] * nz, ay = ne[1] * nx + ne[4] * ny + ne[7] * nz, az = ne[2] * nx + ne[5] * ny + ne[8] * nz, l = 1 / (Math.sqrt(ax * ax + ay * ay + az * az) || 1);
      V0[o] = x; V0[o + 1] = y; V0[o + 2] = z;
      V0[o + 3] = ax * l; V0[o + 4] = ay * l; V0[o + 5] = az * l;
      if (U) {
        V0[o + 6] = U.getX(i);
        V0[o + 7] = U.getY(i);
      }
      V0[o + 8] = base.r * (C ? C.getX(i) : 1);
      V0[o + 9] = base.g * (C ? C.getY(i) : 1);
      V0[o + 10] = base.b * (C ? C.getZ(i) : 1);
      this.burn(V0, o, 0, reach, now);
      where[i] = part >= 0 ? part : plan.at(x, y, z);
    }
    type V = number[];
    const mid = (a: V, b: V): V => a.map((v, k) => (v + b[k]) / 2);
    const emit = (a: V, b: V, c: V, to: number, edge: number): void => {
      const o = out[to], at = o.tri();
      o.data.set(a, at);
      o.data.set(b, at + FLOATS);
      o.data.set(c, at + FLOATS * 2);
      if (edge > 0) for (let k = 0; k < 3; k++) this.char(o.data, at + k * FLOATS, edge);
      o.area += areaOf(o.data, at);
    };
    const split = (a: V, b: V, c: V, depth: number): void => {
      const pa = plan.at(a[0], a[1], a[2]), pb = plan.at(b[0], b[1], b[2]), pc = plan.at(c[0], c[1], c[2]);
      if (pa === pb && pb === pc) return emit(a, b, c, pa, depth > 0 ? Math.max(0, (depth - 1) / 4) : 0);
      const ab = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), bc = Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]), ca = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
      const long = Math.max(ab, bc, ca);
      if (depth >= 5 || long < (depth ? 0.16 : 0.4)) return emit(a, b, c, plan.at((a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3), 1);
      if (long === ab) {
        const m = mid(a, b);
        split(a, m, c, depth + 1);
        split(m, b, c, depth + 1);
      } else if (long === bc) {
        const m = mid(b, c);
        split(a, b, m, depth + 1);
        split(a, m, c, depth + 1);
      } else {
        const m = mid(c, a);
        split(a, b, m, depth + 1);
        split(m, b, c, depth + 1);
      }
    };
    const vert = (i: number): V => Array.from(V0.subarray(i * FLOATS, (i + 1) * FLOATS));
    for (let i = 0; i + 2 < n; i += 3) {
      const a = idx ? idx.getX(i) : i, b = idx ? idx.getX(i + 1) : i + 1, c = idx ? idx.getX(i + 2) : i + 2;
      if (where[a] !== where[b] || where[b] !== where[c]) {
        split(vert(a), vert(b), vert(c), 0);
        continue;
      }
      // Bolt heads and hinge pins: too small to miss, and most of the triangles.
      const A = a * FLOATS, B = b * FLOATS, C3 = c * FLOATS;
      const e1 = Math.abs(V0[B] - V0[A]) + Math.abs(V0[B + 1] - V0[A + 1]) + Math.abs(V0[B + 2] - V0[A + 2]);
      const e2 = Math.abs(V0[C3] - V0[A]) + Math.abs(V0[C3 + 1] - V0[A + 1]) + Math.abs(V0[C3 + 2] - V0[A + 2]);
      if (e1 + e2 < SMALL) continue;
      const o = out[where[a]], at = o.tri(), D = o.data;
      for (let k = 0; k < FLOATS; k++) {
        D[at + k] = V0[a * FLOATS + k];
        D[at + FLOATS + k] = V0[b * FLOATS + k];
        D[at + FLOATS * 2 + k] = V0[c * FLOATS + k];
      }
      o.area += areaOf(D, at);
    }
  }

  /** Scorch one vertex in patches: blackest round the middle, where the fuel and engine are. */
  private burn(D: Float32Array, o: number, edge: number, reach: number, now: number): void {
    const x = D[o], y = D[o + 1], z = D[o + 2];
    const s = 0.5 + 0.28 * Math.sin(x * 1.9 + z * 1.3 + 2) * Math.sin(y * 2.3 - z * 0.9) + 0.22 * Math.sin(z * 3.1 + x * 4.7 + y * 2.2);
    const keep = Math.pow(1 - Math.min(1, 0.5 + 0.5 * s), 1.4) * 0.95 + 0.045;
    D[o + 8] = D[o + 8] * keep + 0.006;
    D[o + 9] = D[o + 9] * keep + 0.005;
    D[o + 10] = D[o + 10] * keep + 0.004;
    D[o + 11] = edge;
    D[o + 12] = 1 - Math.min(1, Math.sqrt(x * x + y * y + z * z) / reach) * 0.6;
    D[o + 13] = now;
  }

  /** Blacken a vertex on a tear, and mark it to glow. */
  private char(D: Float32Array, o: number, edge: number): void {
    const k = 1 - 0.75 * edge;
    D[o + 8] *= k;
    D[o + 9] *= k;
    D[o + 10] *= k;
    D[o + 11] = edge * (0.4 + 0.6 * hash(D[o], D[o + 1], D[o + 2]));
  }

  /** The hull hit something at `speed` m/s, or was blown up: whatever is not strong enough lets go. */
  shatter(speed: number, rotorSpeed = 0): void {
    const loose = this.parts.filter((p, i) => i > 0 && !p.chunk && p.strength * (0.75 + 0.5 * Math.random()) < speed);
    for (const p of loose) if (!p.chunk) this.detach(p, speed, rotorSpeed);
  }

  private detach(part: Part, speed: number, rotorSpeed: number): void {
    // Everything still hanging from it goes along.
    const group = [part];
    for (let k = 0; k < group.length; k++) {
      const me = this.parts.indexOf(group[k]);
      for (const p of this.parts) if (p.parent === me && !p.chunk && !group.includes(p)) group.push(p);
    }
    const c = this.chunk(group);
    this.pose(c);
    const r = _r.copy(c.center).applyQuaternion(this.root.quaternion);
    c.v.copy(this.spin).cross(r).add(this.vel);
    c.w.copy(this.spin);
    const rnd = () => Math.random() - 0.5, power = Math.min(1.5, 0.35 + speed / 22);
    const k = part.kick ?? [2, 2, 0];
    _u.set(Math.sign(c.center.x || rnd()) * k[0], k[1], k[2]).multiplyScalar(power * (0.7 + 0.6 * Math.random())).applyQuaternion(this.root.quaternion);
    c.v.add(_u).add(_u.set(rnd() * 4, Math.random() * 2, rnd() * 4).multiplyScalar(power));
    c.w.add(_u.set(rnd(), rnd(), rnd()).multiplyScalar(9 * power / Math.sqrt(Math.max(1, c.radius))));
    if (part.name === 'blade' && rotorSpeed > 1) {
      // Thrown off the hub along its path, still turning.
      const flat = _u.copy(c.center).setY(0).normalize();
      c.v.add(new THREE.Vector3(flat.z, 0.12, -flat.x).multiplyScalar(rotorSpeed * 0.35).applyQuaternion(this.root.quaternion));
      c.w.add(new THREE.Vector3(rnd() * 3, 6 + 8 * Math.random(), rnd() * 3));
    }
    // The bigger pieces carry burning fuel away with them.
    if (part.area > 5 && this.chunks.filter((q) => q.burn > 0).length < 4) c.burn = 14 + 22 * Math.random();
  }

  private chunk(parts: Part[]): Chunk {
    const center = new THREE.Vector3(), points: THREE.Vector3[] = [], box = new THREE.Box3();
    let area = 0;
    for (const p of parts) {
      center.addScaledVector(p.center, p.area);
      area += p.area;
      box.expandByPoint(_a.copy(p.center).sub(p.half)).expandByPoint(_a.copy(p.center).add(p.half));
    }
    center.divideScalar(area);
    const all = parts.flatMap((p) => p.points).map((v) => v.clone().sub(center));
    all.sort((a, b) => b.lengthSq() - a.lengthSq());
    // Spread out over the shape, outermost first.
    for (const v of all) if (points.length < MAX_POINTS && !points.some((q) => q.distanceTo(v) < Math.max(0.25, all[0].length() * 0.22))) points.push(v);
    const group = new THREE.Group();
    group.position.copy(center);
    this.root.parent?.add(group);
    const c: Chunk = {
      parts, group, center, points, p: { x: 0, y: 0, z: 0 }, v: new THREE.Vector3(), q: new THREE.Quaternion(), w: new THREE.Vector3(),
      im: 1, ii: new THREE.Vector3(), radius: all[0]?.length() ?? 0.5, drag: 0, still: 0, asleep: false, burn: 0, trail: { smoke: 0, fire: 0 }, scrape: 0, touching: false,
    };
    const s = box.getSize(new THREE.Vector3()).max(_a.set(0.15, 0.15, 0.15));
    // Unit mass: inertia of a box this size, a little heavier so thin blades do not spin up wildly.
    c.ii.set(12 / (s.y * s.y + s.z * s.z + 0.1), 12 / (s.x * s.x + s.z * s.z + 0.1), 12 / (s.x * s.x + s.y * s.y + 0.1));
    c.drag = Math.min(0.02, 0.004 * (s.x * s.z + s.x * s.y + s.y * s.z) / Math.max(1, area));
    for (const p of parts) {
      p.chunk = c;
      group.add(p.mesh);
      p.mesh.position.copy(center).negate();
    }
    this.chunks.push(c);
    return c;
  }

  /** Set a new chunk where its parts were on the hull. */
  private pose(c: Chunk): void {
    _r.copy(c.center).applyQuaternion(this.root.quaternion);
    c.p.x = this.at.x + _r.x;
    c.p.y = this.at.y + _r.y;
    c.p.z = this.at.z + _r.z;
    c.q.copy(this.root.quaternion);
  }

  /**
   * One frame: the hull goes where the simulated body is, the loose pieces run their own physics.
   * Velocity and spin are the body's, in world axes.
   */
  update(dt: number, x: number, y: number, z: number, q: THREE.Quaternion, vel: { x: number; y: number; z: number }, spin?: THREE.Vector3): void {
    this.at.x = x;
    this.at.y = y;
    this.at.z = z;
    this.vel.set(vel.x, vel.y, vel.z);
    if (spin) this.spin.copy(spin);
    this.engine.toScene(x, y, z, this.root.position);
    this.root.quaternion.copy(q);
    uGlowTime.value = Math.max(uGlowTime.value, this.engine.timeUniform.value);
    this.acc = Math.min(0.05, this.acc + dt);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      for (const c of this.chunks) if (!c.asleep) this.step(c, STEP);
    }
    for (const c of this.chunks) {
      if (c.burn > 0 && dt > 0) {
        c.burn -= dt;
        // Low flames once it lies still; a trail of fire while it flies.
        if (c.p.y > 0.2) this.fx.trail(c.trail, c.p.x, c.p.y + 0.2, c.p.z, c.v.x, c.v.y, c.v.z, 0.1, false, c.asleep ? dt * 0.5 : dt);
      }
      if (c.asleep && dt > 0) {
        // The ground may have been blown out from under it.
        c.still += dt;
        if (c.still > 1) {
          c.still = 0;
          this.env.surface(c.p.x, c.p.z, c.p.y, this.hit);
          if (this.hit.kind !== SurfaceKind.Water && c.p.y - this.hit.height > c.radius + 0.4) c.asleep = false;
        }
      }
      this.engine.toScene(c.p.x, c.p.y, c.p.z, c.group.position);
      c.group.quaternion.copy(c.q);
    }
  }

  /** A blast nearby throws the loose pieces about. */
  blast(x: number, y: number, z: number, size: number): void {
    const reach = 6 + 7 * size;
    for (const c of this.chunks) {
      const dx = c.p.x - x, dy = c.p.y - y, dz = c.p.z - z, d = Math.hypot(dx, dy, dz);
      if (d > reach) continue;
      const k = ((1 - d / reach) * 14 * Math.min(2, size)) / Math.max(0.5, d);
      c.v.x += dx * k;
      c.v.y += Math.abs(dy) * k + 3 * (1 - d / reach) * size;
      c.v.z += dz * k;
      c.w.x += (Math.random() - 0.5) * 6;
      c.w.z += (Math.random() - 0.5) * 6;
      c.asleep = false;
      c.still = 0;
    }
  }

  private step(c: Chunk, h: number): void {
    const v = c.v, w = c.w;
    v.y -= G * h;
    const sp = v.length();
    const k = Math.exp(-c.drag * sp * h);
    v.multiplyScalar(k);
    c.p.x += v.x * h;
    c.p.y += v.y * h;
    c.p.z += v.z * h;
    const ws = w.length();
    if (ws > 1e-4) {
      if (ws > 22) w.multiplyScalar(22 / ws);
      c.q.premultiply(_q.setFromAxisAngle(_u.copy(w).normalize(), Math.min(ws, 22) * h)).normalize();
    }
    w.multiplyScalar(Math.exp(-0.12 * h));
    if (c.p.y < -8) {
      c.asleep = true;
      return;
    }
    const H = this.hit;
    this.env.surface(c.p.x, c.p.z, c.p.y, H);
    c.touching = false;
    if (H.kind === SurfaceKind.Water) {
      // It splashes, slows and sinks.
      if (c.p.y < 0.3) {
        if (sp > 6 && c.p.y > -0.6) this.splash(c, sp);
        v.multiplyScalar(Math.exp(-3.2 * h));
        v.y += G * 0.8 * h;
        w.multiplyScalar(Math.exp(-2 * h));
        c.burn = 0;
      }
      return;
    }
    if (c.p.y - c.radius < H.height + 1.5) this.ground(c, H);
    // Walls and trunks: treated as a ball half its reach across.
    if (this.env.collide && sp > 1 && this.env.collide(c.p.x, c.p.y, c.p.z, Math.max(0.3, c.radius * 0.45), this.sc)) {
      const s = this.sc, vn = v.x * s.nx + v.y * s.ny + v.z * s.nz;
      c.p.x += s.nx * Math.min(s.depth, 0.3);
      c.p.y += s.ny * Math.min(s.depth, 0.3);
      c.p.z += s.nz * Math.min(s.depth, 0.3);
      if (vn < 0) {
        if (vn < -5) this.knock(c, -vn);
        v.x -= s.nx * vn * 1.25;
        v.y -= s.ny * vn * 1.25;
        v.z -= s.nz * vn * 1.25;
        v.multiplyScalar(0.8);
        w.multiplyScalar(0.7);
      }
    }
    if (c.touching && v.lengthSq() < 0.09 && w.lengthSq() < 0.09) {
      c.still += h;
      if (c.still > 0.5) {
        c.asleep = true;
        c.still = 0;
        v.set(0, 0, 0);
        w.set(0, 0, 0);
      }
    } else c.still = 0;
  }

  /** Contact with the ground plane under the piece: an impulse at each point that is in it. */
  private ground(c: Chunk, H: SurfaceHit): void {
    const v = c.v, w = c.w, n = _n.set(H.nx, H.ny, H.nz);
    _qi.copy(c.q).invert();
    let deepest = 0, hardest = 0;
    for (const pt of c.points) {
      const r = _r.copy(pt).applyQuaternion(c.q);
      const top = H.height - (H.nx * r.x + H.nz * r.z) / H.ny;
      const pen = (top - (c.p.y + r.y)) * H.ny;
      if (pen <= 0) continue;
      c.touching = true;
      if (pen > deepest) deepest = pen;
      const pv = _a.copy(w).cross(r).add(v);
      const vn = pv.dot(n);
      if (vn >= 0) continue;
      if (-vn > hardest) hardest = -vn;
      const e = vn < -3 ? 0.18 : 0;
      const jn = (-(1 + e) * vn) / (c.im + this.turn(c, r, n));
      this.impulse(c, r, n, jn);
      // Friction: it digs in and scrapes to a stop.
      const t = _b.copy(pv).addScaledVector(n, -vn), tl = t.length();
      if (tl > 1e-3) {
        t.divideScalar(-tl);
        const jt = Math.min(0.62 * jn, tl / (c.im + this.turn(c, r, t)));
        this.impulse(c, r, t, jt);
      }
    }
    if (!c.touching) return;
    c.p.x += H.nx * deepest * 0.35;
    c.p.y += H.ny * deepest * 0.35;
    c.p.z += H.nz * deepest * 0.35;
    const sp = v.length();
    w.multiplyScalar(0.985);
    if (sp < 1.2) v.multiplyScalar(0.98);
    if (hardest > 5) this.knock(c, hardest);
    // Sliding: sparks off hard ground, dirt off soft.
    c.scrape -= STEP;
    if (sp > 4 && c.scrape <= 0) {
      c.scrape = 0.03;
      const rnd = Math.random, hard = H.kind !== SurfaceKind.Terrain, y = H.height + 0.1;
      if (hard || rnd() < 0.25) for (let i = 0; i < 3; i++) this.fx.sparks.add(c.p.x + (rnd() - 0.5) * c.radius, y, c.p.z + (rnd() - 0.5) * c.radius, v.x * 0.7 + (rnd() - 0.5) * 5, 1 + 4 * rnd(), v.z * 0.7 + (rnd() - 0.5) * 5, 0.3 + 0.5 * rnd(), 0.025, 0.03, 3, 1.8, 0.7);
      if (!hard) this.fx.smoke(c.p.x, y, c.p.z, v.x * 0.3, 1 + rnd(), v.z * 0.3, 1.2 + rnd(), 0.6, 2 + c.radius, 0.3, 0.25, 0.18, 0.4, 1.4, -0.3);
    }
  }

  /** Resistance of the piece's inertia to an impulse along `d` at `r`. */
  private turn(c: Chunk, r: THREE.Vector3, d: THREE.Vector3): number {
    const t = _c.copy(r).cross(d).applyQuaternion(_qi);
    return t.x * t.x * c.ii.x + t.y * t.y * c.ii.y + t.z * t.z * c.ii.z;
  }

  private impulse(c: Chunk, r: THREE.Vector3, d: THREE.Vector3, j: number): void {
    c.v.addScaledVector(d, j * c.im);
    const t = _c.copy(r).cross(d).multiplyScalar(j).applyQuaternion(_qi);
    t.set(t.x * c.ii.x, t.y * c.ii.y, t.z * c.ii.z).applyQuaternion(c.q);
    c.w.add(t);
  }

  private knock(c: Chunk, speed: number): void {
    const size = Math.min(1, c.radius / 6), rnd = Math.random;
    if (this.hits.length < 8) this.hits.push({ x: c.p.x, y: c.p.y, z: c.p.z, speed, size });
    const n = Math.round(2 + 5 * size + speed * 0.2), y = c.p.y - c.radius * 0.4;
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI * 2, s = (1 + 4 * rnd()) * (0.5 + size);
      this.fx.smoke(c.p.x + Math.cos(a) * c.radius * 0.4, y, c.p.z + Math.sin(a) * c.radius * 0.4, Math.cos(a) * s + c.v.x * 0.2, 1 + 2 * rnd(), Math.sin(a) * s + c.v.z * 0.2, 1.6 + 1.6 * rnd(), 0.8, 2.5 + 4 * size, 0.32, 0.27, 0.2, 0.5, 1.2, -0.2);
    }
    // A hard second landing breaks joined pieces from each other.
    if (c.parts.length > 1 && speed > 11) this.breakUp(c);
  }

  private breakUp(c: Chunk): void {
    const [first, ...rest] = c.parts;
    for (const p of rest) {
      c.group.remove(p.mesh);
      const n = this.chunk([p]);
      const r = _r.copy(n.center).sub(c.center).applyQuaternion(c.q);
      n.p.x = c.p.x + r.x;
      n.p.y = c.p.y + r.y;
      n.p.z = c.p.z + r.z;
      n.q.copy(c.q);
      n.v.copy(c.w).cross(r).add(c.v).multiplyScalar(0.9);
      n.v.y += 1 + 2 * Math.random();
      n.w.copy(c.w).multiplyScalar(0.7);
    }
    c.parts = [first];
  }

  private splash(c: Chunk, speed: number): void {
    const rnd = Math.random;
    for (let i = 0; i < 5; i++) {
      const a = rnd() * Math.PI * 2;
      this.fx.smoke(c.p.x, 0.3, c.p.z, Math.cos(a) * 3, 3 + speed * 0.25 * rnd(), Math.sin(a) * 3, 1 + rnd(), 0.6, 2.5 + c.radius * 0.5, 0.85, 0.9, 0.93, 0.5, 0.8, -4);
    }
  }

  /** Height and spread of the loose pieces, for tests. */
  get loose(): { name: string; x: number; y: number; z: number; asleep: boolean }[] {
    return this.chunks.map((c) => ({ name: c.parts.map((p) => p.name).join('+'), x: c.p.x, y: c.p.y, z: c.p.z, asleep: c.asleep }));
  }

  set visible(v: boolean) {
    this.root.visible = v;
    for (const c of this.chunks) c.group.visible = v;
  }

  dispose(): void {
    for (const c of this.chunks) c.group.removeFromParent();
    this.root.removeFromParent();
    for (const p of this.parts) p.mesh.geometry.dispose();
  }
}
