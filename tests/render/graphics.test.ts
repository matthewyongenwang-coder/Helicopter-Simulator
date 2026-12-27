import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AIRCRAFT_VISUAL } from '../../src/data/aircraftVisual';
import { tailSurface } from '../../src/render/heliDetail';
import { loft } from '../../src/render/heliModel';
import { Precipitation } from '../../src/render/precipitation';
import type { EffectsFrame } from '../../src/render/effects';
import type { Engine } from '../../src/render/engine';

describe('aircraft skin', () => {
  it('keeps the same normal on both sides of the UV seam', () => {
    const paint = new THREE.Color();
    const segments = 32;
    for (const v of Object.values(AIRCRAFT_VISUAL)) {
      const g = loft(v.fuselage, paint, paint, undefined, segments);
      const { position, normal, uv } = g.attributes;
      for (let i = 0; i < position.count; i += segments + 1) {
        for (const attr of [position, normal]) {
          const a = new THREE.Vector3().fromBufferAttribute(attr, i);
          const b = new THREE.Vector3().fromBufferAttribute(attr, i + segments);
          expect(a.distanceTo(b)).toBeLessThan(1e-5);
        }
        for (let j = i; j < i + segments; j++) expect(uv.getY(j + 1)).toBeGreaterThan(uv.getY(j));
      }
    }
  });

  it('sweeps the fin aft and preserves its specified height', () => {
    const g = tailSurface(2, 1, 0.14, 0.8, true);
    const p = g.attributes.position;
    const root = new THREE.Box3(), tip = new THREE.Box3();
    for (let i = 0; i < p.count; i++) {
      const point = new THREE.Vector3().fromBufferAttribute(p, i);
      (point.y > 0 ? tip : root).expandByPoint(point);
    }
    expect(tip.max.y - root.min.y).toBeCloseTo(2);
    expect(tip.getCenter(new THREE.Vector3()).z - root.getCenter(new THREE.Vector3()).z).toBeCloseTo(0.8);
  });
});

describe('GPU weather', () => {
  it('draws only active drops without streaming position buffers', () => {
    const engine = {
      scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), qualityName: 'medium',
      timeUniform: { value: 10 }, canvas: { height: 720 }, resolution: { scale: 1 },
    } as Engine;
    const fx = new Precipitation(engine);
    const f = { precip: 0.5, snow: false, dt: 1 / 60, windX: 1, windZ: 3,
      camVX: 0, camVY: 0, camVZ: -60, daylight: 1 } as EffectsFrame;
    fx.update(f);
    expect(fx.rain.geometry.drawRange.count).toBe(3600);
    expect(fx.rain.geometry.attributes.position).toBeUndefined();
    fx.update({ ...f, snow: true });
    expect(fx.snow.geometry.drawRange.count).toBe(1800);
    expect(fx.snow.geometry.attributes.position).toBeUndefined();
    expect(fx.rain.visible).toBe(false);
    fx.update({ ...f, precip: 0 });
    expect(fx.rain.visible || fx.snow.visible).toBe(false);
  });
});
