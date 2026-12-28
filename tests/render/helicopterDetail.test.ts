import { expect, it } from 'vitest';
import * as THREE from 'three';
import { AIRCRAFT_VISUAL } from '../../src/data/aircraftVisual';
import { addFlightDeck } from '../../src/render/heliAirframe';
import { PartBatch, stationAt } from '../../src/render/heliDetail';

const helicopters = Object.entries(AIRCRAFT_VISUAL).filter(([, spec]) => spec.glassParts.length > 0);

it.each(helicopters)('%s has outward facing glass clear of the fuselage', (id, spec) => {
  const batch = new PartBatch(), shell = new THREE.Group();
  const finish = () => new THREE.MeshBasicMaterial();
  const materials = { paint: finish(), glass: finish(), metal: finish(), rubber: finish(), dark: finish(), soot: finish() };
  addFlightDeck(id, spec, batch, shell, materials);
  const meshes = batch.flush();
  // Additional trim should reuse a material batch even with two stations.
  expect(meshes.length).toBeLessThanOrEqual(Object.keys(materials).length);
  const windows = shell.children.filter(m => m instanceof THREE.Mesh && m.material === materials.glass);
  expect(windows).toHaveLength(1);
  const { position, normal } = (windows[0] as THREE.Mesh).geometry.attributes;
  let minDistance = Infinity, minFacing = Infinity;
  let left = 0, right = 0;
  for (let i = 0; i < position.count; i++) {
    const { w, y, h, p } = stationAt(spec.fuselage, position.getZ(i));
    const x = position.getX(i), dy = position.getY(i) - y;
    const distance = Math.abs(x / w) ** p + Math.abs(dy / h) ** p;
    minDistance = Math.min(minDistance, distance);
    minFacing = Math.min(minFacing, normal.getX(i) * x + normal.getY(i) * dy);
    if (x < 0) left++;
    if (x > 0) right++;
  }
  expect(left).toBeGreaterThan(0);
  expect(right).toBe(left);
  expect(minDistance).toBeGreaterThan(1);
  expect(minFacing).toBeGreaterThan(0);
  for (const mesh of meshes) mesh.dispose();
  for (const material of Object.values(materials)) material.dispose();
});
