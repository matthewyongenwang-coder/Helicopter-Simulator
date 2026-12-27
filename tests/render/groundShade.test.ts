import { describe, expect, it } from 'vitest';
import { Matrix4 } from 'three';
import { GroundShade } from '../../src/render/groundShade';

describe('ground contact shade', () => {
  it('follows a rotated building and clears it when removed', () => {
    const shade = new GroundShade();
    const m = new Matrix4().makeRotationY(Math.PI / 2).multiply(new Matrix4().makeScale(40, 6, 8));
    m.setPosition(20, 0, 30);
    shade.update(0, 0, { x: 0, z: 0 }, () => shade.building(-20, -30, m));
    const { width, data } = shade.texture.image;
    if (!data) throw new Error('Missing contact shade data');
    const at = (x: number, z: number) => data[(z - shade.corner.y) * width + x - shade.corner.x];
    expect(at(0, 16)).toBeGreaterThan(0);
    expect(at(16, 0)).toBe(0);
    expect(at(4, 0)).toBeGreaterThan(at(7, 0));
    shade.dirty = true;
    shade.update(0, 0, { x: 0, z: 0 }, () => {});
    expect(at(0, 16)).toBe(0);
    shade.texture.dispose();
  });

  it('keeps shade fixed in world space across rebases and skips unnecessary uploads', () => {
    const shade = new GroundShade();
    const draw = () => shade.tree(-510, 127, 1);
    shade.update(-510, 127, { x: 0, z: 0 }, draw);
    const corner = shade.corner.clone(), version = shade.texture.version;
    expect(shade.texture.image.data?.some((x) => x > 0)).toBe(true);
    shade.update(-516, 128, { x: -512, z: 128 }, draw);
    expect(shade.corner.x).toBe(corner.x + 512);
    expect(shade.corner.y).toBe(corner.y - 128);
    expect(shade.texture.version).toBe(version);
    shade.update(768, 140, { x: 768, z: 128 }, draw);
    expect(shade.texture.version).toBeGreaterThan(version);
    expect(shade.texture.image.data?.every((x) => x === 0)).toBe(true);
    shade.texture.dispose();
  });
});
