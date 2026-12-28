import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GRAPHICS } from '../../src/data/graphics';
import type { Engine } from '../../src/render/engine';
import { groundDetail, volumeNoise } from '../../src/render/noise';
import { Sky } from '../../src/render/sky';

describe('ground lighting', () => {
  it('shares a filtered linear detail map with valid normals and varied roughness and occlusion', () => {
    const map = groundDetail();
    expect(groundDetail()).toBe(map);
    expect(map.wrapS).toBe(THREE.RepeatWrapping);
    expect(map.wrapT).toBe(THREE.RepeatWrapping);
    expect(map.colorSpace).toBe(THREE.NoColorSpace);
    expect(map.generateMipmaps).toBe(true);
    const data = map.image.data as Uint8Array;
    let maxSlope = 0, minRough = 255, maxRough = 0, minAO = 255, maxAO = 0;
    for (let i = 0; i < data.length; i += 4) {
      maxSlope = Math.max(maxSlope, Math.hypot(data[i] / 127.5 - 1, data[i + 1] / 127.5 - 1));
      minRough = Math.min(minRough, data[i + 2]);
      maxRough = Math.max(maxRough, data[i + 2]);
      minAO = Math.min(minAO, data[i + 3]);
      maxAO = Math.max(maxAO, data[i + 3]);
    }
    expect(maxSlope).toBeGreaterThan(0.1);
    expect(maxSlope).toBeLessThan(1);
    expect(maxRough - minRough).toBeGreaterThan(40);
    expect(maxAO - minAO).toBeGreaterThan(40);
    expect(volumeNoise()).toBe(volumeNoise());
  });

  it.each([GRAPHICS.medium, GRAPHICS.high])('fits two cascades on $label and caps their reach at altitude', quality => {
    const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.35, 60000);
    const engine = { camera, scene: new THREE.Scene(), quality,
      sunDir: { value: new THREE.Vector3() }, sunColor: { value: new THREE.Color() } } as Engine;
    const sky = new Sky(engine);
    sky.update(2);
    const shadow = sky.sun.shadow;
    expect(shadow.camera.far).toBe(quality.shadowNear);
    sky.sun.updateMatrixWorld();
    shadow.updateMatrices(sky.sun, camera);
    expect(shadow.getCamera(0).right).toBeLessThan(shadow.getCamera(1).right);
    expect(shadow.getMatrix(0).equals(shadow.getMatrix(1))).toBe(false);
    sky.update(5000);
    expect(shadow.camera.far).toBe(quality.shadowFar);
  });
});
