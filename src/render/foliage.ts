import * as THREE from 'three';

/**
 * Leaves, boughs and grass: one small atlas painted at start-up, and the tree and
 * undergrowth geometry that wears it. Foliage is built from cards (flat sprays of leaves)
 * round a real trunk and limbs, shaded as the rounded crown they make up together.
 */
const TILE = 512;
const enum Tile {
  Sprig = 0,
  Clump = 1,
  Bough = 2,
  Grass = 3,
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One pointed leaf from (x, y), `len` long toward angle `a`. `l` is its brightness, `warm` how yellow. */
function leaf(g: CanvasRenderingContext2D, x: number, y: number, a: number, len: number, wide: number, l: number, warm: number): void {
  g.save();
  g.translate(x, y);
  g.rotate(a);
  const v = Math.round(255 * l);
  g.fillStyle = `rgb(${Math.round(v * (0.94 + warm * 0.2))},${v},${Math.round(v * (0.86 - warm * 0.3))})`;
  g.beginPath();
  g.moveTo(0, 0);
  g.quadraticCurveTo(len * 0.4, -wide, len, 0);
  g.quadraticCurveTo(len * 0.4, wide, 0, 0);
  g.fill();
  // The far half of the blade in its own shade, along the midrib.
  g.fillStyle = 'rgba(0,0,0,0.16)';
  g.beginPath();
  g.moveTo(0, 0);
  g.quadraticCurveTo(len * 0.4, wide, len, 0);
  g.fill();
  g.restore();
}

function twig(g: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, w: number): void {
  g.strokeStyle = 'rgb(88,72,52)';
  g.lineWidth = w;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.stroke();
}

function paint(g: CanvasRenderingContext2D): void {
  const at = (t: Tile) => [(t % 2) * TILE, (t >> 1) * TILE];
  // A spray of leaves on a few twigs.
  for (const [tile, count, size, seed] of [[Tile.Sprig, 210, 58, 11], [Tile.Clump, 620, 36, 23]] as const) {
    const [ox, oy] = at(tile), r = rng(seed), c = TILE / 2;
    g.save();
    g.beginPath();
    g.rect(ox, oy, TILE, TILE);
    g.clip();
    const twigs = 9;
    for (let i = 0; i < twigs; i++) {
      const a = (i / twigs) * Math.PI * 2 + r() * 0.5, l = TILE * (0.26 + 0.14 * r());
      twig(g, ox + c, oy + c, ox + c + Math.cos(a) * l, oy + c + Math.sin(a) * l, 5);
    }
    for (let i = 0; i < count; i++) {
      // Inner leaves first and darker, the outer ones over them and brighter.
      const f = i / count;
      const a = r() * Math.PI * 2;
      const lobes = 0.8 + 0.2 * Math.sin(a * 3 + seed) * Math.cos(a * 5 + 1);
      const d = Math.sqrt(r()) * TILE * 0.4 * lobes;
      const x = ox + c + Math.cos(a) * d, y = oy + c + Math.sin(a) * d;
      const s = size * (0.65 + 0.6 * r());
      leaf(g, x - Math.cos(a) * s * 0.4, y - Math.sin(a) * s * 0.4, a + (r() - 0.5) * 2.2, s, s * 0.36, 0.42 + 0.42 * f + 0.16 * r(), r() * 0.8);
    }
    g.restore();
  }
  // A conifer bough: the stem runs up the tile, side shoots of needles swept toward the tip.
  {
    const [ox, oy] = at(Tile.Bough), r = rng(37), c = ox + TILE / 2;
    twig(g, c, oy + TILE - 4, c, oy + 26, 9);
    for (let i = 0; i < 46; i++) {
      const f = i / 46, side = i % 2 ? 1 : -1;
      const y = oy + TILE - 14 - f * (TILE - 60);
      const len = TILE * 0.46 * (1 - f * 0.78) * (0.8 + 0.3 * r()) * Math.min(1, 0.45 + f * 4);
      const a = -Math.PI / 2 + side * (0.95 - 0.25 * f);
      const ex = c + Math.cos(a) * len, ey = y + Math.sin(a) * len;
      twig(g, c, y, ex, ey, 4);
      const n = Math.max(8, Math.round(len / 5));
      for (let k = 0; k < n; k++) {
        const t = (k + r()) / n, px = c + (ex - c) * t, py = y + (ey - y) * t;
        for (const s of [-1, 1]) {
          const na = a + s * (0.55 + 0.3 * r()), nl = 26 * (0.7 + 0.6 * r()) * (1 - 0.35 * t);
          const v = Math.round(255 * (0.4 + 0.5 * r() + 0.1 * t));
          g.strokeStyle = `rgb(${Math.round(v * 0.86)},${v},${Math.round(v * 0.92)})`;
          g.lineWidth = 4.4;
          g.beginPath();
          g.moveTo(px, py);
          g.lineTo(px + Math.cos(na) * nl, py + Math.sin(na) * nl);
          g.stroke();
        }
      }
    }
  }
  // A tuft of grass: blades fanning up from the bottom edge, bent over at the tips.
  {
    const [ox, oy] = at(Tile.Grass), r = rng(51);
    for (let i = 0; i < 120; i++) {
      const f = i / 120, x = ox + TILE * (0.12 + 0.76 * r()), lean = (x - ox) / TILE - 0.5 + (r() - 0.5) * 0.5;
      const h = TILE * (0.4 + 0.52 * r()) * (1 - Math.abs((x - ox) / TILE - 0.5) * 0.9), w = 7 + 5 * r();
      const tx = x + lean * h * 0.75, ty = oy + TILE - h, mx = x + lean * h * 0.18, my = oy + TILE - h * 0.6;
      const v = Math.round(255 * (0.5 + 0.3 * f + 0.2 * r())), dry = r() < 0.22 ? 1 : 0;
      const grad = g.createLinearGradient(0, oy + TILE, 0, ty);
      grad.addColorStop(0, `rgb(${v * 0.36},${v * 0.4},${v * 0.3})`);
      grad.addColorStop(1, `rgb(${v * (0.94 + dry * 0.06)},${v},${v * (0.72 - dry * 0.2)})`);
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(x - w / 2, oy + TILE);
      g.quadraticCurveTo(mx - w / 2, my, tx, ty);
      g.quadraticCurveTo(mx + w / 2, my, x + w / 2, oy + TILE);
      g.fill();
    }
  }
}

let atlas: THREE.DataTexture | null = null;

/** The atlas. Clear texels carry the mean leaf colour, so no dark fringe creeps in with distance. */
export function foliageAtlas(): THREE.DataTexture {
  if (atlas) return atlas;
  const c = document.createElement('canvas');
  c.width = c.height = TILE * 2;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  paint(g);
  const d = g.getImageData(0, 0, TILE * 2, TILE * 2).data;
  for (let t = 0; t < 4; t++) {
    const ox = (t % 2) * TILE, oy = (t >> 1) * TILE;
    let r = 0, gr = 0, b = 0, w = 0;
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const o = ((oy + y) * TILE * 2 + ox + x) * 4;
      if (d[o + 3] > 200) { r += d[o]; gr += d[o + 1]; b += d[o + 2]; w++; }
    }
    r /= w; gr /= w; b /= w;
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const o = ((oy + y) * TILE * 2 + ox + x) * 4;
      if (d[o + 3] < 40) { d[o] = r; d[o + 1] = gr; d[o + 2] = b; }
    }
  }
  atlas = new THREE.DataTexture(new Uint8Array(d.buffer), TILE * 2, TILE * 2, THREE.RGBAFormat);
  atlas.magFilter = THREE.LinearFilter;
  atlas.minFilter = THREE.LinearMipmapLinearFilter;
  atlas.generateMipmaps = true;
  atlas.anisotropy = 4;
  atlas.needsUpdate = true;
  return atlas;
}

type V3 = [number, number, number];

/** Gathers triangles with everything the foliage shader wants. */
class Builder {
  P: number[] = [];
  N: number[] = [];
  C: number[] = [];
  U: number[] = [];
  L: number[] = [];

  private vert(p: THREE.Vector3, n: THREE.Vector3, c: THREE.Color, k: number, u: number, v: number, leafy: number): void {
    this.P.push(p.x, p.y, p.z);
    this.N.push(n.x, n.y, n.z);
    this.C.push(c.r * k, c.g * k, c.b * k);
    this.U.push(u, v);
    this.L.push(leafy);
  }

  /**
   * A card of the atlas centred at `at`, spanned by half-vectors a (u) and b (v). `norm` gives
   * the shading normal of a corner, and `shade` its brightness.
   */
  card(tile: Tile, at: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, col: THREE.Color, norm: (p: THREE.Vector3) => THREE.Vector3, shade: (p: THREE.Vector3) => number): void {
    const e = 0.004, u0 = (tile % 2) * 0.5 + e, v0 = (tile >> 1) * 0.5 + e, s = 0.5 - 2 * e;
    const q = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i, j]) => {
      const p = at.clone().addScaledVector(a, i).addScaledVector(b, j);
      return { p, n: norm(p), k: shade(p), u: u0 + ((i + 1) / 2) * s, v: v0 + ((1 - j) / 2) * s };
    });
    for (const i of [0, 1, 2, 0, 2, 3]) this.vert(q[i].p, q[i].n, col, q[i].k, q[i].u, q[i].v, 1);
  }

  /** A bark tube through `pts`, tapering from r0 to r1. */
  limb(pts: V3[], r0: number, r1: number, segs: number, col: THREE.Color): void {
    const V = pts.map((p) => new THREE.Vector3(...p));
    const rings = V.map((p, i) => {
      const d = (V[i + 1] ?? p).clone().sub(V[i - 1] ?? p).normalize();
      const s = Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      const x = s.cross(d).normalize(), y = d.clone().cross(x), r = r0 + (r1 - r0) * (i / (V.length - 1));
      return Array.from({ length: segs + 1 }, (_, k) => {
        const a = (k / segs) * Math.PI * 2;
        const n = x.clone().multiplyScalar(Math.cos(a)).addScaledVector(y, Math.sin(a));
        return { p: p.clone().addScaledVector(n, r), n };
      });
    });
    for (let i = 0; i + 1 < rings.length; i++) {
      for (let k = 0; k < segs; k++) {
        const a = rings[i][k], b = rings[i][k + 1], c = rings[i + 1][k + 1], d = rings[i + 1][k];
        for (const q of [a, b, c, a, c, d]) this.vert(q.p, q.n, col, 0.75 + 0.25 * Math.min(1, q.p.y / 2), 0, 0, 0);
      }
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    // Unit normals and atlas UVs need far less than a float per component.
    // Keep positions and linear colours full precision for subpixel twigs and dark bark.
    g.setAttribute('normal', new THREE.BufferAttribute(Int8Array.from(this.N, n => Math.round(n * 127)), 3, true));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.C, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(Uint16Array.from(this.U, u => Math.round(u * 65535)), 2, true));
    g.setAttribute('leaf', new THREE.Uint8BufferAttribute(this.L, 1));
    return g;
  }
}

const srgb = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);

/** Crown lobes of the two broadleaf shapes: centre and radii. The first is a spreading oak, the second an upright ash. */
const LOBES: [V3, V3][][] = [
  [
    [[0, 8.6, 0], [2.5, 2.2, 2.5]], [[2.1, 7.2, 0.7], [2.0, 1.7, 1.9]], [[-1.9, 7.5, -0.9], [2.1, 1.8, 1.9]],
    [[0.5, 6.7, -2.1], [1.9, 1.6, 1.8]], [[-0.6, 6.5, 2.0], [2.0, 1.6, 1.8]], [[1.5, 5.5, -0.9], [1.5, 1.1, 1.4]], [[-1.6, 5.4, 0.9], [1.5, 1.1, 1.4]],
  ],
  [
    [[0.1, 10.2, 0], [1.5, 1.6, 1.5]], [[0.7, 8.7, 0.4], [1.8, 1.7, 1.7]], [[-0.8, 8.0, -0.4], [1.8, 1.8, 1.8]],
    [[0.6, 6.7, -0.9], [1.8, 1.6, 1.7]], [[-0.4, 6.0, 0.9], [1.9, 1.5, 1.7]], [[0.2, 4.7, 0], [1.5, 1.0, 1.5]],
  ],
];

const BARK = srgb(0.36, 0.3, 0.24);
const BARK_PINE = srgb(0.38, 0.28, 0.2);
const LEAF = [srgb(0.29, 0.385, 0.235), srgb(0.38, 0.445, 0.295)];
const NEEDLE = [srgb(0.24, 0.33, 0.22), srgb(0.27, 0.36, 0.2)];

/**
 * A broadleaf tree about 11 m tall at scale 1. `lod` 0: limbs and some 170 sprays of leaves;
 * 1: a plain trunk and a few dozen dense clumps.
 */
export function broadleafTree(variant: number, lod: 0 | 1): THREE.BufferGeometry {
  const B = new Builder(), r = rng(101 + variant * 7 + lod);
  const lobes = LOBES[variant % LOBES.length], top = Math.max(...lobes.map(([c, e]) => c[1] + e[1])), base = Math.min(...lobes.map(([c, e]) => c[1] - e[1]));
  const centre = new THREE.Vector3(0, base + (top - base) * 0.42, 0);
  const lean = 0.25 * (variant ? -1 : 1);
  B.limb([[0, -0.4, 0], [0.02, 0.5, 0.02], [lean * 0.5, 3, 0.1], [lean, 5.6, 0], [lean * 0.4, 8, 0]], lod ? 0.36 : 0.42, 0.1, lod ? 4 : 8, BARK);
  if (lod === 0) {
    // The flare where the trunk meets the ground.
    for (let i = 0; i < 5; i++) {
      const a = i * 1.257 + 0.4;
      B.limb([[Math.cos(a) * 0.75, -0.3, Math.sin(a) * 0.75], [Math.cos(a) * 0.3, 0.35, Math.sin(a) * 0.3], [0, 1.3, 0]], 0.12, 0.2, 4, BARK);
    }
    for (const [c] of lobes) {
      const y0 = 2.6 + (c[1] - base) * 0.42;
      const mid: V3 = [c[0] * 0.55, y0 + (c[1] - y0) * 0.45, c[2] * 0.55];
      B.limb([[lean * 0.6, y0, 0], mid, [c[0], c[1], c[2]]], 0.17, 0.05, 5, BARK);
    }
  }
  const total = lobes.reduce((s, [, e]) => s + e[0] * e[2], 0);
  const cards = lod ? 34 : 176, size = lod ? 1.75 : 1.02;
  const col = new THREE.Color(), dir = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
  for (const [c, e] of lobes) {
    const n = Math.max(3, Math.round((cards * e[0] * e[2]) / total)), lc = new THREE.Vector3(...c);
    for (let i = 0; i < n; i++) {
      // Even over the lobe's skin, a little inside it.
      const y = 1 - (2 * (i + 0.5)) / n, t = i * 2.39996 + r() * 0.6, s = Math.sqrt(1 - y * y);
      dir.set(Math.cos(t) * s, y, Math.sin(t) * s);
      const k = (lod ? 0.6 : 0.68) + 0.3 * r();
      const at = lc.clone().add(new THREE.Vector3(dir.x * e[0], dir.y * e[1], dir.z * e[2]).multiplyScalar(k));
      // The card's plane: roughly facing out, tumbled so no two lie alike.
      const face = dir.clone().add(new THREE.Vector3(r() - 0.5, r() - 0.2, r() - 0.5).multiplyScalar(1.3)).normalize();
      a.set(r() - 0.5, r() - 0.5, r() - 0.5).cross(face).normalize();
      b.copy(face).cross(a);
      const sz = size * (0.8 + 0.45 * r());
      col.copy(LEAF[variant % 2]).multiplyScalar(0.88 + 0.26 * r());
      const out = at.clone().sub(centre).normalize();
      B.card(lod ? Tile.Clump : Tile.Sprig, at, a.clone().multiplyScalar(sz), b.clone().multiplyScalar(sz), col,
        // The normal of the whole crown with a share of the lobe's, so each lobe still reads.
        (p) => p.clone().sub(lc).normalize().multiplyScalar(0.75).add(out).addScaledVector(face, 0.25).normalize(),
        // Leaves deep in the crown and low on it are in its shade.
        (p) => {
          const up = THREE.MathUtils.smoothstep(p.y, base, top), deep = THREE.MathUtils.smoothstep(p.clone().sub(lc).divide(new THREE.Vector3(...e)).length(), 0.25, 1.1);
          return (0.37 + 0.63 * up) * (0.47 + 0.53 * deep);
        });
    }
  }
  return B.build();
}

/** A conifer about 14 m tall at scale 1: whorls of drooping boughs round a straight trunk. */
export function coniferTree(variant: number, lod: 0 | 1): THREE.BufferGeometry {
  const B = new Builder(), r = rng(211 + variant * 13 + lod);
  const H = 14.2, foot = variant ? 3.2 : 1.7, wide = variant ? 2.5 : 3.2;
  B.limb([[0, -0.4, 0], [0, 5, 0.05], [0.04, H - 1.2, 0]], lod ? 0.26 : 0.32, 0.05, lod ? 4 : 7, BARK_PINE);
  const whorls = lod ? 7 : 13, per = lod ? 4 : 6;
  const col = new THREE.Color();
  for (let w = 0; w < whorls; w++) {
    const f = w / (whorls - 1), y = foot + (H - foot - 0.7) * f ** 0.92;
    const reach = (wide * (1 - f) ** 0.85 + 0.35) * (0.9 + 0.2 * r());
    for (let i = 0; i < per; i++) {
      const a = (i / per) * Math.PI * 2 + w * 1.3 + (r() - 0.5) * 0.5;
      const len = reach * (0.82 + 0.36 * r());
      const out = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), across = new THREE.Vector3(-out.z, 0, out.x);
      // Young boughs at the top reach up; the old ones below hang down.
      const droop = 0.75 * f - 0.5 + (r() - 0.5) * 0.2;
      const along = out.clone().multiplyScalar(Math.cos(droop)).add(new THREE.Vector3(0, Math.sin(droop), 0));
      const tilt = across.clone().multiplyScalar(len * (lod ? 0.52 : 0.4)).add(new THREE.Vector3(0, (r() - 0.5) * len * 0.35, 0));
      const at = new THREE.Vector3(0, y, 0).addScaledVector(along, len * 0.5);
      col.copy(NEEDLE[variant % 2]).multiplyScalar(0.85 + 0.3 * r());
      const normal = out.clone().multiplyScalar(0.75).add(new THREE.Vector3(0, 0.75, 0)).normalize();
      const shade = (p: THREE.Vector3) => (0.42 + 0.58 * THREE.MathUtils.smoothstep(Math.hypot(p.x, p.z) / reach, 0.05, 0.85)) * (0.68 + 0.32 * f);
      B.card(Tile.Bough, at, tilt, along.clone().multiplyScalar(len * 0.5), col, () => normal, shade);
      // A second spray hangs under the first and gives the bough some depth.
      if (lod === 0 && i % 2 === 0) {
        const hang = new THREE.Vector3(0, -len * 0.26, 0).addScaledVector(across, len * 0.14 * (r() - 0.5));
        B.card(Tile.Bough, at.clone().add(new THREE.Vector3(0, -len * 0.14, 0)), hang, along.clone().multiplyScalar(len * 0.46), col, () => normal, (p) => shade(p) * 0.72);
      }
    }
  }
  // The leader.
  for (let i = 0; i < 2; i++) {
    const a = new THREE.Vector3(i ? 0 : 0.42, 0, i ? 0.42 : 0);
    B.card(Tile.Bough, new THREE.Vector3(0.04, H - 0.5, 0), a, new THREE.Vector3(0, 0.9, 0), NEEDLE[variant % 2], (p) => new THREE.Vector3(p.x, 0.6, p.z).normalize(), () => 1);
  }
  return B.build();
}

/** A tuft of grass, 1 m tall: three crossed cards leaning apart. */
export function grassTuft(): THREE.BufferGeometry {
  const B = new Builder(), col = new THREE.Color(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI + 0.3, x = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), lean = new THREE.Vector3(-x.z, 0, x.x).multiplyScalar(i === 1 ? -0.16 : 0.14);
    B.card(Tile.Grass, new THREE.Vector3(0, 0.46, 0).addScaledVector(lean, 0.5), x.multiplyScalar(0.85), new THREE.Vector3(0, 0.5, 0).add(lean), col, () => up, () => 1);
  }
  return B.build();
}

/** A bush, about 1.4 m tall at scale 1. */
export function bush(): THREE.BufferGeometry {
  const B = new Builder(), r = rng(307), col = new THREE.Color();
  for (let i = 0; i < 15; i++) {
    const t = i * 2.39996, h = r(), s = Math.sqrt(1 - h * h * 0.7);
    const dir = new THREE.Vector3(Math.cos(t) * s, 0.15 + h * 0.8, Math.sin(t) * s);
    const at = new THREE.Vector3(dir.x * 0.62, dir.y * 0.82, dir.z * 0.62);
    const face = dir.clone().add(new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5)).normalize();
    const a = new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).cross(face).normalize(), b = face.clone().cross(a);
    col.setRGB(1, 1, 1).multiplyScalar(0.8 + 0.3 * r());
    B.card(Tile.Sprig, at, a.multiplyScalar(0.55), b.multiplyScalar(0.55), col, (p) => p.clone().setY(p.y * 0.8 + 0.2).normalize(), (p) => 0.4 + 0.6 * THREE.MathUtils.smoothstep(p.y, -0.1, 1.1));
  }
  return B.build();
}
