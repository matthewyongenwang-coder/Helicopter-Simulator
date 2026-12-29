import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Paint a whole geometry one vertex colour (sRGB values). */
function tint(geo: THREE.BufferGeometry, r: number, g: number, b: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const c = new Float32Array(n * 3);
  const col = new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
  for (let i = 0; i < n; i++) {
    c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  for (const p of flat) p.deleteAttribute('uv');
  const out = mergeGeometries(flat, false)!;
  for (const p of parts) p.dispose();
  return out;
}

/** Unit box sitting on y = 0: buildings scale it by (width, height, depth). */
export function boxGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
}

/** Unit box centred on the origin, for slabs and piers. */
export function slabGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(1, 1, 1);
}

/**
 * A house: unit walls (y 0–1) with a gable roof above. The `part` attribute is 0
 * on walls and 1 on the roof so the shader can colour them separately.
 */
export function houseGeometry(): THREE.BufferGeometry {
  const roof = 0.62; // roof height as a fraction of wall height
  const e = 0.56; // eave overhang half-width
  const P: number[] = [], N: number[] = [], part: number[] = [];
  const tri = (a: number[], b: number[], c: number[], p: number) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    for (const v of [a, b, c]) {
      P.push(v[0], v[1], v[2]);
      N.push(nx / l, ny / l, nz / l);
      part.push(p);
    }
  };
  const quad = (a: number[], b: number[], c: number[], d: number[], p: number) => {
    tri(a, b, c, p);
    tri(a, c, d, p);
  };
  const x = 0.5, z = 0.5;
  // Walls.
  quad([-x, 0, z], [x, 0, z], [x, 1, z], [-x, 1, z], 0);
  quad([x, 0, -z], [-x, 0, -z], [-x, 1, -z], [x, 1, -z], 0);
  quad([x, 0, z], [x, 0, -z], [x, 1, -z], [x, 1, z], 0);
  quad([-x, 0, -z], [-x, 0, z], [-x, 1, z], [-x, 1, -z], 0);
  // Gable ends (ridge runs along x).
  tri([x, 1, z], [x, 1, -z], [x, 1 + roof, 0], 0);
  tri([-x, 1, -z], [-x, 1, z], [-x, 1 + roof, 0], 0);
  // Roof slopes with a small overhang.
  quad([-e, 0.94, e + 0.04], [e, 0.94, e + 0.04], [e, 1 + roof, 0], [-e, 1 + roof, 0], 1);
  quad([e, 0.94, -e - 0.04], [-e, 0.94, -e - 0.04], [-e, 1 + roof, 0], [e, 1 + roof, 0], 1);
  // Fascias beneath both eaves and along the rakes of the gables.
  const edge = e + 0.04, ridge = 1 + roof;
  for (const d of [-1, 1]) {
    quad([-d * e, 0.899, d * edge], [d * e, 0.899, d * edge], [d * e, 0.94, d * edge], [-d * e, 0.94, d * edge], 2);
    for (const side of [-1, 1]) {
      const a = [d * e, 0.94, side * edge], b = [d * e, ridge, 0];
      const lo = (v: number[]) => [v[0], v[1] - 0.041, v[2]];
      if (side * d > 0) quad(lo(a), lo(b), b, a, 2);
      else quad(lo(b), lo(a), a, b, 2);
    }
  }
  // A narrow brick flue within the existing roof height. A separate part lets
  // each instance put it on either end or omit it without another draw.
  const flue = new THREE.BoxGeometry(0.065, 0.43, 0.074).translate(0.29, 1.40, 0.21);
  const vertex = (i: number) => new THREE.Vector3().fromBufferAttribute(flue.attributes.position, flue.index!.getX(i)).toArray();
  for (let i = 0; i < flue.index!.count; i += 3) tri(vertex(i), vertex(i + 1), vertex(i + 2), 3);
  flue.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  geo.setAttribute('part', new THREE.Float32BufferAttribute(part, 1));
  return geo;
}

/** Mark a part as foliage (1) or wood (0), for the tree shader's leaves, wind and glow. */
function leafy(geo: THREE.BufferGeometry, leaf: number): THREE.BufferGeometry {
  geo.setAttribute('leaf', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count).fill(leaf), 1));
  return geo;
}

/** A small smooth noise on directions, so crowns are lumpy rather than round. */
function lump(x: number, y: number, z: number, seed: number): number {
  return (
    Math.sin(x * 3.1 + seed) * Math.sin(y * 2.7 + seed * 1.7) * Math.sin(z * 3.3 - seed) * 0.6 +
    Math.sin(x * 6.3 - y * 5.1 + seed * 2.3) * Math.sin(z * 5.7 + seed) * 0.4
  );
}

/**
 * A clump of foliage: an icosphere pushed in and out by noise so its outline is
 * ragged, shaded soft (normals mostly radial, a little of each facet) and darker
 * underneath and inside, where the leaves are in their own shade.
 */
function crown(detail: number, rx: number, ry: number, rz: number, x: number, y: number, z: number, rgb: [number, number, number], seed: number, rough = 0.22): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    const k = 1 + rough * lump(v.x, v.y, v.z, seed);
    pos.setXYZ(i, v.x * k, v.y * k, v.z * k);
  }
  g.computeVertexNormals();
  const nor = g.attributes.normal;
  const n = new THREE.Vector3();
  const col = new Float32Array(pos.count * 3);
  const base = new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nor, i);
    const radial = v.clone().normalize();
    n.multiplyScalar(0.35).addScaledVector(radial, 0.65).normalize();
    nor.setXYZ(i, n.x, n.y, n.z);
    // Self-shade: dark under the crown, bright on its sunny upper skin.
    const ao = 0.5 + 0.5 * THREE.MathUtils.smoothstep(radial.y, -0.85, 0.75);
    const tip = 0.92 + 0.16 * Math.max(0, lump(radial.x * 2, radial.y * 2, radial.z * 2, seed + 3));
    col[i * 3] = base.r * ao * tip;
    col[i * 3 + 1] = base.g * ao * tip;
    col[i * 3 + 2] = base.b * ao * tip * 0.97;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  // Scaling carries the normals through the inverse scale, so the ellipsoid still shades right.
  g.scale(rx, ry, rz).translate(x, y, z);
  return leafy(g, 1);
}

/** A bark-coloured cylinder from a to b, for trunks and boughs. */
function bough(r0: number, r1: number, a: [number, number, number], b: [number, number, number], segs: number): THREE.BufferGeometry {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const len = d.length();
  const g = new THREE.CylinderGeometry(r1, r0, len, segs, 1, true).translate(0, len / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  g.translate(a[0], a[1], a[2]);
  return leafy(tint(g, 0.25, 0.19, 0.13), 0);
}

/**
 * Broadleaf tree about 11 m tall at scale 1, for woods past the detailed trees: two or
 * three lumpy clumps on a stub of trunk.
 */
export function broadleafGeometry(simple: boolean): THREE.BufferGeometry {
  // Low keeps the trunk and full crown envelope, with just one lobe.
  if (simple) return merge([
    crown(0, 3.9, 4.1, 3.6, 0, 6.8, 0, [0.31, 0.39, 0.235], 1.3, 0.25),
    bough(0.4, 0.3, [0, -0.4, 0], [0, 5, 0], 3),
  ]);
  return merge([
    crown(0, 3.25, 3.23, 3.0, 0.6, 7.6, 0.36, [0.34, 0.42, 0.25], 1.3, 0.28),
    crown(0, 3.1, 2.65, 3.0, -0.94, 6.1, -0.34, [0.28, 0.36, 0.19], 4.1, 0.31),
    bough(0.4, 0.3, [0, -0.4, 0], [0, 5, 0], 3),
  ]);
}

/**
 * A tier of conifer branches: a star-shaped cone, its rim alternating long and
 * short boughs that droop at the tips. Only the lowest tier gets an underside.
 */
function tier(r: number, h: number, y: number, n: number, rgb: [number, number, number], seed: number, under: boolean): THREE.BufferGeometry {
  const P: number[] = [];
  const C: number[] = [];
  const base = new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);
  const apex = [0, y + h, 0];
  const rim: [number, number, number][] = [];
  for (let i = 0; i < n * 2; i++) {
    const a = (i / (n * 2)) * Math.PI * 2 + seed;
    const long = i % 2 === 0;
    const rr = r * (long ? 1 : 0.68) * (0.92 + 0.16 * Math.sin(seed * 5 + i * 2.3));
    rim.push([Math.cos(a) * rr, y - (long ? 0.35 : 0) * r * 0.25, Math.sin(a) * rr]);
  }
  const push = (p: number[], shade: number) => {
    P.push(p[0], p[1], p[2]);
    C.push(base.r * shade, base.g * shade, base.b * shade);
  };
  for (let i = 0; i < rim.length; i++) {
    const a = rim[i], b = rim[(i + 1) % rim.length];
    push(apex, 1.08);
    push(b, i % 2 === 0 ? 0.72 : 0.9);
    push(a, i % 2 === 0 ? 0.9 : 0.72);
    if (under) {
      const c = [0, y + h * 0.18, 0];
      push(c, 0.42);
      push(a, 0.5);
      push(b, 0.5);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.computeVertexNormals();
  // Soften: lean every normal toward straight out from the trunk and up, so the tier
  // shades as a bushy cone rather than as flat facets.
  const pos = g.attributes.position, nor = g.attributes.normal;
  const v = new THREE.Vector3(), nv = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    nv.fromBufferAttribute(nor, i);
    const out = new THREE.Vector3(v.x, r * 0.55, v.z).normalize();
    if (nv.y < 0) out.y = -out.y;
    nv.multiplyScalar(0.4).addScaledVector(out, 0.6).normalize();
    nor.setXYZ(i, nv.x, nv.y, nv.z);
  }
  return leafy(g, 1);
}

/** Conifer about 14 m tall at scale 1, for the same distances: stacked, drooping tiers of boughs. */
export function coniferGeometry(simple: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const dark: [number, number, number] = [0.2, 0.28, 0.17];
  const tiers = simple ? 2 : 3;
  for (let k = 0; k < tiers; k++) {
    const f = k / tiers;
    parts.push(tier(2.9 * (1 - f * 0.75), 14.2 / tiers + 1.6 - f, 1.8 + k * (11.4 / tiers), 5, [dark[0] + 0.03 * f, dark[1] + 0.04 * f, dark[2] + 0.02 * f], k * 1.9, false));
  }
  parts.push(bough(0.3, 0.2, [0, -0.4, 0], [0, 3, 0], 3));
  return merge(parts);
}

/** Lattice-style power pylon, 1 unit tall: scale uniformly by its height. */
export function pylonGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const leg = (sx: number, sz: number) => {
    const g = new THREE.CylinderGeometry(0.008, 0.014, 1.03, 4);
    g.translate(0, 0.5, 0);
    g.rotateZ(sx * 0.085).rotateX(sz * 0.085);
    g.translate(sx * 0.085, 0, sz * 0.085);
    return g;
  };
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(leg(sx, sz));
  parts.push(new THREE.BoxGeometry(0.46, 0.014, 0.02).translate(0, 0.88, 0));
  parts.push(new THREE.BoxGeometry(0.34, 0.014, 0.02).translate(0, 0.74, 0));
  parts.push(new THREE.BoxGeometry(0.02, 0.014, 0.14).translate(0, 0.5, 0));
  parts.push(new THREE.BoxGeometry(0.14, 0.014, 0.02).translate(0, 0.5, 0));
  return tint(merge(parts), 0.5, 0.52, 0.54);
}

/** Wind turbine tower and nacelle, 1 unit to the hub. */
export function turbineTowerGeometry(): THREE.BufferGeometry {
  return tint(
    merge([
      new THREE.CylinderGeometry(0.014, 0.028, 1, 10).translate(0, 0.5, 0),
      new THREE.BoxGeometry(0.04, 0.035, 0.09).translate(0, 1.0, 0.01),
    ]),
    0.9, 0.91, 0.92,
  );
}

/** Three-bladed rotor in the XY plane, radius 0.52 of the hub height, centred on the origin. */
export function turbineRotorGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const b = new THREE.BoxGeometry(0.03, 0.5, 0.006).translate(0, 0.27, 0);
    b.rotateZ((i / 3) * Math.PI * 2);
    parts.push(b);
  }
  parts.push(new THREE.SphereGeometry(0.022, 8, 6));
  return tint(merge(parts), 0.93, 0.93, 0.94);
}

/** A small boat, 1 unit long along −Z, sitting on the waterline at y = 0. */
export function boatGeometry(): THREE.BufferGeometry {
  const hull = new THREE.BoxGeometry(0.3, 0.12, 1, 1, 1, 3);
  // Pinch the bow.
  const p = hull.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i);
    if (z < -0.3) p.setX(i, p.getX(i) * (z < -0.45 ? 0.08 : 0.7));
    if (p.getY(i) < 0) p.setX(i, p.getX(i) * 0.75);
  }
  hull.computeVertexNormals();
  return merge([
    tint(hull.translate(0, 0.03, 0), 0.9, 0.9, 0.88),
    tint(new THREE.BoxGeometry(0.2, 0.1, 0.3).translate(0, 0.14, 0.12), 0.25, 0.33, 0.42),
  ]);
}

/** Street-light pole with an arm, 1 unit tall. */
export function lampPoleGeometry(): THREE.BufferGeometry {
  return tint(
    merge([
      new THREE.BoxGeometry(0.018, 1, 0.018).translate(0, 0.5, 0),
      new THREE.BoxGeometry(0.12, 0.012, 0.022).translate(0.05, 0.995, 0),
    ]),
    0.3, 0.31, 0.33,
  );
}

/** Helipad marking: a circle, an H and a border, drawn to a canvas. */
export function helipadTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#3c4044';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#e8c93a';
  g.lineWidth = 8;
  g.strokeRect(8, 8, 240, 240);
  g.strokeStyle = '#f2f2f0';
  g.lineWidth = 10;
  g.beginPath();
  g.arc(128, 128, 88, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = '#f2f2f0';
  g.fillRect(84, 74, 20, 108);
  g.fillRect(152, 74, 20, 108);
  g.fillRect(84, 118, 88, 20);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
