import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { Station } from '../data/aircraftVisual';

/** Metres of airframe one tile of the skin texture covers. */
export const SKIN_TILE = 4;

interface SkinMaps {
  map: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
}
let skinCache: SkinMaps | null = null;

/**
 * The airframe's skin, shared by every aircraft: panel seams, rivet rows,
 * access hatches with fasteners, and grime that collects along the seams.
 * Three textures from one layout: colour, tangent-space normals,
 * and packed roughness (G) / metalness (B). Tiles every
 * SKIN_TILE metres, built once.
 */
export function skinTextures(): SkinMaps {
  if (skinCache) return skinCache;
  const S = 1024, px = S / SKIN_TILE;
  let seed = 0x2f6a91;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const mk = (fill: string) => {
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d')!;
    g.fillStyle = fill;
    g.fillRect(0, 0, S, S);
    return { c, g };
  };
  const col = mk('rgb(236,236,234)');
  const bump = mk('rgb(128,128,128)');
  const rough = mk('rgb(205,205,205)');

  // Weathering: soft blotches, drawn wrapped so the tile repeats without a seam.
  for (let i = 0; i < 1600; i++) {
    const x = rnd() * S, y = rnd() * S, r = 8 + rnd() * rnd() * 90;
    const dark = rnd() < 0.8;
    const a = 0.015 + rnd() * 0.045;
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
      if (x + ox + r < 0 || x + ox - r > S || y + oy + r < 0 || y + oy - r > S) continue;
      for (const [g, rgb] of [[col.g, dark ? '40,36,30' : '255,255,255'], [rough.g, dark ? '255,255,255' : '0,0,0']] as const) {
        const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        gr.addColorStop(0, `rgba(${rgb},${a})`);
        gr.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = gr;
        g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }

  const seam = (x0: number, y0: number, x1: number, y1: number, rivets: boolean) => {
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
      const a = [x0 + ox, y0 + oy], b = [x1 + ox, y1 + oy];
      if (Math.max(a[0], b[0]) < -4 || Math.min(a[0], b[0]) > S + 4 || Math.max(a[1], b[1]) < -4 || Math.min(a[1], b[1]) > S + 4) continue;
      // Grime gathers in the seam.
      col.g.strokeStyle = 'rgba(30,28,24,0.10)';
      col.g.lineWidth = 7;
      col.g.beginPath(); col.g.moveTo(a[0], a[1]); col.g.lineTo(b[0], b[1]); col.g.stroke();
      col.g.strokeStyle = 'rgba(20,20,18,0.42)';
      col.g.lineWidth = 1.6;
      col.g.beginPath(); col.g.moveTo(a[0], a[1]); col.g.lineTo(b[0], b[1]); col.g.stroke();
      bump.g.strokeStyle = 'rgb(40,40,40)';
      bump.g.lineWidth = 2.4;
      bump.g.beginPath(); bump.g.moveTo(a[0], a[1]); bump.g.lineTo(b[0], b[1]); bump.g.stroke();
      rough.g.strokeStyle = 'rgb(255,255,255)';
      rough.g.lineWidth = 3;
      rough.g.beginPath(); rough.g.moveTo(a[0], a[1]); rough.g.lineTo(b[0], b[1]); rough.g.stroke();
      if (!rivets) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
      const step = 0.028 * px;
      for (let s = step / 2; s < len; s += step) {
        for (const side of [-1, 1]) {
          const x = a[0] + ((b[0] - a[0]) * s) / len + nx * side * 5;
          const y = a[1] + ((b[1] - a[1]) * s) / len + ny * side * 5;
          col.g.fillStyle = 'rgba(25,25,22,0.22)';
          col.g.beginPath(); col.g.arc(x, y, 1.1, 0, Math.PI * 2); col.g.fill();
          bump.g.fillStyle = 'rgb(205,205,205)';
          bump.g.beginPath(); bump.g.arc(x, y, 1.5, 0, Math.PI * 2); bump.g.fill();
        }
      }
    }
  };

  // Panels: rows of staggered skins, like the frames and stringers underneath.
  let y = 0;
  while (y < S - 1) {
    const h = Math.min(S - y, (0.5 + rnd() * 0.45) * px);
    const yEnd = S - y - h < 0.3 * px ? S : y + h;
    seam(0, y, S, y, true);
    let x = rnd() * px;
    while (x < S + 1) {
      seam(x, y, x, yEnd, rnd() < 0.7);
      x += (0.55 + rnd() * 0.8) * px;
    }
    y = yEnd;
  }
  // Access hatches and inspection plates, with a screw at each corner.
  for (let i = 0; i < 9; i++) {
    const w = (0.14 + rnd() * 0.32) * px, h = (0.1 + rnd() * 0.26) * px;
    const x = rnd() * (S - w), yy = rnd() * (S - h);
    seam(x, yy, x + w, yy, false); seam(x + w, yy, x + w, yy + h, false);
    seam(x + w, yy + h, x, yy + h, false); seam(x, yy + h, x, yy, false);
    for (const [cx, cy] of [[x + 6, yy + 6], [x + w - 6, yy + 6], [x + 6, yy + h - 6], [x + w - 6, yy + h - 6]]) {
      col.g.fillStyle = 'rgba(25,25,22,0.4)';
      col.g.beginPath(); col.g.arc(cx, cy, 1.8, 0, Math.PI * 2); col.g.fill();
      bump.g.fillStyle = 'rgb(70,70,70)';
      bump.g.beginPath(); bump.g.arc(cx, cy, 2, 0, Math.PI * 2); bump.g.fill();
    }
  }

  const tex = (c: HTMLCanvasElement, srgb: boolean) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  // Bake once. Central differences wrap at the tile boundary. Canvas rows run
  // down, so reverse the rows for the GPU and take the opposite Y derivative.
  const heights = bump.g.getImageData(0, 0, S, S).data;
  const finish = rough.g.getImageData(0, 0, S, S);
  const normals = new Uint8ClampedArray(S * S * 4);
  const at = (x: number, y: number) => heights[4 * ((y & (S - 1)) * S + (x & (S - 1)))];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = 4 * (y * S + x), j = 4 * ((S - 1 - y) * S + x);
    const head = heights[i] > 153, groove = heights[i] < 100;
    const grain = rnd() - 0.5;
    const nx = (at(x - 1, y) - at(x + 1, y)) * 0.005 + grain * 0.035;
    const ny = (at(x, y + 1) - at(x, y - 1)) * 0.005 + (rnd() - 0.5) * 0.035;
    const nz = 127 / Math.sqrt(1 + nx * nx + ny * ny);
    normals[j] = 128 + nx * nz;
    normals[j + 1] = 128 + ny * nz;
    normals[j + 2] = 128 + nz;
    normals[j + 3] = 255;
    // Exposed fasteners catch light, recessed grime scatters it.
    finish.data[i + 1] = head ? 119 : groove ? 255 : finish.data[i + 1] + grain * 22;
    finish.data[i + 2] = head ? 255 : groove ? 32 : 168 + grain * 28;
  }
  rough.g.putImageData(finish, 0, 0);
  const normalMap = new THREE.DataTexture(new Uint8Array(normals.buffer), S, S);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.generateMipmaps = true;
  normalMap.anisotropy = 4;
  normalMap.needsUpdate = true;
  const packed = tex(rough.c, false);
  skinCache = { map: tex(col.c, true), normalMap, roughnessMap: packed, metalnessMap: packed };
  return skinCache;
}

/**
 * Box-projected UVs in metres / SKIN_TILE, from each vertex's position and
 * normal, so panel lines are the same size on every part however it was built.
 */
export function boxUV(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const p = geo.attributes.position, n = geo.attributes.normal;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    let u: number, v: number;
    if (ax >= ay && ax >= az) { u = p.getZ(i); v = p.getY(i); }
    else if (ay >= az) { u = p.getX(i); v = p.getZ(i); }
    else { u = p.getX(i); v = p.getY(i); }
    uv[i * 2] = u / SKIN_TILE;
    uv[i * 2 + 1] = v / SKIN_TILE;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/**
 * A box with its edges rounded off, as pressed and cast parts are, so they catch a
 * highlight along each edge instead of meeting in a knife-sharp crease. Thin parts
 * (trim, wires, rails) stay plain boxes.
 */
export function bevelBox(w: number, h: number, d: number): THREE.BufferGeometry {
  const t = Math.min(w, h, d);
  if (t < 0.05) return new THREE.BoxGeometry(w, h, d);
  return new RoundedBoxGeometry(w, h, d, 2, Math.min(t * 0.14, 0.045));
}

/**
 * Collects small static parts and merges them into one mesh per material and
 * parent, so a model with a few hundred details still costs a handful of draws.
 */
export class PartBatch {
  private groups = new Map<string, { mat: THREE.Material; parent: THREE.Object3D; geos: THREE.BufferGeometry[] }>();
  private ids = new WeakMap<object, number>();
  private next = 0;

  private id(o: object): number {
    let v = this.ids.get(o);
    if (v === undefined) {
      v = this.next++;
      this.ids.set(o, v);
    }
    return v;
  }

  /** Add `geo` (consumed), placed by position, rotation and scale, under `parent`. */
  add(geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, pos?: THREE.Vector3Like, rot?: THREE.Euler, scale?: THREE.Vector3Like): void {
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(pos?.x ?? 0, pos?.y ?? 0, pos?.z ?? 0),
      new THREE.Quaternion().setFromEuler(rot ?? new THREE.Euler()),
      new THREE.Vector3(scale?.x ?? 1, scale?.y ?? 1, scale?.z ?? 1),
    );
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    g.applyMatrix4(m);
    const trim = g.getAttribute('trimUV');
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    if (trim) g.setAttribute('uv', trim);
    else g = boxUV(g);
    const key = `${this.id(mat)}:${this.id(parent)}`;
    let entry = this.groups.get(key);
    if (!entry) {
      entry = { mat, parent, geos: [] };
      this.groups.set(key, entry);
    }
    entry.geos.push(g);
  }

  /** Merge everything added and attach the meshes. Returns the merged geometries (for disposal). */
  flush(): THREE.BufferGeometry[] {
    const out: THREE.BufferGeometry[] = [];
    for (const { mat, parent, geos } of this.groups.values()) {
      if (!geos.length) continue;
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      out.push(merged);
    }
    this.groups.clear();
    return out;
  }
}

/** The fuselage cross-section at z, interpolated between stations. */
export function stationAt(stations: Station[], z: number): { w: number; h: number; y: number; p: number } {
  if (z <= stations[0][0]) {
    const s = stations[0];
    return { w: s[1], h: s[2], y: s[3], p: s[4] };
  }
  for (let i = 0; i < stations.length - 1; i++) {
    const a = stations[i], b = stations[i + 1];
    if (z <= b[0]) {
      const t = (z - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return { w: a[1] + (b[1] - a[1]) * t, h: a[2] + (b[2] - a[2]) * t, y: a[3] + (b[3] - a[3]) * t, p: a[4] + (b[4] - a[4]) * t };
    }
  }
  const s = stations[stations.length - 1];
  return { w: s[1], h: s[2], y: s[3], p: s[4] };
}

/** Half-width of the fuselage skin at (z, y): where a part on the side should sit. */
export function hullSide(stations: Station[], z: number, y: number): number {
  const s = stationAt(stations, z);
  const dy = Math.min(1, Math.abs((y - s.y) / s.h));
  return s.w * Math.pow(Math.max(0, 1 - Math.pow(dy, s.p)), 1 / s.p);
}

/**
 * A rotor blade: a symmetric aerofoil section, swept and tapered at the tip,
 * from `root` to `tip` along −Z. Vertex-coloured with warning stripes at the tip.
 */
export function bladeGeometry(chord: number, root: number, tip: number, base: THREE.Color, stripe: THREE.Color): THREE.BufferGeometry {
  const t = 0.11;
  // NACA-00xx half thickness at fraction x of the chord.
  const half = (x: number) => 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
  const N = 10;
  const shape = new THREE.Shape();
  const pts: [number, number][] = [];
  for (let i = 0; i <= N; i++) {
    const x = 1 - i / N;
    pts.push([x, half(x)]);
  }
  for (let i = 1; i < N; i++) {
    const x = i / N;
    pts.push([x, -half(x)]);
  }
  pts.forEach(([x, yy], i) => {
    const px = (x - 0.3) * chord, py = yy * chord;
    if (i === 0) shape.moveTo(px, py);
    else shape.lineTo(px, py);
  });
  const len = tip - root;
  const geo = new THREE.ExtrudeGeometry(shape, { depth: len, bevelEnabled: false, steps: 24 });
  // Extruded along +Z from 0: put the tip at −tip, then taper and sweep the last 8 %.
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i);
    const along = 1 - z / len; // 0 root … 1 tip
    let x = p.getX(i), yy = p.getY(i);
    if (along > 0.92) {
      const k = (along - 0.92) / 0.08;
      x = x * (1 - 0.45 * k) + chord * 0.25 * k;
      yy *= 1 - 0.5 * k;
    }
    // A little nose-down twist toward the tip.
    const tw = -0.08 * along;
    // A shift, not a mirror, so the faces keep their winding: z = 0 is the tip at −tip.
    p.setXYZ(i, x * Math.cos(tw) - yy * Math.sin(tw), x * Math.sin(tw) + yy * Math.cos(tw), z - tip);
  }
  geo.computeVertexNormals();
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  geo.dispose();
  const pos = g.attributes.position;
  const c = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const r = -pos.getZ(i);
    const fromTip = tip - r;
    const band = (fromTip > 0.02 && fromTip < 0.3) || (fromTip > 0.48 && fromTip < 0.6);
    const col = band ? stripe : base;
    c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}

/** Rounded leading edge and thin trailing edge. The centre section keeps its
 * full chord, the outer sections taper and sweep back. Local span runs along X. */
export function tailSurface(span: number, chord: number, thickness: number, sweep: number, fin = false): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.5, 0);
  shape.bezierCurveTo(-0.5, 0.68, -0.2, 0.68, 0.5, 0.04);
  shape.lineTo(0.5, -0.04);
  shape.bezierCurveTo(-0.2, -0.68, -0.5, -0.68, -0.5, 0);
  const g = new THREE.ExtrudeGeometry(shape, { depth: 1, steps: fin ? 1 : 2, curveSegments: 7, bevelEnabled: false });
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const along = p.getZ(i), t = fin ? along : Math.abs(2 * along - 1);
    const scale = 1 - (fin ? 0.26 : 0.22) * t;
    p.setXYZ(i, p.getX(i) * chord * scale + t * sweep, p.getY(i) * thickness * scale, (along - 0.5) * span);
  }
  g.rotateY(-Math.PI / 2);
  if (fin) g.rotateZ(-Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

/** Curved, round-cornered pane or gasket fitted to the actual station profile.
 * The second ring keeps the middle of a wide window clear of the cabin wall. */
export function cabinPane(stations: Station[], side: number, z: number, y: number, width: number, height: number, lift: number): THREE.BufferGeometry {
  const positions: number[] = [], index: number[] = [];
  const add = (u: number, v: number) => {
    const py = y + v * height * 0.5, pz = z + u * width * 0.5;
    positions.push(side * (hullSide(stations, pz, py) + lift), py, pz);
  };
  add(0, 0);
  const segments = 24;
  const curve = (x: number) => Math.sign(x) * Math.pow(Math.abs(x), 0.36);
  for (const r of [0.55, 1]) for (let i = 0; i < segments; i++) {
    const angle = i * Math.PI * 2 / segments;
    add(r * curve(Math.cos(angle)), r * curve(Math.sin(angle)));
  }
  for (let i = 0; i < segments; i++) {
    const a = i + 1, b = (i + 1) % segments + 1;
    const c = a + segments, d = b + segments;
    index.push(0, b, a, a, b, c, c, b, d);
  }
  if (side < 0) index.reverse();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}
