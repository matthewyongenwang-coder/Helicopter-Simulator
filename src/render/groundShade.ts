import * as THREE from 'three';

// One metre per texel. The border fades out before the map shifts by a whole 64 m.
const SIZE = 768;
const HALF = SIZE / 2;

/** Contact shade under buildings and tree crowns, shared by all terrain tiles.
 * A single R8 lookup, even on low quality with the sun shadows turned off.
 * Only rebuild when the camera crosses a grid line or local scenery changes. */
export class GroundShade {
  private data = new Uint8Array(SIZE * SIZE);
  readonly texture = new THREE.DataTexture(this.data, SIZE, SIZE, THREE.RedFormat);
  readonly corner = new THREE.Vector2();
  private left = Infinity;
  private top = Infinity;
  dirty = true;

  constructor() {
    this.texture.magFilter = this.texture.minFilter = THREE.LinearFilter;
  }

  intersects(x: number, z: number, width: number): boolean {
    return x + width >= this.left && x <= this.left + SIZE && z + width >= this.top && z <= this.top + SIZE;
  }

  update(x: number, z: number, origin: { x: number; z: number }, draw: () => void): void {
    const left = Math.round(x / 64) * 64 - HALF, top = Math.round(z / 64) * 64 - HALF;
    this.corner.set(left - origin.x, top - origin.z);
    if (!this.dirty && left === this.left && top === this.top) return;
    this.left = left;
    this.top = top;
    this.dirty = false;
    this.data.fill(0);
    draw();
    this.texture.needsUpdate = true;
  }

  tree(x: number, z: number, scale: number): void {
    x -= this.left;
    z -= this.top;
    const r = scale * 5, inv = 1 / (r * r);
    for (let j = Math.max(0, Math.floor(z - r)); j < Math.min(SIZE, z + r); j++) {
      const dy = j + 0.5 - z;
      for (let i = Math.max(0, Math.floor(x - r)); i < Math.min(SIZE, x + r); i++) {
        const dx = i + 0.5 - x;
        const shade = 1 - (dx * dx + dy * dy) * inv;
        if (shade > 0) this.data[j * SIZE + i] = Math.max(this.data[j * SIZE + i], 174 * shade * shade);
      }
    }
  }

  building(x0: number, z0: number, matrix: THREE.Matrix4): void {
    const m = matrix.elements;
    const x = x0 + m[12] - this.left, z = z0 + m[14] - this.top;
    const rx = (Math.abs(m[0]) + Math.abs(m[8])) * 0.5 + 6;
    const rz = (Math.abs(m[2]) + Math.abs(m[10])) * 0.5 + 6;
    if (x + rx < 0 || x - rx >= SIZE || z + rz < 0 || z - rz >= SIZE) return;
    const width = Math.hypot(m[0], m[2]), depth = Math.hypot(m[8], m[10]);
    const c = m[0] / width, s = m[2] / width;
    for (let j = Math.max(0, Math.floor(z - rz)); j < Math.min(SIZE, z + rz); j++) {
      const dy = j + 0.5 - z;
      for (let i = Math.max(0, Math.floor(x - rx)); i < Math.min(SIZE, x + rx); i++) {
        const dx = i + 0.5 - x;
        const u = Math.max(0, Math.abs(c * dx + s * dy) - width * 0.5);
        const v = Math.max(0, Math.abs(c * dy - s * dx) - depth * 0.5);
        const shade = Math.max(0, 1 - Math.sqrt(u * u + v * v) / 6);
        this.data[j * SIZE + i] = Math.max(this.data[j * SIZE + i], 207 * shade * shade);
      }
    }
  }
}

export const GROUND_SHADE_GLSL = /* glsl */ `
uniform sampler2D uGroundShade;
uniform vec2 uShadeCorner;
float contactShade(vec2 xz) {
  vec2 uv = (xz - uShadeCorner) / ${SIZE.toFixed(1)};
  float edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5));
  return texture2D(uGroundShade, uv).r * (1.0 - smoothstep(0.31, 0.49, edge));
}`;
