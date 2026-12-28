import { expect, it } from 'vitest';
import * as THREE from 'three';
import { isWindow, B52_FUSELAGE } from '../../src/render/b52Model';
import { stationAt } from '../../src/render/heliDetail';
import { inlet, propellerBlade } from '../../src/render/jetHardware';
import { flightStrip } from '../../src/render/jetPanel';
import { Kit } from '../../src/render/vehicleModels';
import type { InteriorFeed } from '../../src/render/vehicleInteriors';

it('leaves a clear forward sight line through the B-52 windscreen', () => {
  for (const x of [-0.55, 0.55]) {
    let z = -18.55;
    while (z > -23) {
      const { w, h, y, p } = stationAt(B52_FUSELAGE, z);
      if (Math.abs(x / w) ** p + Math.abs((1.36 - y) / h) ** p >= 1) break;
      z -= 0.005;
    }
    expect(isWindow(x, 1.36, z)).toBe(true);
    expect(isWindow(0, 1.36, z)).toBe(false);
  }
});

it('keeps the mirrored side intakes symmetric and batches them by finish', () => {
  const kit = new Kit(), group = new THREE.Group();
  const m = { dark: new THREE.MeshBasicMaterial(), metal: new THREE.MeshBasicMaterial(),
    paint: new THREE.MeshBasicMaterial(), soot: new THREE.MeshBasicMaterial() };
  for (const side of [-1, 1]) inlet(kit, group, m, 'caret', side * 1.4, 0, 0);
  const parts = kit.batch.flush();
  expect(parts.length).toBe(4);
  for (const g of parts) {
    g.computeBoundingBox();
    expect(g.boundingBox!.min.x).toBeCloseTo(-g.boundingBox!.max.x);
    expect(g.attributes.normal.array.every(Number.isFinite)).toBe(true);
    g.dispose();
  }
  Object.values(m).forEach(mat => mat.dispose());
});

it('keeps each propeller blade inside its hub radius with room for the painted tip', () => {
  const blade = propellerBlade(2.05);
  blade.computeBoundingBox();
  expect(blade.boundingBox!.min.y).toBeCloseTo(0.3);
  expect(blade.boundingBox!.max.y).toBeCloseTo(2.05 - 0.13);
  blade.dispose();
});

it('wraps north and renders live Mach, G and fuel without touching flight data', () => {
  const output: string[] = [];
  const ctx: Partial<CanvasRenderingContext2D> = { fillText(label: string) { output.push(label); }, fillRect() {} };
  for (const [heading, expected] of [[-0.25, '000'], [-90, '270'], [45, '045']] as const) {
    output.length = 0;
    flightStrip(ctx as CanvasRenderingContext2D, { tel: Object.freeze({ heading: heading * Math.PI / 180, gLoad: 1.24, fuelFraction: 0.58 }),
      veh: Object.freeze({ mach: 0.763 }) } as InteriorFeed);
    expect(output).toEqual(['HDG', expected, 'MACH', '0.76', 'G', '1.2', 'FUEL %', '58']);
  }
});
