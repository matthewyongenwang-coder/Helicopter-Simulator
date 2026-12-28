import * as THREE from 'three';

/**
 * Noise baked once into two small tiling textures. Shaders used to work it out per
 * pixel, dozens of hashes at a time; a filtered lookup costs a fraction of that, and
 * its mip levels fade to the mean with distance instead of shimmering.
 *
 * `field`: four unrelated smooth value noises (one per channel, 0–1), 64 cells to the tile.
 * `relief`: broken ground. rg = slope (rise per tile width), b = height, a = stones and cracks.
 */
export const NOISE_CELLS = 64;
const SIZE = 512;

let shared: { field: THREE.DataTexture; relief: THREE.DataTexture } | null = null;

export function noiseTextures(): { field: THREE.DataTexture; relief: THREE.DataTexture } {
  return (shared ??= { field: texture(bakeField(SIZE)), relief: texture(bakeRelief(SIZE)) });
}

/** Uniforms for NOISE_GLSL, shared by every material that uses it. */
export function noiseUniforms(): Record<string, THREE.IUniform> {
  const t = noiseTextures();
  return { uNoise: { value: t.field }, uRelief: { value: t.relief } };
}

/** `field4(p)`: the value noises at p, in cells. `fieldLod` is for loops, where a mip cannot be picked. */
export const NOISE_GLSL = /* glsl */ `
uniform sampler2D uNoise;
uniform sampler2D uRelief;
#define field4(p) texture2D(uNoise, (p) * ${(1 / NOISE_CELLS).toFixed(6)})
float fieldLod(vec2 p) { return textureLod(uNoise, p * ${(1 / NOISE_CELLS).toFixed(6)}, 0.0).r; }
`;

function texture(data: Float32Array): THREE.DataTexture {
  const half = new Uint16Array(data.length);
  for (let i = 0; i < data.length; i++) half[i] = THREE.DataUtils.toHalfFloat(data[i]);
  const t = new THREE.DataTexture(half, SIZE, SIZE, THREE.RGBAFormat, THREE.HalfFloatType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** A small fast seeded generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/** Tiling value noise, `cells` to a side, added into `out` (one value per texel) with weight `amp`. */
function addValue(out: Float32Array, size: number, cells: number, amp: number, seed: number): void {
  const rnd = random(seed);
  const grid = new Float32Array(cells * cells);
  for (let i = 0; i < grid.length; i++) grid[i] = rnd();
  const i0 = new Int32Array(size), i1 = new Int32Array(size), w = new Float32Array(size);
  for (let x = 0; x < size; x++) {
    const g = (x * cells) / size, i = Math.floor(g);
    i0[x] = i % cells;
    i1[x] = (i + 1) % cells;
    w[x] = fade(g - i);
  }
  for (let y = 0; y < size; y++) {
    const a = i0[y] * cells, b = i1[y] * cells, v = w[y];
    for (let x = 0; x < size; x++) {
      const u = w[x], p = i0[x], q = i1[x];
      const top = grid[a + p] + (grid[a + q] - grid[a + p]) * u;
      const bot = grid[b + p] + (grid[b + q] - grid[b + p]) * u;
      out[y * size + x] += amp * (top + (bot - top) * v);
    }
  }
}

/** Four unrelated value noises, one per channel. */
export function bakeField(size: number): Float32Array {
  const out = new Float32Array(size * size * 4);
  for (let c = 0; c < 4; c++) {
    const n = new Float32Array(size * size);
    addValue(n, size, NOISE_CELLS, 1, 1013 + c * 77);
    for (let i = 0; i < n.length; i++) out[i * 4 + c] = n[i];
  }
  return out;
}

/** Broken ground: rough soil with stones half sunk in it, and the slope of it all. */
export function bakeRelief(size: number): Float32Array {
  const h = new Float32Array(size * size);
  let amp = 0.5, total = 0;
  for (let cells = 5, o = 0; cells < size / 2.5; cells = Math.round(cells * 2.05), o++) {
    addValue(h, size, cells, amp, 4001 + o * 131);
    total += amp;
    amp *= 0.56;
  }
  // Stones: the nearest and second nearest of scattered points, on a wrapped grid.
  const G = 22, rnd = random(9041);
  const px = new Float32Array(G * G), py = new Float32Array(G * G), pr = new Float32Array(G * G);
  for (let i = 0; i < G * G; i++) {
    px[i] = rnd();
    py[i] = rnd();
    pr[i] = rnd();
  }
  const stone = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const gy = (y / size) * G, cy = Math.floor(gy);
    for (let x = 0; x < size; x++) {
      const gx = (x / size) * G, cx = Math.floor(gx);
      let d1 = 9, d2 = 9, r1 = 0;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const k = ((cy + j + G) % G) * G + ((cx + i + G) % G);
          const dx = cx + i + px[k] - gx, dy = cy + j + py[k] - gy;
          const d = dx * dx + dy * dy;
          if (d < d1) { d2 = d1; d1 = d; r1 = pr[k]; } else if (d < d2) d2 = d;
        }
      }
      // A rounded stone in about a third of the cells, each its own size.
      const r = 0.2 + 0.42 * r1, dome = r1 > 0.62 ? Math.max(0, 1 - Math.sqrt(d1) / r) : 0;
      stone[y * size + x] = Math.sqrt(dome) * Math.min(1, (Math.sqrt(d2) - Math.sqrt(d1)) * 4);
    }
  }
  const out = new Float32Array(size * size * 4);
  for (let i = 0; i < h.length; i++) h[i] /= total;
  // The slope feels the stones too; the height does not, so tones taken from it stay free of dots.
  const at = (i: number) => h[i] + stone[i] * 0.06;
  for (let y = 0; y < size; y++) {
    const up = ((y + size - 1) % size) * size, dn = ((y + 1) % size) * size, row = y * size;
    for (let x = 0; x < size; x++) {
      const l = (x + size - 1) % size, r = (x + 1) % size, o = (row + x) * 4;
      out[o] = (at(row + r) - at(row + l)) * 0.5 * size;
      out[o + 1] = (at(dn + x) - at(up + x)) * 0.5 * size;
      out[o + 2] = h[row + x];
      out[o + 3] = stone[row + x];
    }
  }
  return out;
}

let aggregate: THREE.DataTexture | undefined;

/** Four metres of granular soil. Pack the tangent normal, roughness and
 * cavity occlusion into one linear RGBA8 map. Wrap the height stencil too. */
export function groundDetail(): THREE.DataTexture {
  if (aggregate) return aggregate;
  const n = 256, h = new Float32Array(n * n), data = new Uint8ClampedArray(n * n * 4);
  const rnd = random(3712);
  addValue(h, n, 17, 0.42, 987);
  addValue(h, n, 57, 0.34, 445);
  for (let i = 0; i < h.length; i++) h[i] += rnd() * 0.24;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const l = h[y * n + (x + n - 1) % n], r = h[y * n + (x + 1) % n];
      const t = h[(y + n - 1) % n * n + x], b = h[(y + 1) % n * n + x];
      const dx = (l - r) * 2, dy = (t - b) * 2, length = Math.hypot(dx, dy, 1);
      data[i * 4] = 127.5 * (1 + dx / length);
      data[i * 4 + 1] = 127.5 * (1 + dy / length);
      data[i * 4 + 2] = 255 * (0.78 + (0.5 - h[i]) * 0.76);
      data[i * 4 + 3] = 255 * (1 - Math.max(0, (l + r + t + b) * 0.25 - h[i]) * 1.85);
    }
  }
  aggregate = new THREE.DataTexture(new Uint8Array(data.buffer), n, n);
  aggregate.wrapS = aggregate.wrapT = THREE.RepeatWrapping;
  aggregate.magFilter = THREE.LinearFilter;
  aggregate.minFilter = THREE.LinearMipmapLinearFilter;
  aggregate.generateMipmaps = true;
  aggregate.anisotropy = 4;
  aggregate.needsUpdate = true;
  return aggregate;
}

let volume: THREE.Data3DTexture | undefined;

/** A repeating 32 KiB lattice. Hardware trilinear filtering gives continuous
 * density through each cell without eight separate corner fetches per step. */
export function volumeNoise(): THREE.Data3DTexture {
  if (volume) return volume;
  const size = 32, data = new Uint8Array(size ** 3);
  let state = 923;
  for (let i = 0; i < data.length; i++) {
    state = (state * 16807) % 2147483647;
    data[i] = state >>> 23;
  }
  const t = new THREE.Data3DTexture(data, size, size, size);
  t.format = THREE.RedFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.needsUpdate = true;
  volume = t;
  return t;
}
