import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { OSPREY, type OspreyForm } from '../data/osprey';
import type { VehicleSpec } from '../data/vehicles';
import { OspreyJoints } from '../sim/ospreyJoints';
import { restOsprey, type OspreyParts } from './ospreyModel';
import { buildVehicleModel, type VehicleModel } from './vehicleModels';
import { weather, type WeatherKind } from './weathering';

/**
 * Other players' vehicles, made once per type and shared by everyone in that type. The
 * full model takes 10 to 130 ms to build and 40 to 140 draw calls; here its parts are
 * merged wherever nothing between them moves, so a copy costs well under a millisecond
 * and is a dozen or so draws. A much coarser mesh of it stands in at a distance.
 */
export interface FleetModel {
  root: THREE.Group;
  turret?: THREE.Object3D;
  gun?: THREE.Object3D;
  gear?: THREE.Object3D;
  blades?: THREE.Object3D;
  tailBlades?: THREE.Object3D;
  bladeTilts: THREE.Object3D[];
  droop: number;
  rotorBlur?: THREE.MeshBasicMaterial;
  tailBlur?: THREE.MeshBasicMaterial;
  flames: THREE.MeshBasicMaterial[];
  navLights: THREE.MeshBasicMaterial[];
  beacon?: THREE.MeshBasicMaterial;
  /** The Osprey: its moving parts, and what its rotors blur and its jets burn in. */
  osprey?: { parts: OspreyParts; blur: THREE.MeshBasicMaterial; flame: THREE.MeshBasicMaterial };
  /** Painted and metal materials, for the weathering. */
  materials: THREE.MeshStandardMaterial[];
}

export interface FleetType {
  id: string;
  kind: WeatherKind;
  model: FleetModel;
  /** The model as built, never drawn: a vehicle shot down is cut up from it. */
  source: VehicleModel;
  box: THREE.Box3;
  /** The far-off mesh: position, normal and colour, in body axes. */
  far: THREE.BufferGeometry;
  /** The Osprey's other shapes, from far off. */
  farForms?: Partial<Record<OspreyForm, THREE.BufferGeometry>>;
  /** Main rotor hubs and radius, for the far-off discs (radius 0: none). */
  hubs: THREE.Vector3[];
  rotorR: number;
  /** Nav lights (red, green, white) and beacon, in body axes. */
  lamps: THREE.Vector3[];
}

type Holder = { node: THREE.Object3D; inv: THREE.Matrix4; groups: Map<string, { mat: THREE.Material; cast: boolean; receive: boolean; order: number; geos: THREE.BufferGeometry[] }> };

/** A copy of a mesh's geometry moved by `m`, indexed, with its triangles still facing out. */
function moved(g: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  const out = g.clone().applyMatrix4(m);
  out.morphAttributes = {};
  if (!out.index) {
    const n = out.attributes.position.count, idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    out.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  if (m.determinant() < 0) {
    const a = out.index!;
    for (let i = 0; i < a.count; i += 3) {
      const b = a.getX(i + 1);
      a.setX(i + 1, a.getX(i + 2));
      a.setX(i + 2, b);
    }
  }
  return out;
}

const shape = (g: THREE.BufferGeometry) =>
  Object.keys(g.attributes).sort().map((k) => {
    const a = g.attributes[k];
    return `${k}${a.itemSize}${a.normalized}${a.array.constructor.name}`;
  }).join();

/** Build a type: the slow part, once each. */
export function buildFleetType(spec: VehicleSpec): FleetType {
  const src = buildVehicleModel(spec);
  src.landingLight.target?.removeFromParent();
  src.landingLight.removeFromParent();
  src.cockpit.removeFromParent();
  src.root.position.set(0, 0, 0);
  src.root.quaternion.identity();
  src.root.updateMatrixWorld(true);
  const kind = src.kind;
  const heli = kind === 'heli';

  // Everything that is turned or hidden on its own keeps its own group; the rest merges into the nearest one above it.
  const movers = new Map<THREE.Object3D, THREE.Object3D>();
  for (const o of [src.turret, src.gun, src.gear, ...(heli ? [src.blades, src.tailBlades, ...src.bladeTilts] : [])]) if (o) movers.set(o, new THREE.Group());
  const osprey = src.osprey;
  if (osprey) for (const list of Object.values(osprey.parts)) for (const o of list) movers.set(o, new THREE.Group());
  const root = new THREE.Group();
  const holders = new Map<THREE.Object3D, Holder>();
  const fleetRoot: Holder = { node: root, inv: src.root.matrixWorld.clone().invert(), groups: new Map() };
  holders.set(src.root, fleetRoot);
  const box = new THREE.Box3(), painted = new Set<THREE.Material>(src.materials);
  const rel = new THREE.Matrix4();
  const far: { geo: THREE.BufferGeometry; mat: THREE.MeshStandardMaterial }[] = [];

  const visit = (o: THREE.Object3D, at: Holder) => {
    const twin = movers.get(o);
    if (!twin && !o.visible) return;
    let h = at;
    if (twin) {
      const mount = new THREE.Group();
      rel.multiplyMatrices(at.inv, o.parent!.matrixWorld).decompose(mount.position, mount.quaternion, mount.scale);
      twin.position.copy(o.position);
      twin.rotation.copy(o.rotation);
      twin.scale.copy(o.scale);
      mount.add(twin);
      at.node.add(mount);
      h = { node: twin, inv: o.matrixWorld.clone().invert(), groups: new Map() };
      holders.set(o, h);
    }
    const m = o as THREE.Mesh;
    if (m.isMesh && !Array.isArray(m.material)) {
      const geo = moved(m.geometry, rel.multiplyMatrices(h.inv, m.matrixWorld));
      const mat = m.material as THREE.MeshStandardMaterial;
      const key = `${mat.uuid}|${m.castShadow}|${m.receiveShadow}|${m.renderOrder}|${shape(geo)}`;
      let g = h.groups.get(key);
      if (!g) h.groups.set(key, (g = { mat, cast: m.castShadow, receive: m.receiveShadow, order: m.renderOrder, geos: [] }));
      g.geos.push(geo);
      const body = moved(m.geometry, m.matrixWorld);
      body.computeBoundingBox();
      if (painted.has(mat)) box.union(body.boundingBox!);
      const spinning = heli && within(o, src.rotor, src.tailRotor, ...(osprey?.parts.rotors ?? []));
      const legs = kind === 'jet' && !!src.gear && within(o, src.gear);
      if (mat.isMeshStandardMaterial && !(mat.transparent && mat.opacity < 0.5) && !spinning && !legs) far.push({ geo: body, mat });
    }
    for (const c of o.children) visit(c, h);
  };
  visit(src.root, fleetRoot);
  for (const h of holders.values()) {
    for (const g of h.groups.values()) {
      const mesh = new THREE.Mesh(g.geos.length > 1 ? mergeGeometries(g.geos, false)! : g.geos[0], g.mat);
      mesh.castShadow = g.cast;
      mesh.receiveShadow = g.receive;
      mesh.renderOrder = g.order;
      h.node.add(mesh);
    }
  }

  const cell = Math.max(0.09, spec.body.length / 75);
  // Its other shapes from far off: the model posed in each, its rotors folded away or still.
  let farForms: FleetType['farForms'];
  if (osprey) {
    farForms = {};
    const joints = new OspreyJoints();
    for (const form of ['jet', 'ground'] as const) {
      restOsprey(osprey.parts, joints, form);
      src.root.updateMatrixWorld(true);
      const bits: typeof far = [];
      src.root.traverseVisible((o) => {
        const m = o as THREE.Mesh, mat = m.material as THREE.MeshStandardMaterial;
        if (m.isMesh && mat.isMeshStandardMaterial && !(mat.transparent && mat.opacity < 0.5)) bits.push({ geo: moved(m.geometry, m.matrixWorld), mat });
      });
      farForms[form] = coarse(bits, cell, form);
    }
    restOsprey(osprey.parts, joints, 'heli');
    src.root.updateMatrixWorld(true);
  }

  const to = (o: THREE.Object3D | undefined) => (o ? movers.get(o) : undefined);
  const basic = (m: THREE.Mesh | undefined) => (m?.material as THREE.MeshBasicMaterial | undefined);
  const lampAt = (mat: THREE.Material) => {
    const v = new THREE.Vector3();
    src.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && (o as THREE.Mesh).material === mat) o.getWorldPosition(v);
    });
    return v;
  };
  return {
    id: spec.id, kind: kind as WeatherKind, box, source: src,
    model: {
      root, turret: to(src.turret), gun: to(src.gun), gear: to(src.gear), blades: heli ? to(src.blades) : undefined, tailBlades: heli ? to(src.tailBlades) : undefined,
      bladeTilts: heli ? src.bladeTilts.map((t) => movers.get(t)!) : [], droop: src.droop,
      rotorBlur: heli ? basic(src.rotorBlur) : undefined, tailBlur: heli ? basic(src.tailBlur) : undefined,
      flames: (src.flames ?? []).map((f) => f.material as THREE.MeshBasicMaterial), navLights: src.navLights, beacon: src.beacon, materials: src.materials,
      osprey: osprey && { parts: partsOf(osprey.parts, (o) => movers.get(o)!), blur: osprey.blur, flame: osprey.flame },
    },
    far: coarse(far, cell, kind as WeatherKind), farForms,
    hubs: osprey ? [-1, 1].map((e) => new THREE.Vector3(e * (OSPREY.hinge.x + OSPREY.wing), OSPREY.hinge.y + OSPREY.hub, OSPREY.hinge.z)) : heli ? [src.rotor.getWorldPosition(new THREE.Vector3())] : [],
    rotorR: osprey ? OSPREY.rotor : heli && 'rotor' in spec ? spec.rotor.diameter / 2 : 0,
    lamps: [...src.navLights, src.beacon].map(lampAt),
  };
}

/** The same lists with each part swapped for its counterpart. */
function partsOf(p: OspreyParts, twin: (o: THREE.Object3D) => THREE.Object3D): OspreyParts {
  return Object.fromEntries(Object.entries(p).map(([k, list]) => [k, (list as THREE.Object3D[]).map(twin)])) as unknown as OspreyParts;
}

function within(o: THREE.Object3D, ...of: (THREE.Object3D | undefined)[]): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (of.includes(p)) return true;
  return false;
}

/** Paint as it looks from far off, with the skin's grime and the weathering averaged in. */
const FAR_TINT: Record<WeatherKind, { shade: number; dust: number }> = { heli: { shade: 0.92, dust: 0.05 }, jet: { shade: 0.96, dust: 0.03 }, ground: { shade: 0.86, dust: 0.16 } };
const DUST = new THREE.Color().setRGB(0.52, 0.45, 0.35, THREE.SRGBColorSpace);

/** A texture shrunk to SWATCH² linear colours, to read paint from at a point (camouflage lives in one). */
const SWATCH = 48;
const swatches = new WeakMap<THREE.Texture, Float32Array | null>();
function swatch(t: THREE.Texture): Float32Array | null {
  const cached = swatches.get(t);
  if (cached !== undefined) return cached;
  let px: ArrayLike<number> | null = null;
  let width = SWATCH, height = SWATCH;
  if (t instanceof THREE.DataTexture) {
    // The exhaust trim atlas stores RGBA bytes, so it can be read without a canvas.
    if (t.format === THREE.RGBAFormat && t.type === THREE.UnsignedByteType) {
      ({ data: px, width, height } = t.image);
    }
  } else if (t.image) {
    const c = document.createElement('canvas');
    c.width = c.height = SWATCH;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (g) {
      g.drawImage(t.image as CanvasImageSource, 0, 0, SWATCH, SWATCH);
      px = g.getImageData(0, 0, SWATCH, SWATCH).data;
    }
  }
  if (!px) {
    swatches.set(t, null);
    return null;
  }
  const s = new Float32Array(SWATCH * SWATCH * 3), col = new THREE.Color();
  const colorSpace = t.colorSpace === THREE.SRGBColorSpace ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
  for (let y = 0; y < SWATCH; y++) {
    const row = Math.floor((y + 0.5) * height / SWATCH) * width;
    for (let x = 0; x < SWATCH; x++) {
      const i = (row + Math.floor((x + 0.5) * width / SWATCH)) * 4;
      col.setRGB(px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, colorSpace).toArray(s, (y * SWATCH + x) * 3);
    }
  }
  swatches.set(t, s);
  return s;
}

/** Fewer triangles: every point in the same `cell` becomes one, and what collapses is dropped. */
function coarse(parts: { geo: THREE.BufferGeometry; mat: THREE.MeshStandardMaterial }[], cell: number, kind: WeatherKind): THREE.BufferGeometry {
  const ids = new Map<number, number>(), sum: number[] = [], index: number[] = [], seen = new Set<string>();
  const c = new THREE.Color(), tint = FAR_TINT[kind];
  for (const { geo, mat } of parts) {
    const p = geo.attributes.position, col = mat.vertexColors ? geo.attributes.color : undefined, idx = geo.index!;
    const map = new Int32Array(p.count);
    const uv = geo.attributes.uv, paint = mat.map && uv ? swatch(mat.map) : null, rep = mat.map?.repeat;
    // Glass reads dark from far off.
    const shade = tint.shade * (mat.transparent ? 0.3 : 1);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const key = ((Math.round(x / cell) + 512) * 1024 + Math.round(y / cell) + 512) * 1024 + Math.round(z / cell) + 512;
      let k = ids.get(key);
      if (k === undefined) {
        ids.set(key, (k = sum.length / 7));
        sum.push(0, 0, 0, 0, 0, 0, 0);
      }
      map[i] = k;
      c.copy(mat.color);
      if (col) c.setRGB(c.r * col.getX(i), c.g * col.getY(i), c.b * col.getZ(i));
      if (paint) {
        const u = uv.getX(i) * rep!.x, v = uv.getY(i) * rep!.y;
        const row = v - Math.floor(v);
        const imageV = mat.map!.flipY ? 1 - row : row;
        const t = (Math.floor(imageV * (SWATCH - 0.001)) * SWATCH + Math.floor((u - Math.floor(u)) * (SWATCH - 0.001))) * 3;
        c.setRGB(c.r * paint[t], c.g * paint[t + 1], c.b * paint[t + 2]);
      }
      c.multiplyScalar(shade).lerp(DUST, tint.dust);
      const o = k * 7;
      sum[o] += x; sum[o + 1] += y; sum[o + 2] += z;
      sum[o + 3] += c.r; sum[o + 4] += c.g; sum[o + 5] += c.b;
      sum[o + 6]++;
    }
    for (let i = 0; i < idx.count; i += 3) {
      const a = map[idx.getX(i)], b = map[idx.getX(i + 1)], d = map[idx.getX(i + 2)];
      if (a === b || b === d || a === d) continue;
      const key = [a, b, d].sort((u, v) => u - v).join();
      if (seen.has(key)) continue;
      seen.add(key);
      index.push(a, b, d);
    }
  }
  // Only the points still used.
  const at = new Map<number, number>(), pos: number[] = [], color: number[] = [];
  for (let i = 0; i < index.length; i++) {
    let k = at.get(index[i]);
    if (k === undefined) {
      at.set(index[i], (k = pos.length / 3));
      const o = index[i] * 7, n = sum[o + 6];
      pos.push(sum[o] / n, sum[o + 1] / n, sum[o + 2] / n);
      color.push(sum[o + 3] / n, sum[o + 4] / n, sum[o + 5] / n);
    }
    index[i] = k;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** Another of a type: shares its geometry, with its own copies of the materials that change. */
export function copyFleetModel(t: FleetType): FleetModel {
  const src = t.model;
  const own = new Map<THREE.Material, THREE.Material>();
  for (const m of [...src.materials, ...src.navLights, ...src.flames, src.beacon, src.rotorBlur, src.tailBlur, src.osprey?.blur, src.osprey?.flame]) if (m && !own.has(m)) own.set(m, m.clone());
  const twins = new Map<THREE.Object3D, THREE.Object3D>();
  const copy = (o: THREE.Object3D): THREE.Object3D => {
    const m = o as THREE.Mesh;
    const c = m.isMesh ? new THREE.Mesh(m.geometry, own.get(m.material as THREE.Material) ?? m.material) : new THREE.Group();
    c.position.copy(o.position);
    c.rotation.copy(o.rotation);
    c.scale.copy(o.scale);
    c.castShadow = o.castShadow;
    c.receiveShadow = o.receiveShadow;
    c.renderOrder = o.renderOrder;
    twins.set(o, c);
    for (const k of o.children) c.add(copy(k));
    return c;
  };
  const root = copy(src.root) as THREE.Group;
  const obj = <T extends THREE.Object3D | undefined>(o: T) => (o ? twins.get(o) : undefined);
  const mat = <T extends THREE.Material | undefined>(m: T) => (m ? (own.get(m) as T) : m);
  const materials = src.materials.map((m) => mat(m));
  weather(root, materials, t.kind, t.box);
  return {
    root, turret: obj(src.turret), gun: obj(src.gun), gear: obj(src.gear), blades: obj(src.blades), tailBlades: obj(src.tailBlades), bladeTilts: src.bladeTilts.map((b) => twins.get(b)!),
    droop: src.droop, rotorBlur: mat(src.rotorBlur), tailBlur: mat(src.tailBlur), flames: src.flames.map((m) => mat(m)), navLights: src.navLights.map((m) => mat(m)), beacon: mat(src.beacon), materials,
    osprey: src.osprey && { parts: partsOf(src.osprey.parts, (o) => twins.get(o)!), blur: mat(src.osprey.blur), flame: mat(src.osprey.flame) },
  };
}

/** Let go of a copy (the geometry stays with the type). */
export function disposeFleetCopy(m: FleetModel): void {
  for (const x of [...m.materials, ...m.navLights, ...m.flames, m.beacon, m.rotorBlur, m.tailBlur, m.osprey?.blur, m.osprey?.flame]) x?.dispose();
}
