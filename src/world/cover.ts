import { COVER } from '../data/world';
import { airfieldOutside } from './bases';
import { hash2, rand2 } from './rng';
import { newSurface } from './terrain';
import type { World } from './world';

/** Continuous seed-locked patches across streaming cell boundaries. */
export function patchDensity(x: number, z: number, seed: number): number {
  const u = x / 11, v = z / 11, i = Math.floor(u), j = Math.floor(v);
  const a = u - i, b = v - j;
  return (1 - b) * ((1 - a) * rand2(i, j, seed) + a * rand2(i + 1, j, seed))
    + b * ((1 - a) * rand2(i, j + 1, seed) + a * rand2(i + 1, j + 1, seed));
}

/** Floats per plant or stone: x, y, z (relative to the cell corner), yaw, scale, kind, and its ground's colour r, g, b. */
export const COVER_STRIDE = 9;
export const enum CoverKind {
  Grass = 0,
  Bush = 1,
  Rock = 2,
}

/**
 * What lies underfoot in one small cell: tufts of grass, bushes and loose rocks. Only
 * for show. Nothing collides with it and nothing depends on it, so it is drawn just
 * round a camera close to the ground.
 */
export function buildCoverCell(world: World, cx: number, cz: number): Float32Array {
  const C = COVER.cell, S = COVER.spacing;
  const x0 = cx * C, z0 = cz * C;
  const out: number[] = [];
  const surf = newSurface();
  const n = Math.floor(C / S);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const h = hash2(cx * n + i, cz * n + j, world.seed ^ 0x9ea55);
      const lx = (i + (h & 255) / 255) * S, lz = (j + ((h >>> 8) & 255) / 255) * S;
      const x = x0 + lx, z = z0 + lz;
      const roll = (h >>> 16) / 65536;
      const y = world.height(x, z);
      if (y < 1.2 || !open(world, x, z)) continue;
      world.surfaceAt(x, z, surf);
      const green = surf.g - Math.max(surf.r, surf.b);
      const h2 = hash2(h, i, 77), v = (h2 & 1023) / 1023, yaw = ((h2 >>> 10) & 1023) / 163;
      // Grey stone and pale snow say how bare the ground is; blendCover has already mixed them into the colour.
      const grassy = green > 0.012 && y < COVER.grassTop;
      const patch = grassy ? patchDensity(x, z, world.seed) : 0;
      if (roll < 0.012 || (!grassy && y > 4 && roll < 0.05)) {
        out.push(lx, y - 0.12, lz, yaw, 0.18 + 0.75 * v ** 3, CoverKind.Rock, 0.42, 0.4, 0.37);
      } else if (grassy && roll < 0.012 + 0.06 * patch * (0.4 + surf.trees)) {
        out.push(lx, y - 0.1, lz, yaw, 0.7 + 0.8 * v, CoverKind.Bush, 0.33 + 0.08 * v, 0.41 + 0.06 * v, 0.2);
      } else if (grassy && roll < Math.min(0.98, 0.32 + patch * 1.12)) {
        out.push(lx, y - 0.06, lz, yaw, 0.28 + 0.44 * v + 0.38 * patch, CoverKind.Grass, surf.r, surf.g, surf.b);
      }
    }
  }
  return new Float32Array(out);
}

/** Wild ground: clear of roads, towns, bases and yards. */
function open(world: World, x: number, z: number): boolean {
  const road = world.roadAt(x, z);
  if (road && road.d < road.road!.halfWidth + 2.5) return false;
  if (world.density(x, z) > 0.02) return false;
  const c = world.compoundAt(x, z);
  if (c && Math.hypot(x - c.x, z - c.z) < c.half * 1.5 + 6) return false;
  const s = world.supplyAt(x, z);
  if (s && Math.hypot(x - s.x, z - s.z) < 70) return false;
  const a = world.runwayAt(x, z);
  if (a && airfieldOutside(a, x, z) < 40) return false;
  for (const b of world.arena?.bases ?? []) if (Math.hypot(x - b.x, z - b.z) < 160) return false;
  const g = world.garageAt(x, z);
  return !(g && Math.hypot(x - g.x, z - g.z) < 60);
}
