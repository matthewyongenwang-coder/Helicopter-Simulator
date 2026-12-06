import { packedDelta } from './craters';
import { blendCover, coverCode, newSample, newSurface } from './terrain';
import type { World } from './world';

export interface TerrainMeshData {
  /** Vertex positions relative to the node's (x0, 0, z0) corner. Grid first, then skirts. */
  positions: Float32Array;
  /** Unit normals packed as signed bytes. */
  normals: Int8Array;
  /** Ground colour as RGB bytes; alpha carries the rock and snow cover (`coverCode`) for the shader. */
  colors: Uint8Array;
  minY: number;
  maxY: number;
}

/** Number of vertices in a node mesh with `cells` cells per side (grid + skirt ring). */
export function terrainVertexCount(cells: number): number {
  const n = cells + 1;
  return n * n + 4 * n;
}

/**
 * Index buffer for a node mesh. The same for every node with the same
 * resolution, so the renderer builds it once.
 */
export function terrainIndices(cells: number): Uint32Array {
  const n = cells + 1;
  const idx: number[] = [];
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      // Alternate the diagonal for a less directional look.
      if ((i + j) & 1) idx.push(a, c, b, b, c, d);
      else idx.push(a, c, d, a, d, b);
    }
  }
  // Skirts: four strips hanging from the edges.
  const base = n * n;
  const edge = (k: number, e: number) => (e === 0 ? k : e === 1 ? cells * n + k : e === 2 ? k * n : k * n + cells);
  for (let e = 0; e < 4; e++) {
    for (let k = 0; k < cells; k++) {
      const a = edge(k, e), b = edge(k + 1, e);
      const sa = base + e * n + k, sb = sa + 1;
      // Winding so the skirt faces outward on every side.
      if (e === 0 || e === 3) idx.push(a, b, sa, b, sb, sa);
      else idx.push(a, sa, b, b, sa, sb);
    }
  }
  return new Uint32Array(idx);
}

/**
 * Build the vertex data for one terrain node covering [x0, x0+size] × [z0, z0+size].
 * Heights finer than twice the cell size are filtered out so coarse LODs do not alias.
 */
export function buildTerrainMesh(world: World, x0: number, z0: number, size: number, cells: number, craters?: Float32Array): TerrainMeshData {
  const n = cells + 1;
  const step = size / cells;
  const pad = n + 2;
  const heights = new Float32Array(pad * pad);
  const samples = new Array(n * n);
  const minWl = step * 2;
  const s = newSample();
  // Dug ground: height change and scorch per vertex (craters are relative to the corner).
  const dig = craters && craters.length ? new Float32Array(pad * pad * 2) : null;
  const cd = { dy: 0, scorch: 0 };

  // Heights on a grid one cell larger all round, for normals.
  for (let j = 0; j < pad; j++) {
    for (let i = 0; i < pad; i++) {
      heights[j * pad + i] = world.sample(x0 + (i - 1) * step, z0 + (j - 1) * step, minWl, s);
      if (dig) {
        packedDelta(craters!, (i - 1) * step, (j - 1) * step, cd);
        heights[j * pad + i] += cd.dy;
        dig[(j * pad + i) * 2] = cd.dy;
        dig[(j * pad + i) * 2 + 1] = cd.scorch;
      }
      if (i > 0 && j > 0 && i <= n && j <= n) {
        const k = (j - 1) * n + (i - 1);
        samples[k] = { cont: s.cont, mountain: s.mountain, river: s.river, valley: s.valley, lake: s.lake, h: s.h };
      }
    }
  }

  const count = terrainVertexCount(cells);
  const positions = new Float32Array(count * 3);
  const normals = new Int8Array(count * 3);
  const colors = new Uint8Array(count * 4);
  const surf = newSurface();
  let minY = Infinity, maxY = -Infinity;

  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const p = (j + 1) * pad + (i + 1);
      const h = heights[p];
      const dx = heights[p - 1] - heights[p + 1];
      const dz = heights[p - pad] - heights[p + pad];
      const len = Math.hypot(dx, 2 * step, dz);
      const nx = dx / len, ny = (2 * step) / len, nz = dz / len;
      positions[k * 3] = i * step;
      positions[k * 3 + 1] = h;
      positions[k * 3 + 2] = j * step;
      normals[k * 3] = Math.round(nx * 127);
      normals[k * 3 + 1] = Math.round(ny * 127);
      normals[k * 3 + 2] = Math.round(nz * 127);
      const slope = Math.hypot(dx, dz) / (2 * step);
      world.classify(x0 + i * step, z0 + j * step, h, slope, samples[k], surf);
      if (dig) {
        // Turned earth in the bowl, dark soot round it; rock and snow are blown off.
        const dy = dig[p * 2], sc = dig[p * 2 + 1];
        const earth = Math.min(1, Math.abs(dy) * 5);
        if (earth > 0 || sc > 0) {
          blendCover(surf);
          const e = Math.min(1, earth);
          surf.r += (0.4 - surf.r) * e; surf.g += (0.35 - surf.g) * e; surf.b += (0.28 - surf.b) * e;
          const k2 = 1 - 0.5 * sc * sc;
          surf.r *= k2; surf.g *= k2; surf.b *= k2;
        }
      }
      colors[k * 4] = Math.min(255, Math.max(0, Math.round(surf.r * 255)));
      colors[k * 4 + 1] = Math.min(255, Math.max(0, Math.round(surf.g * 255)));
      colors[k * 4 + 2] = Math.min(255, Math.max(0, Math.round(surf.b * 255)));
      colors[k * 4 + 3] = Math.round(coverCode(surf) * 255);
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
    }
  }

  // Skirts copy the edge vertices and drop them, hiding cracks between LODs.
  const drop = step * 1.5 + size * 0.02;
  const base = n * n;
  const edge = (k: number, e: number) => (e === 0 ? k : e === 1 ? cells * n + k : e === 2 ? k * n : k * n + cells);
  for (let e = 0; e < 4; e++) {
    for (let k = 0; k < n; k++) {
      const src = edge(k, e), dst = base + e * n + k;
      positions[dst * 3] = positions[src * 3];
      positions[dst * 3 + 1] = positions[src * 3 + 1] - drop;
      positions[dst * 3 + 2] = positions[src * 3 + 2];
      normals[dst * 3] = normals[src * 3];
      normals[dst * 3 + 1] = normals[src * 3 + 1];
      normals[dst * 3 + 2] = normals[src * 3 + 2];
      colors[dst * 4] = colors[src * 4];
      colors[dst * 4 + 1] = colors[src * 4 + 1];
      colors[dst * 4 + 2] = colors[src * 4 + 2];
      colors[dst * 4 + 3] = colors[src * 4 + 3];
    }
  }
  return { positions, normals, colors, minY: minY - drop, maxY };
}

/**
 * Minimap tile: `px`×`px` RGBA pixels of [x0, x0+size] × [z0, z0+size], north (−z) up.
 * Biome colours with hill shading from the north-west, water shaded by depth,
 * and forest darkened by tree cover.
 */
export function buildMapTile(world: World, x0: number, z0: number, size: number, px: number): Uint8ClampedArray {
  const step = size / px;
  const pad = px + 1;
  const heights = new Float32Array(pad * pad);
  const samples = new Array(pad * pad);
  const minWl = Math.max(48, step * 2);
  const s = newSample();
  for (let j = 0; j < pad; j++) {
    for (let i = 0; i < pad; i++) {
      const k = j * pad + i;
      heights[k] = world.sample(x0 + (i + 0.5) * step, z0 + (j + 0.5) * step, minWl, s);
      samples[k] = { cont: s.cont, mountain: s.mountain, river: s.river, valley: s.valley, lake: s.lake, h: s.h };
    }
  }
  const out = new Uint8ClampedArray(px * px * 4);
  const surf = newSurface();
  for (let j = 0; j < px; j++) {
    for (let i = 0; i < px; i++) {
      const k = j * pad + i;
      const h = heights[k];
      const dx = heights[k + 1] - h, dz = heights[k + pad] - h;
      const slope = Math.hypot(dx, dz) / step;
      let r: number, g: number, b: number;
      if (h < 0) {
        const d = Math.min(1, -h / 60);
        r = 0.16 - 0.1 * d; g = 0.36 - 0.18 * d; b = 0.5 - 0.16 * d;
      } else {
        world.classify(x0 + (i + 0.5) * step, z0 + (j + 0.5) * step, h, slope, samples[k], surf);
        blendCover(surf);
        // Light from the north-west: brighter on slopes that face it.
        const shade = Math.max(0.55, Math.min(1.35, 1 + ((dx + dz) / step) * 1.6));
        const tree = 1 - 0.28 * surf.trees;
        r = surf.r * shade * tree; g = surf.g * shade * tree; b = surf.b * shade * tree;
      }
      const o = (j * px + i) * 4;
      out[o] = r * 255; out[o + 1] = g * 255; out[o + 2] = b * 255; out[o + 3] = 255;
    }
  }
  return out;
}
