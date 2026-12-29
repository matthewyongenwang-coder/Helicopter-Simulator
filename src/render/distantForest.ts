import * as THREE from 'three';
import { PROPS } from '../data/world';
import { TREE_STRIDE } from '../world/forest';
import type { Engine } from './engine';
import { nukeProof, Warp, NUKE_FX } from './nukeWarp';

// A block can straddle an extra row and column of jittered sample points.
const SIDE = PROPS.forestCell;
const BLOCK_ROOM = (Math.ceil(SIDE / PROPS.farTreeSpacing) + 1) ** 2;
const R = PROPS.farTreeRadius, INNER = PROPS.treeRadius * 0.8;
// Bound even a completely wooded view by the enclosing square, plus edge blocks.
const ROOM = (Math.ceil((2 * R + 4 * SIDE) / PROPS.farTreeSpacing) + 2) ** 2;

class Grove {
  readonly bounds = new THREE.Box3();
  readonly trees = new Int16Array(BLOCK_ROOM * 4);
  count = 0;
  x = 0;
  z = 0;
}

/** Bake skylight and the shade cast by overlapping boughs into two cutouts once.
 * RGB is sRGB. Preserve colour outside the silhouette for minification. */
export function crownSheet(): THREE.DataTexture {
  const w = 128, h = 128;
  const pixels = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    const y = (j + 0.5) / h;
    for (let i = 0; i < w; i++) {
      const fir = i >= w / 2, x = ((i % 64) + 0.5) / 32 - 1;
      const twig = Math.sin(i * 47 + j * 23) * Math.cos(i * 17 - j * 9);
      const tier = (y * 7 + 0.12 * Math.sin(8 * x)) % 1;
      const radius = fir ? (1 - y) * (0.99 - 0.31 * tier) :
        Math.sqrt(Math.max(0, 1 - ((y - 0.59) / 0.38) ** 2)) * (0.82 + 0.065 * Math.cos(y * 35 + x * 4));
      const leaf = y > (fir ? 0.13 : 0.21) && Math.abs(x) < radius + twig * 0.07;
      const trunk = y < 0.43 && Math.abs(x) < 0.042;
      const sky = 0.67 + 0.55 * y + 0.14 * twig + (fir ? 0.17 * (1 - tier) : 0.12 * Math.cos(x * 3.7));
      const k = (j * w + i) * 4;
      pixels[k] = trunk && !leaf ? 58 : (fir ? 53 : 78) * sky;
      pixels[k + 1] = trunk && !leaf ? 43 : (fir ? 76 : 99) * sky;
      pixels[k + 2] = trunk && !leaf ? 31 : (fir ? 47 : 59) * sky;
      pixels[k + 3] = leaf || trunk ? 255 : 0;
    }
  }
  const t = new THREE.DataTexture(pixels, w, h);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.needsUpdate = true;
  return t;
}

function impostorMaterial(engine: Engine, eye: THREE.IUniform<THREE.Vector3>) {
  const mat = new THREE.MeshBasicMaterial({ map: crownSheet(), alphaTest: 0.31, side: THREE.DoubleSide });
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { uEye: eye, uDay: engine.daylight, uSunTint: engine.sunColor });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 grove;
        uniform vec3 uEye;
        uniform float uDay;
        uniform vec3 uSunTint;
        varying vec3 vLight;`)
      .replace('#include <begin_vertex>', `
        vec3 base = grove.xyz * vec3(0.25, 0.125, 0.25);
        float fir = step(grove.w, 0.0);
        float d = distance(base.xz, uEye.xz);
        float size = abs(grove.w) / 16384.0
            * smoothstep(${INNER.toFixed(1)}, ${PROPS.treeRadius.toFixed(1)}, d)
            * (1.0 - smoothstep(${(R * 0.8).toFixed(1)}, ${R.toFixed(1)}, d));
        vMapUv.x = (uv.x + fir) * 0.5;
        vLight = (vec3(0.065 + 0.56 * uDay) + 0.47 * uSunTint) * (0.76 + 0.36 * fract(abs(grove.w) * 0.073));
        // Tilt toward the viewer when seen from above, keeping the root planted.
        vec3 right = vec3(viewMatrix[0].x, viewMatrix[1].x, viewMatrix[2].x);
        vec3 up = vec3(viewMatrix[0].y, viewMatrix[1].y, viewMatrix[2].y);
        float aerial = smoothstep(0.32, 0.93, abs(viewMatrix[1].z));
        vec3 transformed = base + size * (right * position.x * mix(9.4, 7.2, fir)
          + mix(vec3(0., 1., 0.), up, aerial) * uv.y * mix(12.0 + fir * 3.0, 7.0, aerial));
        #undef NUKE_ROOT
        #define NUKE_ROOT(w) base
      `);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLight;')
      .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb *= vLight;');
  };
  return nukeProof(mat, Warp.Topple);
}

/** Only the decorative population beyond lock range. The physical forest stays intact. */
export class DistantForest {
  private groves = new Set<Grove>();
  private free: Grove[] = [];
  private visible: Grove[] = [];
  private readonly frustum = new THREE.Frustum();
  private readonly pv = new THREE.Matrix4();
  private readonly box = new THREE.Box3();
  private readonly data = new THREE.InstancedBufferAttribute(new Int16Array(ROOM * 4), 4).setUsage(THREE.DynamicDrawUsage);
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshBasicMaterial>;
  private dirty = true;
  readonly stats = { trees: 0, blocks: 0, occluded: 0 };

  constructor(private engine: Engine, eye: THREE.IUniform<THREE.Vector3>,
    private occluded: (bounds: THREE.Box3) => boolean) {
    const plane = new THREE.PlaneGeometry();
    this.geo.setAttribute('position', plane.attributes.position);
    this.geo.setAttribute('uv', plane.attributes.uv);
    this.geo.setAttribute('grove', this.data);
    this.geo.setIndex(plane.index);
    this.geo.instanceCount = 0;
    this.mesh = new THREE.Mesh(this.geo, impostorMaterial(engine, eye));
    this.mesh.frustumCulled = false; // Individual groves are tested below.
    this.mesh.matrixAutoUpdate = false;
    engine.scene.add(this.mesh);
    engine.onRebase(() => { this.dirty = true; });
  }

  add(x0: number, z0: number, trees: Float32Array): () => void {
    const blocks = new Map<number, Grove>();
    for (let i = 0; i < trees.length; i += TREE_STRIDE) {
      const x = trees[i], y = trees[i + 1], z = trees[i + 2];
      const bx = Math.floor(x / SIDE), bz = Math.floor(z / SIDE), key = bx + 8 * bz;
      let g = blocks.get(key);
      if (!g) {
        g = this.free.pop() ?? new Grove();
        g.count = 0;
        g.x = x0 + bx * SIDE;
        g.z = z0 + bz * SIDE;
        g.bounds.makeEmpty();
        blocks.set(key, g);
        this.groves.add(g);
      }
      const j = 4 * g.count++;
      g.trees[j] = Math.round((x - bx * SIDE) * 4);
      g.trees[j + 1] = Math.round(y * 8);
      g.trees[j + 2] = Math.round((z - bz * SIDE) * 4);
      g.trees[j + 3] = Math.round(trees[i + 3] * 16384) * (trees[i + 4] ? -1 : 1);
      g.bounds.min.set(Math.min(g.bounds.min.x, x0 + x - 24), Math.min(g.bounds.min.y, y - 24), Math.min(g.bounds.min.z, z0 + z - 24));
      g.bounds.max.set(Math.max(g.bounds.max.x, x0 + x + 24), Math.max(g.bounds.max.y, y + 24), Math.max(g.bounds.max.z, z0 + z + 24));
    }
    return () => {
      for (const g of blocks.values()) {
        this.groves.delete(g);
        if (this.free.length < 128) this.free.push(g);
      }
      this.dirty = true;
    };
  }

  update(): void {
    const { camera: cam, origin } = this.engine;
    const x = cam.position.x + origin.x, z = cam.position.z + origin.z;
    this.frustum.setFromProjectionMatrix(this.pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, cam.reversedDepth);
    let n = 0;
    this.stats.occluded = 0;
    const warped = NUKE_FX.zeros.some(zone => zone.z > 0);
    for (const g of this.groves) {
      const { min, max } = g.bounds;
      const dx = Math.max(0, min.x - x, x - max.x), dz = Math.max(0, min.z - z, z - max.z);
      if (dx * dx + dz * dz > R * R) continue;
      const fx = Math.max(x - min.x, max.x - x), fz = Math.max(z - min.z, max.z - z);
      if (fx * fx + fz * fz < INNER * INNER) continue;
      this.box.min.set(min.x - origin.x, min.y, min.z - origin.z);
      this.box.max.set(max.x - origin.x, max.y, max.z - origin.z);
      if (!this.frustum.intersectsBox(this.box)) continue;
      if (!warped && this.occluded(g.bounds)) { this.stats.occluded++; continue; }
      if (this.visible[n] !== g) this.dirty = true;
      this.visible[n++] = g;
    }
    if (n === this.visible.length && !this.dirty) return;
    this.dirty = false;
    this.visible.length = this.stats.blocks = n;
    const a = this.data.array;
    let k = 0;
    for (const g of this.visible) {
      const dx = (g.x - origin.x) * 4, dz = (g.z - origin.z) * 4;
      for (let j = 0; j < g.count * 4; j += 4) {
        a[k++] = g.trees[j] + dx;
        a[k++] = g.trees[j + 1];
        a[k++] = g.trees[j + 2] + dz;
        a[k++] = g.trees[j + 3];
      }
    }
    this.geo.instanceCount = this.stats.trees = k / 4;
    this.mesh.visible = k > 0;
    this.data.clearUpdateRanges();
    if (k) {
      this.data.addUpdateRange(0, k);
      this.data.needsUpdate = true;
    }
  }

  dispose(): void {
    this.engine.scene.remove(this.mesh);
    this.geo.dispose();
    this.mesh.material.map?.dispose();
    this.mesh.material.dispose();
    this.groves.clear();
    this.visible.length = this.free.length = 0;
  }
}
