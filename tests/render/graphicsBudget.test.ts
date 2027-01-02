import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { drawingRatio, GRAPHICS, initialQuality, slowWindowsGpu } from '../../src/data/graphics';
import { DistantForest } from '../../src/render/distantForest';
import { DynamicResolution } from '../../src/render/dynamicResolution';
import type { Engine } from '../../src/render/engine';
import { exhaustTrim, Trim, trimUV } from '../../src/render/exhaustTrim';
import { broadleafTree, grassTuft } from '../../src/render/foliage';
import { PartBatch } from '../../src/render/heliDetail';
import { TerrainSystem } from '../../src/render/terrainSystem';
import { patchDensity } from '../../src/world/cover';

describe('device budgets', () => {
  it('starts conservatively on small devices, retaining Medium on unknown hardware', () => {
    expect(initialQuality(8, 2)).toBe('low');
    expect(initialQuality(4)).toBe('low');
    expect(initialQuality()).toBe('medium');
    expect(initialQuality(8, 8)).toBe('medium');
  });

  it('tells graphics built into a Windows processor from separate cards and Macs', () => {
    const d3d = (n: string) => `ANGLE (X, ${n} (0x00001234) Direct3D11 vs_5_0 ps_5_0, D3D11)`;
    for (const n of ['Intel(R) UHD Graphics 620', 'Intel(R) Iris(R) Xe Graphics', 'Intel(R) Arc(TM) Graphics', 'Intel(R) Arc(TM) 140V GPU (16GB)', 'AMD Radeon(TM) Graphics', 'AMD Radeon(TM) 780M Graphics', 'AMD Radeon(TM) Vega 8 Graphics', 'Microsoft Basic Render Driver']) expect(slowWindowsGpu(d3d(n)), n).toBe(true);
    for (const n of ['NVIDIA GeForce RTX 4060 Laptop GPU', 'NVIDIA GeForce GTX 1650', 'AMD Radeon RX 6600M', 'AMD Radeon RX 7800 XT', 'Intel(R) Arc(TM) A770 Graphics', 'Intel(R) Arc(TM) B580 Graphics']) expect(slowWindowsGpu(d3d(n)), n).toBe(false);
    for (const n of ['', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Pro, Unspecified Version)', 'ANGLE (Intel Inc., ANGLE Metal Renderer: Intel(R) Iris(TM) Plus Graphics, Unspecified Version)']) expect(slowWindowsGpu(n), n).toBe(false);
  });

  it('bounds drawing buffers and applies scaling only once', () => {
    for (const q of Object.values(GRAPHICS)) {
      const ratio = drawingRatio(q, 3840, 2160, 3, 1);
      expect(3840 * 2160 * ratio ** 2).toBeLessThanOrEqual(q.maxPixels + 1);
    }
    const s = GRAPHICS.low.renderScale, d = new DynamicResolution(s.start, s.min, s.max);
    for (let i = 0; i < 32; i++) d.frame(1 / 30);
    expect(d.scale).toBeLessThan(1);
    expect(drawingRatio(GRAPHICS.low, 960, 540, 2, d.scale)).toBe(d.scale);
    expect(drawingRatio(GRAPHICS.medium, 960, 540, 1, d.scale)).toBe(1);
  });
});

it('keeps the same trim rows through batching with one shared packed PBR map', () => {
  const maps = exhaustTrim();
  expect(exhaustTrim()).toBe(maps);
  expect(maps.aoMap).toBe(maps.roughnessMap);
  expect(maps.metalnessMap).toBe(maps.roughnessMap);
  const batch = new PartBatch(), group = new THREE.Group(), mat = new THREE.MeshStandardMaterial(maps);
  for (const row of [Trim.Nozzle, Trim.Lip, Trim.Vane, Trim.Cone]) {
    batch.add(trimUV(new THREE.PlaneGeometry(), row), mat, group);
  }
  const parts = batch.flush();
  expect(parts.length).toBe(1);
  const uv = parts[0].attributes.uv;
  for (let i = 0; i < uv.count; i++) expect(Math.floor(uv.getY(i) * 4)).toBe(Math.floor(i / 6));
});

it('scatters repeatable patches across negative coordinates and packs foliage attributes', () => {
  expect(patchDensity(-11.00001, 32, 9)).toBeCloseTo(patchDensity(-10.99999, 32, 9), 4);
  expect(patchDensity(24, 20, 9)).not.toBe(patchDensity(24, 20, 10));
  for (const g of [broadleafTree(0, 0), grassTuft()]) {
    const { normal, uv, leaf } = g.attributes;
    expect(normal.array).toBeInstanceOf(Int8Array);
    expect(uv.array).toBeInstanceOf(Uint16Array);
    expect(leaf.array).toBeInstanceOf(Uint8Array);
    const v = new THREE.Vector3();
    let worst = 0;
    for (let i = 0; i < normal.count; i++) worst = Math.max(worst, Math.abs(v.fromBufferAttribute(normal, i).length() - 1));
    expect(worst).toBeLessThan(0.009);
  }
});

it('batches both tree species, culls offscreen and occluded blocks, and restores them after a rebase', () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1, 1, 10000);
  const origin = { x: 0, z: 0 };
  let rebase = () => {}, hidden = false;
  const e = { scene, camera, origin, onRebase(fn: () => void) { rebase = fn; } } as Engine;
  const forest = new DistantForest(e, { value: camera.position }, () => hidden);
  const trees = new Float32Array([0, 80, 1, 1, 0, 1, 2, 1, 77, 2, 1.25, 1, 3, 4]);
  const remove = forest.add(0, -2048, trees);
  forest.add(0, 2048, trees);
  forest.add(0, -512, trees);
  forest.update();
  expect(scene.children).toHaveLength(1);
  expect(forest.stats).toEqual({ blocks: 1, trees: 2, occluded: 0 });
  const geo = (scene.children[0] as THREE.Mesh).geometry;
  const a = geo.getAttribute('grove') as THREE.InstancedBufferAttribute;
  expect(a.array.byteLength / a.count).toBe(8);
  expect(a.getW(0)).toBeGreaterThan(0);
  expect(a.getW(1)).toBeLessThan(0);
  const version = a.version;
  forest.update();
  expect(a.version).toBe(version);
  origin.x = 512;
  camera.position.x = -512;
  camera.updateMatrixWorld();
  rebase();
  forest.update();
  expect(a.getX(0) / 4).toBe(-512);
  hidden = true;
  forest.update();
  expect(forest.stats).toEqual({ blocks: 0, trees: 0, occluded: 1 });
  hidden = false;
  remove();
  forest.update();
  expect(forest.stats.trees).toBe(0);
  forest.add(0, -2048, trees.subarray(0, 7));
  forest.update();
  expect(forest.stats.trees).toBe(1);
  forest.dispose();
  expect(scene.children).toHaveLength(0);
});

it('responds to sustained overload even below eight fps but ignores isolated stalls', () => {
  const d = new DynamicResolution(1, 0.6, 1);
  for (let i = 0; i < 20; i++) { d.frame(0.2); d.frame(0.016); }
  expect(d.scale).toBe(1);
  for (let i = 0; i < 10; i++) d.frame(0.2);
  expect(d.scale).toBeLessThan(1);
});

it('requires a solid drawn terrain tile above the entire line-of-sight cross section', () => {
  const material = new THREE.MeshBasicMaterial();
  const ridge = { shown: true, minY: 85, size: 256, x0: 0, z0: 0, mesh: { material } };
  const terrain = Object.assign(Object.create(TerrainSystem.prototype), {
    roots: new Map([['0,0', ridge]]), rootSize: 256, cam: new THREE.Vector3(0, 80, 0), material,
  });
  const bounds = new THREE.Box3(new THREE.Vector3(930, 0, 80), new THREE.Vector3(1060, 60, 130));
  expect(terrain.hides(bounds)).toBe(true);
  bounds.max.y = 140;
  expect(terrain.hides(bounds)).toBe(false);
  bounds.max.y = 60;
  ridge.shown = false;
  expect(terrain.hides(bounds)).toBe(false);
  ridge.shown = true;
  ridge.mesh.material = new THREE.MeshBasicMaterial();
  expect(terrain.hides(bounds)).toBe(false);
});
