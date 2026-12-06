import * as THREE from 'three';
import { TERRAIN_LOD } from '../data/graphics';
import { terrainIndices } from '../world/meshgen';
import type { JobHandle, WorkerPool } from '../world/workerPool';
import type { Engine } from './engine';
import { CLOUD_GLSL } from './clouds';
import { DEFORM_MASK, DeformTiles } from './deformTiles';
import type { CraterField } from '../world/craters';
import { Water } from './water';

const enum State {
  None,
  Pending,
  Ready,
}

interface Node {
  level: number;
  x0: number;
  z0: number;
  size: number;
  children: Node[] | null;
  mesh: THREE.Mesh | null;
  state: State;
  job: JobHandle | null;
  minY: number;
  maxY: number;
  shown: boolean;
}

/** GLSL injected into the terrain material: sRGB vertex colours and world-anchored detail. */
const DETAIL_GLSL = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}
`;

/**
 * Streaming terrain: a quadtree of LOD nodes around the camera. Meshes are
 * generated in workers. A node is only replaced by its children once all four
 * are ready, so there are never holes, and skirts hide the seams between levels.
 */
export class TerrainSystem {
  readonly group = new THREE.Group();
  readonly material: THREE.MeshLambertMaterial;
  private roots = new Map<string, Node>();
  private index: THREE.BufferAttribute;
  private cells: number;
  private rootSize: number;
  private cam = new THREE.Vector3();
  /** `lag`: how overdue the most overdue LOD split is this frame (1 = on time, Infinity = none waiting). */
  stats = { nodes: 0, shown: 0, triangles: 0, generated: 0, lag: Infinity };

  /** Cloud-shadow strength on the ground (0 none … 1 full), set by the weather each frame. */
  readonly cloudShadow = { value: 0 };
  /** Finely meshed patches of dug ground, drawn in place of the terrain there. */
  readonly deform: DeformTiles;

  constructor(private engine: Engine, private pool: WorkerPool, craters: CraterField, cloudUniforms?: Record<string, THREE.IUniform>, sunDir?: THREE.IUniform) {
    this.cells = engine.quality.terrainCells;
    this.rootSize = TERRAIN_LOD.leafSize * 2 ** TERRAIN_LOD.levels;
    this.index = new THREE.BufferAttribute(terrainIndices(this.cells), 1);
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    const originUniform = engine.originUniform;
    const maskUniforms = { uDeformMask: { value: null as THREE.Texture | null }, uDeformCorner: { value: new THREE.Vector2(1e9, 1e9) } };
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uOffset = originUniform;
      Object.assign(shader.uniforms, maskUniforms);
      shader.uniforms.uDeep = { value: Water.DEEP };
      const shadows = !!cloudUniforms && !!sunDir;
      if (shadows) Object.assign(shader.uniforms, cloudUniforms, { uSunDir: sunDir, uCloudShadow: this.cloudShadow });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform vec2 uOffset;\nvarying vec2 vDetail;\nvarying float vHeight;\nvarying vec2 vLocalXZ;\nvarying vec3 vWorldN;')
        .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb = pow(vColor.rgb, vec3(2.2));')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\nvLocalXZ = (modelMatrix * vec4(transformed, 1.0)).xz;\nvDetail = vLocalXZ + uOffset;\nvHeight = transformed.y;\nvWorldN = objectNormal;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform vec3 uDeep;\nuniform sampler2D uDeformMask;\nuniform vec2 uDeformCorner;\nvarying vec2 vDetail;\nvarying float vHeight;\nvarying vec2 vLocalXZ;\nvarying vec3 vWorldN;\n' + DETAIL_GLSL +
            (shadows ? '#define CLOUD_SHADOWS 1\nuniform vec3 uSunDir;\nuniform float uCloudShadow;\n' + CLOUD_GLSL : ''),
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
          #ifndef DEFORM_TILE
          {
            // Dug ground is drawn by its own finer patch: leave a hole for it.
            vec2 dt = (vLocalXZ - uDeformCorner) / ${DEFORM_MASK.tile.toFixed(1)};
            if (all(greaterThanEqual(dt, vec2(0.0))) && all(lessThan(dt, vec2(${DEFORM_MASK.size.toFixed(1)})))) {
              if (texelFetch(uDeformMask, ivec2(dt), 0).r > 0.5) discard;
            }
          }
          #endif`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          // Rock and snow cover, decided per pixel from the vertex cover code (alpha:
          // 0 ground, 0.5 rock, 1 snow), the true slope and world-anchored noise, so their
          // edges are crisp and ragged at any distance instead of smeared between vertices.
          float coverRock = 0.0, coverSnow = 0.0, snowDepth = 0.0;
          float strata = 0.0;
          vec3 rockCol = vec3(0.0);
          {
            float dist = length(vViewPosition);
            float code = vColor.a;
            diffuseColor.a = 1.0;
            vec3 wn = normalize(vWorldN);
            float steep = 1.0 - wn.y;
            float near = 1.0 - smoothstep(150.0, 900.0, dist);
            float blot = vnoise(vDetail * 0.011) * 0.6 + vnoise(vDetail * 0.043 + 7.0) * 0.4;
            float speck = (vnoise(vDetail * 0.21 + 3.0) - 0.5) * near;
            float rockV = clamp(code * 2.0, 0.0, 1.0);
            // Steep faces show rock even where the coarse cover says grass; gentle ledges keep soil.
            float rockF = rockV + smoothstep(0.24, 0.42, steep) * 0.45 - smoothstep(0.1, 0.0, steep) * 0.3 + (blot - 0.5) * 0.55 + speck * 0.3;
            float aw = max(0.06, fwidth(rockF) * 1.2);
            coverRock = smoothstep(0.5 - aw, 0.5 + aw, rockF) * step(0.5, vHeight);
            // Snow settles on what is flat enough to hold it; cliffs stay bare.
            float snowV = clamp(code * 2.0 - 1.0, 0.0, 1.0);
            float hold = smoothstep(0.42, 0.2, steep + (blot - 0.5) * 0.12);
            float snowF = snowV * (0.35 + 0.9 * hold) + (vnoise(vDetail * 0.018 + 19.0) - 0.5) * 0.5 + speck * 0.25;
            float sw = max(0.07, fwidth(snowF) * 1.2);
            coverSnow = smoothstep(0.5 - sw, 0.5 + sw, snowF);
            // Thin, wind-scoured snow at the edges lets the rock show through.
            snowDepth = smoothstep(0.5, 0.85, snowF);

            // Layered rock: bands that follow the height, warped and tilted by region,
            // with triplanar grain so cliff faces are not stretched.
            float warp = vnoise(vDetail * 0.0035) * 90.0 + vnoise(vDetail * 0.017 + 5.0) * 22.0 + vnoise(vDetail * 0.07 + 9.0) * 5.0;
            float hy = vHeight + warp + dot(vDetail, vec2(0.035, -0.02));
            // Bands too thin for the pixel fade to grey rather than shimmer.
            float fy = fwidth(hy);
            strata = mix(vnoise(vec2(hy * 0.085, 1.7)), 0.5, smoothstep(0.25, 0.6, fy * 0.085)) * 0.65 +
              mix(vnoise(vec2(hy * 0.33, 8.3)), 0.5, smoothstep(0.25, 0.6, fy * 0.33)) * 0.35;
            vec3 bw = pow(abs(wn), vec3(3.0));
            bw /= bw.x + bw.y + bw.z;
            vec3 wp = vec3(vDetail.x, vHeight, vDetail.y);
            float grain = (vnoise(wp.zy * 0.3) * bw.x + vnoise(wp.xz * 0.3) * bw.y + vnoise(wp.xy * 0.3) * bw.z);
            float grainB = (vnoise(wp.zy * 0.06 + 4.0) * bw.x + vnoise(wp.xz * 0.06 + 4.0) * bw.y + vnoise(wp.xy * 0.06 + 4.0) * bw.z);
            // Each range has its own stone: grey granite, warm sandstone, dark slate.
            float region = vnoise(vDetail * 0.00022 + 31.0);
            vec3 stoneA = mix(vec3(0.165, 0.15, 0.13), vec3(0.2, 0.15, 0.105), smoothstep(0.45, 0.8, region));
            stoneA = mix(vec3(0.1, 0.1, 0.1), stoneA, smoothstep(0.08, 0.3, region));
            vec3 stoneB = stoneA * vec3(0.78, 0.76, 0.74);
            // Bands come and go: strong in some outcrops, faint or absent in others.
            float bedded = smoothstep(0.35, 0.75, vnoise(vDetail * 0.0024 + 13.0));
            strata = mix(0.5, strata, bedded);
            rockCol = mix(stoneB, stoneA, smoothstep(0.2, 0.8, strata));
            rockCol *= 0.78 + 0.32 * grainB + 0.2 * (grain - 0.5) * (1.0 - smoothstep(200.0, 1500.0, dist));
            // Lichen and dirt collect on the gentler ledges.
            float ledge = smoothstep(0.5, 0.15, steep);
            rockCol = mix(rockCol, vec3(0.085, 0.09, 0.055), ledge * 0.45 * smoothstep(0.4, 0.7, vnoise(vDetail * 0.09 + 2.0)));
            // Damp, darker rock just above the snow and in the gullies' shade.
            rockCol *= 1.0 - 0.18 * snowV;
          }
          {
            float dist = length(vViewPosition);
            float fine = (vnoise(vDetail * 0.42) - 0.5) * 0.2 * (1.0 - smoothstep(60.0, 420.0, dist));
            float mid = (vnoise(vDetail * 0.047) - 0.5) * 0.16 * (1.0 - smoothstep(600.0, 3500.0, dist));
            diffuseColor.rgb *= 1.0 + fine + mid;
            // Grass is never one green: drier and lusher swathes, and darker clumps within them.
            {
              vec3 c = diffuseColor.rgb;
              float grassy = smoothstep(0.004, 0.03, c.g - max(c.r, c.b));
              float swathe = vnoise(vDetail * 0.0017 + 11.0) * 0.65 + vnoise(vDetail * 0.0061 - 5.0) * 0.35;
              float clump = vnoise(vDetail * 0.021 + 3.0);
              vec3 tinted = c * mix(vec3(0.88, 1.0, 1.04), vec3(1.2, 1.04, 0.72), smoothstep(0.3, 0.75, swathe));
              tinted *= 0.86 + 0.26 * clump;
              float l = dot(tinted, vec3(0.2126, 0.7152, 0.0722));
              tinted = mix(vec3(l), tinted, 0.86);
              // Alpine turf thins to brown scree as it climbs toward the rock.
              tinted = mix(tinted, vec3(0.13, 0.115, 0.08) * (0.8 + 0.4 * clump), smoothstep(0.12, 0.45, vColor.a) * 0.7);
              diffuseColor.rgb = mix(c, tinted, grassy);
            }
            diffuseColor.rgb = mix(diffuseColor.rgb, rockCol, coverRock);
            vec3 snowCol = vec3(0.74, 0.77, 0.82) * (0.93 + 0.09 * vnoise(vDetail * 0.05));
            snowCol = mix(mix(diffuseColor.rgb, snowCol, 0.55), snowCol, snowDepth);
            diffuseColor.rgb = mix(diffuseColor.rgb, snowCol, coverSnow);
          }`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          {
            // Ground relief too fine for the mesh: hummocks, ruts and rock, lit by the sun.
            float nDist = length(vViewPosition);
            float fadeFine = 1.0 - smoothstep(60.0, 700.0, nDist);
            float fadeMid = 1.0 - smoothstep(300.0, 4500.0, nDist);
            vec3 up = mat3(viewMatrix) * vec3(0.0, 1.0, 0.0);
            if (fadeMid > 0.0) {
              vec2 p = vDetail;
              vec2 g = vec2(0.0);
              if (fadeFine > 0.0) {
                float f0 = vnoise(p * 0.55), fx = vnoise((p + vec2(0.35, 0.0)) * 0.55), fz = vnoise((p + vec2(0.0, 0.35)) * 0.55);
                float h0 = vnoise(p * 1.9), hx = vnoise((p + vec2(0.12, 0.0)) * 1.9), hz = vnoise((p + vec2(0.0, 0.12)) * 1.9);
                g += (vec2(fx - f0, fz - f0) / 0.35 * 0.55 + vec2(hx - h0, hz - h0) / 0.12 * 0.12) * fadeFine;
              }
              float m0 = vnoise(p * 0.06), mx = vnoise((p + vec2(4.0, 0.0)) * 0.06), mz = vnoise((p + vec2(0.0, 4.0)) * 0.06);
              g += vec2(mx - m0, mz - m0) / 4.0 * 3.2 * fadeMid;
              // Flat ground (roads, water's edge, pads) stays smoother than slopes; snow smooths everything.
              g *= (0.55 + 0.45 * smoothstep(0.98, 0.85, dot(normal, up))) * (1.0 + 0.6 * coverRock) * (1.0 - 0.6 * coverSnow);
              normal = normalize(normal - mat3(viewMatrix) * vec3(g.x, 0.0, g.y));
            }
            // Strata ledges catch the light: tilt rock faces up along the bands.
            if (coverRock > 0.0) {
              float face = 1.0 - smoothstep(0.75, 0.95, normalize(vWorldN).y);
              float tilt = (strata - 0.5) * 0.45 * face * coverRock * (1.0 - smoothstep(800.0, 5000.0, nDist));
              normal = normalize(normal + up * tilt);
            }
          }
          {
            // Under water the sea bed fades into the water colour with depth.
            float depth = max(0.0, -vHeight);
            diffuseColor.rgb = mix(diffuseColor.rgb, uDeep * 0.45, 1.0 - exp(-depth * 0.2));
            #ifdef CLOUD_SHADOWS
            if (uCloudShadow > 0.01 && uSunDir.y > 0.05) {
              // Follow the sun ray up to the middle of the cloud layer.
              float lift = (uCloudBase + 0.3 * (uCloudTop - uCloudBase) - vHeight) / uSunDir.y;
              vec2 p = vLocalXZ + uCloudOrigin + uSunDir.xz * lift;
              float shade = smoothstep(0.0, 0.22, cloudColumn(p));
              diffuseColor.rgb *= 1.0 - 0.5 * shade * uCloudShadow;
            }
            #endif
          }`,
        );
    };
    this.group.matrixAutoUpdate = false;
    engine.scene.add(this.group);
    engine.onRebase(() => this.reposition());
    const tileMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
    tileMaterial.defines = { DEFORM_TILE: '' };
    tileMaterial.onBeforeCompile = this.material.onBeforeCompile;
    this.deform = new DeformTiles(engine, pool, craters, tileMaterial, maskUniforms);
  }

  /** True once nothing is waiting to be generated. */
  get settled(): boolean {
    return this.pool.pending === 0;
  }

  /** Refresh the quadtree for a camera at world position (x, y, z). */
  update(x: number, y: number, z: number): void {
    this.cam.set(x, y, z);
    this.deform.update(x, z);
    const range = this.engine.quality.viewDistance * 1.15;
    const rs = this.rootSize;
    const i0 = Math.floor((x - range) / rs), i1 = Math.floor((x + range) / rs);
    const j0 = Math.floor((z - range) / rs), j1 = Math.floor((z + range) / rs);
    const keep = new Set<string>();
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const key = i + ',' + j;
        keep.add(key);
        if (!this.roots.has(key)) this.roots.set(key, this.makeNode(TERRAIN_LOD.levels, i * rs, j * rs, rs));
      }
    }
    for (const [key, node] of this.roots) {
      if (!keep.has(key)) {
        this.disposeTree(node);
        this.roots.delete(key);
      }
    }
    this.stats.nodes = 0;
    this.stats.shown = 0;
    this.stats.lag = Infinity;
    for (const node of this.roots.values()) this.visit(node);
    this.stats.triangles = this.stats.shown * this.cells * this.cells * 2;
  }

  private makeNode(level: number, x0: number, z0: number, size: number): Node {
    return { level, x0, z0, size, children: null, mesh: null, state: State.None, job: null, minY: -60, maxY: 400, shown: false };
  }

  /** Distance from the camera to the node's bounding box. */
  private distance(n: Node): number {
    const c = this.cam;
    const dx = Math.max(n.x0 - c.x, 0, c.x - (n.x0 + n.size));
    const dz = Math.max(n.z0 - c.z, 0, c.z - (n.z0 + n.size));
    const dy = Math.max(n.minY - c.y, 0, c.y - n.maxY);
    return Math.hypot(dx, dy, dz);
  }

  private visit(n: Node): void {
    this.stats.nodes++;
    const split = TERRAIN_LOD.mergeHysteresis;
    const limit = n.size * this.engine.quality.splitFactor * (n.children ? split : 1);
    if (n.level > 0 && this.distance(n) < limit) {
      if (!n.children) {
        const h = n.size / 2;
        n.children = [
          this.makeNode(n.level - 1, n.x0, n.z0, h),
          this.makeNode(n.level - 1, n.x0 + h, n.z0, h),
          this.makeNode(n.level - 1, n.x0, n.z0 + h, h),
          this.makeNode(n.level - 1, n.x0 + h, n.z0 + h, h),
        ];
      }
      let ready = true;
      for (const c of n.children) {
        this.ensure(c);
        if (c.state !== State.Ready) ready = false;
      }
      if (ready) {
        this.show(n, false);
        for (const c of n.children) this.visit(c);
        return;
      }
      // Children still generating: keep drawing this node, and none of its descendants.
      // Record how overdue the split is (1 = just crossed the threshold, lower = later).
      this.stats.lag = Math.min(this.stats.lag, this.distance(n) / (n.size * this.engine.quality.splitFactor));
      this.ensure(n);
      this.show(n, true);
      for (const c of n.children) this.hideTree(c);
      return;
    }
    if (n.children) {
      for (const c of n.children) this.disposeTree(c);
      n.children = null;
    }
    this.ensure(n);
    this.show(n, true);
  }

  private show(n: Node, on: boolean): void {
    if (on && n.state === State.Ready) this.stats.shown += n.mesh ? 1 : 0;
    if (n.shown === on) return;
    n.shown = on;
    if (n.mesh) n.mesh.visible = on;
  }

  private hideTree(n: Node): void {
    this.show(n, false);
    if (n.children) for (const c of n.children) this.hideTree(c);
  }

  private ensure(n: Node): void {
    if (n.state !== State.None) return;
    n.state = State.Pending;
    n.job = this.pool.submit(
      { type: 'terrain', x0: n.x0, z0: n.z0, size: n.size, cells: this.cells },
      // Nearest first, with large nodes ahead of small ones at the same distance.
      () => this.distance(n) - n.size * 0.5,
      (res) => {
        if (res.type !== 'terrain') return;
        n.job = null;
        n.state = State.Ready;
        n.minY = res.minY;
        n.maxY = res.maxY;
        this.stats.generated++;
        // Entirely deep under water: nothing worth drawing.
        if (res.maxY < -25) return;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(res.positions, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(res.normals, 3, true));
        geo.setAttribute('color', new THREE.BufferAttribute(res.colors, 4, true));
        geo.setIndex(this.index);
        const cy = (res.minY + res.maxY) / 2;
        geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(n.size / 2, cy, n.size / 2), Math.hypot(n.size * 0.7072, (res.maxY - res.minY) / 2));
        const mesh = new THREE.Mesh(geo, this.material);
        mesh.matrixAutoUpdate = false;
        mesh.receiveShadow = true;
        mesh.visible = n.shown;
        n.mesh = mesh;
        this.place(n);
        this.group.add(mesh);
      },
    );
  }

  private place(n: Node): void {
    if (!n.mesh) return;
    n.mesh.position.set(n.x0 - this.engine.origin.x, 0, n.z0 - this.engine.origin.z);
    n.mesh.updateMatrix();
    n.mesh.matrixWorldNeedsUpdate = true;
  }

  private reposition(): void {
    const walk = (n: Node) => {
      this.place(n);
      if (n.children) for (const c of n.children) walk(c);
    };
    for (const n of this.roots.values()) walk(n);
  }

  private disposeTree(n: Node): void {
    if (n.children) {
      for (const c of n.children) this.disposeTree(c);
      n.children = null;
    }
    if (n.job) {
      n.job.cancel();
      n.job = null;
    }
    if (n.mesh) {
      this.group.remove(n.mesh);
      // The index buffer is shared: detach it before disposing so it survives.
      n.mesh.geometry.setIndex(null);
      n.mesh.geometry.dispose();
      n.mesh = null;
    }
    n.state = State.None;
    n.shown = false;
  }

  dispose(): void {
    for (const n of this.roots.values()) this.disposeTree(n);
    this.roots.clear();
    this.material.dispose();
    this.engine.scene.remove(this.group);
  }
}
