import * as THREE from 'three';
import { PROPS } from '../data/world';
import { TREE_STRIDE, type ForestCell } from '../world/forest';
import { BOAT_STRIDE, BOX_STRIDE, HOUSE_STRIDE, PAD_STRIDE, POLE_STRIDE, SLAB_STRIDE, type StructureCell } from '../world/structures';
import type { JobHandle, WorkerPool } from '../world/workerPool';
import type { Engine } from './engine';
import {
  boatGeometry, boxGeometry, broadleafGeometry, coniferGeometry, helipadTexture, houseGeometry, lampPoleGeometry,
  pylonGeometry, slabGeometry, turbineRotorGeometry, turbineTowerGeometry,
} from './propGeometry';

interface Part {
  obj: THREE.Object3D;
  /** Hidden beyond this distance from the cell centre, m. */
  maxDist: number;
  /** Only shown at night (street-light glow). */
  night?: boolean;
}

interface CellRec {
  key: string;
  cx: number;
  cz: number;
  x0: number;
  z0: number;
  group: THREE.Group | null;
  parts: Part[];
  job: JobHandle | null;
  ready: boolean;
  disposables: { dispose(): void }[];
  /** Building instances by where they stand (`x|z` in decimetres), to take down fallen ones. */
  buildings?: Map<string, [THREE.InstancedMesh, number][]>;
  /** Forest cells: each tree's instance by its key, and the stumps of those felled. */
  trees?: Map<string, TreeInstance>;
  stumps?: THREE.InstancedMesh;
}

interface TreeInstance {
  mesh: THREE.InstancedMesh;
  i: number;
  /** Cell-relative base, yaw, scale (across, up) and type. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  s: number;
  sy: number;
  type: number;
}

/** A felled tree on its way down, then lying a while before it sinks away. */
interface Falling {
  type: number;
  slot: number;
  /** World base, yaw, scale, the way it falls, and its age. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  s: number;
  sy: number;
  dx: number;
  dz: number;
  age: number;
}

/** Falling trees drawn at once (per type); the oldest makes way. */
const MAX_FALLING = 48;
/** Seconds to fall, to lie, and to sink away. */
const FALL_T = 1.9;
const LIE_T = 9;
const SINK_T = 4;

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const spot = (x: number, z: number) => `${Math.round(x * 10)}|${Math.round(z * 10)}`;

export interface PropCallbacks {
  onStructures(key: string, cell: StructureCell): void;
  onRemove(key: string): void;
  /** A forest cell streamed in (its trees as drawn) or out. */
  onForest?(cell: ForestCell): void;
  onForestRemove?(cx: number, cz: number): void;
  /** Is this tree (by key) already felled? It is drawn as a stump. */
  isFelled?(key: string): boolean;
}

const HASH_GLSL = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}`;

const WALLS = [0xd9d2c3, 0xf0ede6, 0xcbb89a, 0xb9c4cc, 0x9c5a48, 0xc9a877, 0xe6dba6].map((c) => new THREE.Color(c));
const ROOFS = [0x8a4a36, 0x3c3f44, 0x5b4636, 0x46586a, 0x6e3028].map((c) => new THREE.Color(c));

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0), _c = new THREE.Color();

function compose(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number): THREE.Matrix4 {
  _q.setFromAxisAngle(_up, yaw);
  return _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
}

/**
 * Streams everything that stands on the terrain: buildings, roads, bridges,
 * helipads, pylons, turbines and boats in 1 km structure cells, and individual
 * trees in 256 m forest cells close to the camera. All of it is instanced.
 */
export class PropSystem {
  readonly group = new THREE.Group();
  private structures = new Map<string, CellRec>();
  private forests = new Map<string, CellRec>();
  private lastX = Infinity;
  private lastZ = Infinity;
  private cam = new THREE.Vector3();
  private frame = 0;
  readonly night = { value: 0 };
  private fogDensity = { value: 0.0001 };
  stats = { structureCells: 0, forestCells: 0, buildings: 0, trees: 0, lights: 0 };
  /** Fallen buildings (cell key → spots): not drawn, now or when their cell streams back in. */
  private fallen = new Map<string, Set<string>>();
  /** Trees on their way down, and the instanced meshes that draw them. */
  private falling: Falling[] = [];
  private fallMeshes: THREE.InstancedMesh[] = [];
  private fallFree: number[][] = [[], []];
  private lastFallAt = 0;
  private gStump = new THREE.CylinderGeometry(0.24, 0.36, 0.75, 7).translate(0, 0.3, 0);
  private mStump = new THREE.MeshLambertMaterial({ color: 0x5a4632 });

  // Shared geometry and materials.
  private gBox = boxGeometry();
  private gHouse = houseGeometry();
  private gSlab = slabGeometry();
  private gPad = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  private gPole = lampPoleGeometry();
  private gPylon = pylonGeometry();
  private gTower = turbineTowerGeometry();
  private gRotor = turbineRotorGeometry();
  private gBoat = boatGeometry();
  private gTree = [broadleafGeometry(true), coniferGeometry(true)];
  private gFarTree = [broadleafGeometry(false), coniferGeometry(false)];
  private mBuilding: THREE.MeshStandardMaterial;
  private mHouse: THREE.MeshLambertMaterial;
  private mSlab = new THREE.MeshLambertMaterial({ color: 0x8d8f92 });
  private mRibbon: THREE.MeshLambertMaterial;
  private mPad: THREE.MeshLambertMaterial;
  private mProp = new THREE.MeshLambertMaterial({ vertexColors: true });
  private mRotor: THREE.MeshLambertMaterial;
  private mTree: THREE.MeshLambertMaterial;
  private mFarTree: THREE.MeshLambertMaterial;
  private mWire = new THREE.LineBasicMaterial({ color: 0x1c1e20, transparent: true, opacity: 0.85 });
  private mGlow: THREE.ShaderMaterial;
  private padTex = helipadTexture();

  constructor(private engine: Engine, private pool: WorkerPool, private callbacks: PropCallbacks) {
    const night = this.night, time = engine.timeUniform;
    const q = engine.quality;

    // Buildings: one box per building, facades drawn by the shader. Physically based,
    // so curtain-wall glass reflects the sky and catches the sun.
    this.mBuilding = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
    this.mBuilding.onBeforeCompile = (sh) => {
      sh.uniforms.uNight = night;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aStyle;\nvarying vec3 vLocal;\nvarying vec3 vSize;\nvarying vec3 vFaceN;\nvarying vec2 vStyle;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          vLocal = position * vSize;
          vFaceN = normal;
          vStyle = aStyle;`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform float uNight;\nvarying vec3 vLocal;\nvarying vec3 vSize;\nvarying vec3 vFaceN;\nvarying vec2 vStyle;\n${HASH_GLSL}
// An anti-aliased 0..1 window between lo and hi along x, softened by w.
float bBand(float x, float lo, float hi, float w) { return smoothstep(lo - w, lo + w, x) - smoothstep(hi - w, hi + w, x); }`)
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float bLit = 0.0, bRough = 0.9, bMetal = 0.0;
          {
            float style = mod(vStyle.x, 8.0);
            float tower = step(7.5, vStyle.x);
            // About half the downtown towers are glass curtain wall, the rest stone and precast.
            float glassy = tower * ((abs(style - 1.0) < 0.5 || abs(style - 3.0) < 0.5 || style > 4.5) ? 1.0 : 0.0);
            float hb = hash12(vec2(style * 3.7 + 0.31, vStyle.y * 0.173 + 1.3));
            float hb2 = hash12(vec2(vStyle.y * 0.291 + 7.1, style + 2.9));
            vec3 wall = style < 0.5 ? vec3(0.6, 0.57, 0.52) : style < 1.5 ? vec3(0.7, 0.68, 0.64) : style < 2.5 ? vec3(0.46, 0.3, 0.24)
              : style < 3.5 ? vec3(0.44, 0.46, 0.48) : style < 4.5 ? vec3(0.72, 0.65, 0.52) : style < 5.5 ? vec3(0.38, 0.4, 0.42) : vec3(0.62, 0.62, 0.6);
            wall *= 0.86 + 0.26 * hb2;

            float top = step(0.5, vFaceN.y);
            vec2 uv = abs(vFaceN.x) > 0.5 ? vec2(vLocal.z, vLocal.y) : vec2(vLocal.x, vLocal.y);
            float y = vLocal.y - 0.6;
            vec3 col;
            float amt = 0.0, ph = 0.0;
            vec2 id = vec2(0.0);

            if (top > 0.5) {
              // Roof: gravel or membrane, with a parapet round the edge.
              vec2 e = vSize.xz * 0.5 - abs(vLocal.xz);
              float rim = 1.0 - smoothstep(0.45, 0.6, min(e.x, e.y));
              float grit = hash12(floor(vLocal.xz * 1.5) + vStyle.y);
              col = mix(vec3(0.3, 0.3, 0.31), vec3(0.46, 0.45, 0.43), hb) * (0.92 + 0.12 * grit);
              col = mix(col, wall * 0.9, rim);
            } else {
              // Facades. Curtain wall: narrow panes, slim mullions, a spandrel band per floor.
              // Masonry: punched windows whose spacing and size vary building to building.
              float fh = mix(3.6, 3.9, glassy);
              float pitch = mix(2.5 + 1.6 * hb2, 1.55, glassy);
              float ww = mix(0.2 + 0.14 * hb, 0.47, glassy);
              vec2 g = vec2(uv.x / pitch, y / fh);
              vec2 f = fract(g);
              vec2 w = fwidth(g) * 0.75;
              vec2 lo = mix(vec2(0.5 - ww, 0.3), vec2(0.03, 0.02), glassy);
              vec2 hi = mix(vec2(0.5 + ww, 0.84), vec2(0.97, 0.77), glassy);
              float win = bBand(f.x, lo.x, hi.x, w.x) * bBand(f.y, lo.y, hi.y, w.y);
              float cover = (hi.x - lo.x) * (hi.y - lo.y);
              // Once a window is about a pixel across, use its average instead of aliasing.
              amt = mix(win, cover, smoothstep(0.12, 0.4, max(w.x, w.y)));
              id = floor(g) + vFaceN.xz * 31.0;

              // The ground floor: shopfronts on masonry, a tall lobby on glass towers.
              float gfH = mix(4.4, 6.0, tower);
              float ground = 1.0 - smoothstep(gfH - 0.1, gfH + 0.1, y);
              float sx = fract(uv.x / 4.2);
              float sw = fwidth(uv.x / 4.2) * 0.75;
              float shop = bBand(sx, 0.07, 0.93, sw) * bBand(y, 0.7, gfH - 0.5, fwidth(y));
              amt = mix(amt, mix(shop, 0.6, smoothstep(0.12, 0.4, sw)), ground);
              id = mix(id, vec2(floor(uv.x / 4.2), -7.0) + vFaceN.xz * 31.0, ground);

              // A parapet coping along the top, where there are no windows.
              float cap = smoothstep(vSize.y - 1.5, vSize.y - 1.3, vLocal.y) * (1.0 - glassy * 0.6);
              amt *= 1.0 - cap;

              ph = hash12(id + vStyle.y * 0.37);
              // Curtain-wall tints: blue, sea green, bronze, silver.
              vec3 tint = hb < 0.3 ? vec3(0.32, 0.46, 0.6) : hb < 0.55 ? vec3(0.33, 0.5, 0.48) : hb < 0.78 ? vec3(0.52, 0.42, 0.32) : vec3(0.5, 0.53, 0.57);
              tint *= 0.86 + 0.24 * ph;
              // Masonry panes are dark; a few have blinds drawn.
              vec3 pane = mix(vec3(0.07, 0.09, 0.11), vec3(0.2, 0.23, 0.27), ph);
              pane = mix(pane, vec3(0.55, 0.52, 0.46), step(0.86, ph) * (1.0 - ground));
              vec3 glass = mix(pane, tint, glassy * (1.0 - ground * 0.5));

              // Glass towers' opaque parts are spandrel glass and metal, not stone.
              vec3 solid = mix(wall, tint * 0.42, glassy);
              solid = mix(solid, solid * 0.78, cap);
              // Weathering: faint vertical streaks, and grime toward the street.
              solid *= 0.93 + 0.07 * hash12(vec2(floor(uv.x * 1.2), vStyle.y)) * (1.0 - glassy);
              col = mix(solid, glass, amt);
              col *= mix(0.62, 1.0, smoothstep(0.0, 4.0, y));

              bRough = mix(mix(0.9, 0.3, glassy), mix(0.14, 0.04 + 0.1 * ph, glassy), amt);
              bMetal = mix(glassy * 0.55, mix(0.55, 0.92, glassy), amt);
              bLit = step(1.0 - mix(0.34, 0.6, ground) * uNight, hash12(id * 1.31 + vStyle.y)) * amt * uNight * (0.45 + 0.55 * ph);
            }
            diffuseColor.rgb = pow(col, vec3(2.2));
          }`,
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = bRough;')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = bMetal;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.76, 0.44) * bLit * 0.9;');
    };

    // Houses: walls and roof coloured per instance.
    this.mHouse = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.mHouse.onBeforeCompile = (sh) => {
      sh.uniforms.uNight = night;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aWall;\nattribute vec3 aRoof;\nattribute float part;\nvarying vec3 vHouse;\nvarying float vPart;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHouse = mix(aWall, aRoof, part);\nvPart = part;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying vec3 vHouse;\nvarying float vPart;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = vHouse;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.74, 0.42) * 0.05 * uNight * (1.0 - vPart);');
    };

    // Roads and streets: asphalt with painted lines.
    this.mRibbon = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    this.mRibbon.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aRoad;\nvarying vec3 vRoad;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vRoad = aRoad;
          // Lift distant road a little so coarse terrain LODs do not swallow it.
          float rd = length((modelViewMatrix * vec4(position, 1.0)).xyz);
          transformed.y += max(0.0, rd - 250.0) * 0.0016;`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vRoad;\n${HASH_GLSL}`)
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          {
            float across = vRoad.x, along = vRoad.y, kind = vRoad.z;
            float width = kind < 0.5 ? 9.0 : kind < 1.5 ? 8.4 : 17.0;
            // Weathered asphalt, patched here and there, and polished darker along the wheel tracks.
            vec3 col = kind < 0.5 ? vec3(0.05, 0.05, 0.048) : kind < 1.5 ? vec3(0.056, 0.056, 0.054) : vec3(0.045, 0.045, 0.044);
            col *= 0.84 + 0.3 * hash12(vec2(floor(along / 9.0), kind + floor(across * 2.0)));
            float lane = kind < 1.5 ? abs(fract(across * 2.0) - 0.5) : abs(fract(across * 4.0) - 0.5);
            col *= 1.0 - 0.12 * smoothstep(0.12, 0.0, abs(lane - 0.25));
            float lw = 0.16 / width;
            float dash = step(0.5, fract(along / 12.0));
            float c = abs(across - 0.5);
            float white = 0.0, yellow = 0.0;
            if (kind < 0.5) {
              white = step(c, lw) * dash * 0.5;
            } else if (kind < 1.5) {
              white = step(c, lw) * dash + step(abs(c - 0.46), lw);
            } else {
              yellow = step(lw, c) * step(c, 3.0 * lw);
              white = step(abs(c - 0.25), lw) * dash + step(abs(c - 0.47), lw);
            }
            float fade = 1.0 - smoothstep(120.0, 520.0, length(vViewPosition));
            col = mix(col, vec3(0.62), clamp(white, 0.0, 1.0) * fade);
            col = mix(col, vec3(0.6, 0.42, 0.04), yellow * fade);
            diffuseColor.rgb = col;
          }`,
        );
    };

    this.mPad = new THREE.MeshLambertMaterial({ map: this.padTex });

    // Turbine rotors spin in the vertex shader.
    this.mRotor = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.mRotor.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = time;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          float ph = uTime * 1.25 + instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.11;
          float cs = cos(ph), sn = sin(ph);
          transformed.xy = mat2(cs, sn, -sn, cs) * transformed.xy;`,
        );
    };

    // Trees shrink away near the edge of their view radius, so they never pop. They sway in
    // the wind, their foliage is broken up into leaf clumps, and the sun glows through it
    // when you look toward the light.
    const sunDir = engine.sunDir, sunCol = engine.sunColor;
    const treeMat = (near: number, far: number, inStart: number, inEnd: number) => {
      const m = new THREE.MeshLambertMaterial({ vertexColors: true });
      m.onBeforeCompile = (sh) => {
        sh.uniforms.uFade = { value: new THREE.Vector4(near, far, inStart, inEnd) };
        sh.uniforms.uTime = time;
        sh.uniforms.uSunDir = sunDir;
        sh.uniforms.uSunCol = sunCol;
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nuniform vec4 uFade;\nuniform float uTime;\nattribute float leaf;\nvarying float vLeaf;\nvarying vec3 vLeafP;')
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            vec3 tBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
            float tDist = distance(tBase.xz, cameraPosition.xz);
            float tPh = tBase.x * 0.071 + tBase.z * 0.053;
            float tBend = max(position.y - 2.0, 0.0);
            tBend *= tBend * 0.0032;
            transformed.x += tBend * (sin(uTime * 1.05 + tPh) * 0.8 + sin(uTime * 2.3 + tPh * 1.7) * 0.25);
            transformed.z += tBend * sin(uTime * 0.83 + tPh * 1.3) * 0.5;
            transformed += leaf * 0.035 * sin(uTime * 5.5 + dot(position, vec3(3.1, 2.3, 1.7)) + tPh) * normal;
            vLeaf = leaf;
            vLeafP = position * 1.7 + vec3(tPh * 13.0, 0.0, tPh * 7.0);
            transformed *= (1.0 - smoothstep(uFade.x, uFade.y, tDist)) * smoothstep(uFade.z, uFade.w, tDist);`,
          );
        sh.fragmentShader = sh.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
            uniform vec3 uSunDir;
            uniform vec3 uSunCol;
            varying float vLeaf;
            varying vec3 vLeafP;
            float lHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
            float lNoise(vec3 p) {
              vec3 i = floor(p), f = fract(p);
              f = f * f * (3.0 - 2.0 * f);
              return mix(mix(mix(lHash(i), lHash(i + vec3(1, 0, 0)), f.x), mix(lHash(i + vec3(0, 1, 0)), lHash(i + vec3(1, 1, 0)), f.x), f.y),
                         mix(mix(lHash(i + vec3(0, 0, 1)), lHash(i + vec3(1, 0, 1)), f.x), mix(lHash(i + vec3(0, 1, 1)), lHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
            }`,
          )
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
            // Leaf clumps: brighter, yellower tips over darker gaps, fading out with distance
            // so far trees do not shimmer.
            float lFar = smoothstep(60.0, 260.0, length(vViewPosition));
            float lN = lNoise(vLeafP) * 0.65 + lNoise(vLeafP * 2.9) * 0.35;
            float lAmt = vLeaf * (1.0 - lFar * 0.75);
            diffuseColor.rgb *= mix(1.0, mix(0.62, 1.22, lN), lAmt);
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.08, 1.06, 0.82), smoothstep(0.62, 0.85, lN) * lAmt * 0.6);`,
          )
          .replace(
            '#include <normal_fragment_maps>',
            `#include <normal_fragment_maps>
            {
              vec3 lJ = vec3(lNoise(vLeafP * 1.9 + 11.0), lNoise(vLeafP * 1.9 + 23.0), lNoise(vLeafP * 1.9 + 37.0)) - 0.5;
              normal = normalize(normal + lJ * 0.9 * vLeaf * (1.0 - lFar));
            }`,
          )
          .replace(
            '#include <opaque_fragment>',
            `{
              // Sunlight through the canopy: strongest looking toward the sun, on the side away from it.
              vec3 lL = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
              vec3 lV = normalize(vViewPosition);
              float lBack = pow(max(dot(-lV, lL), 0.0), 3.0);
              float lThin = 1.0 - max(dot(normal, lL), 0.0) * 0.7;
              outgoingLight += diffuseColor.rgb * uSunCol * (lBack * 0.55 + 0.06) * lThin * vLeaf * smoothstep(-0.02, 0.1, uSunDir.y);
            }
            #include <opaque_fragment>`,
          );
      };
      return m;
    };
    const tr = q.treeRadius;
    this.mTree = treeMat(tr * 0.8, tr, -2, -1);
    this.mFarTree = treeMat(PROPS.farTreeRadius * 0.8, PROPS.farTreeRadius, tr * 0.8, tr);

    // Street-light glow: additive points, only at night.
    this.mGlow = new THREE.ShaderMaterial({
      uniforms: { uNight: night, uFogDensity: this.fogDensity, uPixels: { value: 720 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uPixels;
        uniform float uFogDensity;
        varying float vFade;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float d = length(mv.xyz);
          gl_PointSize = clamp(3.2 * uPixels / d, 1.6, 46.0);
          float f = uFogDensity * d;
          vFade = exp(-f * f);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uNight;
        varying float vFade;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float a = exp(-r * r * 4.5) * (1.0 - smoothstep(0.8, 1.0, r));
          gl_FragColor = vec4(vec3(1.0, 0.72, 0.38) * a * uNight * vFade * 1.6, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });

    this.group.matrixAutoUpdate = false;
    engine.scene.add(this.group);
    engine.onRebase(() => this.reposition());
  }

  get settled(): boolean {
    for (const r of this.structures.values()) if (!r.ready) return false;
    for (const r of this.forests.values()) if (!r.ready) return false;
    return true;
  }

  /** Stream cells in and out around the camera and refresh distance-based visibility. */
  update(x: number, y: number, z: number, nightAmount: number, fogDensity: number): void {
    this.cam.set(x, y, z);
    this.night.value = nightAmount;
    this.fogDensity.value = fogDensity;
    this.mGlow.uniforms.uPixels.value = this.engine.renderer.domElement.height;
    this.frame++;
    if (Math.hypot(x - this.lastX, z - this.lastZ) > 80) {
      this.lastX = x;
      this.lastZ = z;
      const q = this.engine.quality;
      this.stream(this.structures, PROPS.structureCell, q.buildingRadius, 'structures');
      this.stream(this.forests, PROPS.forestCell, q.treeRadius, 'forest');
    }
    if (this.frame % 8 === 0) this.refreshVisibility();
    this.updateFalling();
  }

  private stream(map: Map<string, CellRec>, size: number, radius: number, type: 'structures' | 'forest'): void {
    const cam = this.cam;
    const i0 = Math.floor((cam.x - radius) / size), i1 = Math.floor((cam.x + radius) / size);
    const j0 = Math.floor((cam.z - radius) / size), j1 = Math.floor((cam.z + radius) / size);
    const dist = (cx: number, cz: number) => Math.hypot((cx + 0.5) * size - cam.x, (cz + 0.5) * size - cam.z);
    for (let cz = j0; cz <= j1; cz++) {
      for (let cx = i0; cx <= i1; cx++) {
        if (dist(cx, cz) > radius + size * 0.5) continue;
        const key = cx + ',' + cz;
        if (map.has(key)) continue;
        const rec: CellRec = { key, cx, cz, x0: cx * size, z0: cz * size, group: null, parts: [], job: null, ready: false, disposables: [] };
        map.set(key, rec);
        const prio = () => Math.hypot((cx + 0.5) * size - this.cam.x, (cz + 0.5) * size - this.cam.z) * (type === 'forest' ? 1.2 : 0.35);
        rec.job = this.pool.submit(
          type === 'structures' ? { type, cx, cz } : { type, cx, cz, density: this.engine.quality.treeDensity },
          prio,
          (res) => {
            rec.job = null;
            rec.ready = true;
            if (res.type === 'structures') this.buildStructures(rec, res.cell);
            else if (res.type === 'forest') this.buildForest(rec, res.cell);
          },
        );
      }
    }
    for (const [key, rec] of map) {
      if (dist(rec.cx, rec.cz) > radius + size * 1.6) {
        this.disposeCell(rec, type === 'structures');
        map.delete(key);
      }
    }
    this.stats.structureCells = this.structures.size;
    this.stats.forestCells = this.forests.size;
  }

  private newGroup(rec: CellRec): THREE.Group {
    const g = new THREE.Group();
    g.matrixAutoUpdate = false;
    rec.group = g;
    this.place(rec);
    this.group.add(g);
    return g;
  }

  private place(rec: CellRec): void {
    if (!rec.group) return;
    rec.group.position.set(rec.x0 - this.engine.origin.x, 0, rec.z0 - this.engine.origin.z);
    rec.group.updateMatrix();
    rec.group.matrixWorldNeedsUpdate = true;
  }

  private reposition(): void {
    for (const r of this.structures.values()) this.place(r);
    for (const r of this.forests.values()) this.place(r);
  }

  private addPart(rec: CellRec, obj: THREE.Object3D, maxDist: number, night = false): void {
    obj.matrixAutoUpdate = false;
    rec.group!.add(obj);
    rec.parts.push({ obj, maxDist, night });
  }

  private instanced(rec: CellRec, geo: THREE.BufferGeometry, mat: THREE.Material, count: number, ownGeometry: boolean): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    rec.disposables.push(mesh);
    if (ownGeometry) rec.disposables.push(geo);
    return mesh;
  }

  private buildStructures(rec: CellRec, cell: StructureCell): void {
    this.callbacks.onStructures(rec.key, cell);
    const empty =
      cell.boxes.length + cell.houses.length + cell.slabs.length + cell.ribbonIndex.length + cell.pads.length + cell.pylons.length +
      cell.turbines.length + cell.boats.length + cell.farTrees.length === 0;
    if (empty) return;
    this.newGroup(rec);
    const q = this.engine.quality;

    let n = cell.boxes.length / BOX_STRIDE;
    if (n > 0) {
      const geo = this.gBox.clone();
      const style = new Float32Array(n * 2);
      const mesh = this.instanced(rec, geo, this.mBuilding, n, true);
      for (let i = 0; i < n; i++) {
        const o = i * BOX_STRIDE, b = cell.boxes;
        mesh.setMatrixAt(i, compose(b[o], b[o + 1], b[o + 2], b[o + 6], b[o + 3], b[o + 4], b[o + 5]));
        this.trackBuilding(rec, b[o], b[o + 2], mesh, i);
        style[i * 2] = b[o + 7];
        style[i * 2 + 1] = b[o + 8];
      }
      geo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(style, 2));
      mesh.castShadow = mesh.receiveShadow = true;
      this.addPart(rec, mesh, Infinity);
      this.stats.buildings += n;
    }

    n = cell.houses.length / HOUSE_STRIDE;
    if (n > 0) {
      const geo = this.gHouse.clone();
      const wall = new Float32Array(n * 3), roof = new Float32Array(n * 3);
      const mesh = this.instanced(rec, geo, this.mHouse, n, true);
      for (let i = 0; i < n; i++) {
        const o = i * HOUSE_STRIDE, h = cell.houses;
        mesh.setMatrixAt(i, compose(h[o], h[o + 1], h[o + 2], h[o + 6], h[o + 3], h[o + 4], h[o + 5]));
        this.trackBuilding(rec, h[o], h[o + 2], mesh, i);
        WALLS[h[o + 7] % WALLS.length].toArray(wall, i * 3);
        ROOFS[h[o + 8] % ROOFS.length].toArray(roof, i * 3);
      }
      geo.setAttribute('aWall', new THREE.InstancedBufferAttribute(wall, 3));
      geo.setAttribute('aRoof', new THREE.InstancedBufferAttribute(roof, 3));
      mesh.castShadow = mesh.receiveShadow = true;
      this.addPart(rec, mesh, Math.min(q.buildingRadius, 4200));
      this.stats.buildings += n;
    }

    n = cell.slabs.length / SLAB_STRIDE;
    if (n > 0) {
      const mesh = this.instanced(rec, this.gSlab, this.mSlab, n, false);
      for (let i = 0; i < n; i++) {
        const o = i * SLAB_STRIDE, s = cell.slabs;
        mesh.setMatrixAt(i, compose(s[o], s[o + 1], s[o + 2], s[o + 6], s[o + 3], s[o + 4], s[o + 5]));
      }
      mesh.castShadow = true;
      this.addPart(rec, mesh, Infinity);
    }

    if (cell.ribbonIndex.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(cell.ribbonPos, 3));
      geo.setAttribute('aRoad', new THREE.BufferAttribute(cell.ribbonUv, 3));
      geo.setIndex(new THREE.BufferAttribute(cell.ribbonIndex, 1));
      // Roads are close to flat: a constant up normal is enough and saves computing them.
      const nrm = new Float32Array(cell.ribbonPos.length);
      for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
      geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
      const mesh = new THREE.Mesh(geo, this.mRibbon);
      mesh.receiveShadow = true;
      rec.disposables.push(geo);
      this.addPart(rec, mesh, Math.min(q.buildingRadius, 6500));
    }

    n = cell.pads.length / PAD_STRIDE;
    if (n > 0) {
      const mesh = this.instanced(rec, this.gPad, this.mPad, n, false);
      for (let i = 0; i < n; i++) {
        const o = i * PAD_STRIDE, p = cell.pads;
        mesh.setMatrixAt(i, compose(p[o], p[o + 1], p[o + 2], p[o + 3], p[o + 4], 1, p[o + 4]));
        // A rooftop pad falls with its building; ground pads share no building's spot.
        this.trackBuilding(rec, p[o], p[o + 2], mesh, i);
      }
      mesh.receiveShadow = true;
      this.addPart(rec, mesh, 5000);
    }

    n = cell.lights.length / 3;
    if (n > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(cell.lights, 3));
      const pts = new THREE.Points(geo, this.mGlow);
      pts.frustumCulled = false;
      rec.disposables.push(geo);
      this.addPart(rec, pts, Math.min(q.buildingRadius, 6000), true);
      const poles = this.instanced(rec, this.gPole, this.mProp, n, false);
      for (let i = 0; i < n; i++) {
        const l = cell.lights;
        poles.setMatrixAt(i, compose(l[i * 3], l[i * 3 + 1] - 8.5, l[i * 3 + 2], (i * 2.399) % 6.283, 8.5, 8.5, 8.5));
      }
      this.addPart(rec, poles, q.detailRadius);
      this.stats.lights += n;
    }

    n = cell.pylons.length / POLE_STRIDE;
    if (n > 0) {
      const mesh = this.instanced(rec, this.gPylon, this.mProp, n, false);
      for (let i = 0; i < n; i++) {
        const o = i * POLE_STRIDE, p = cell.pylons;
        mesh.setMatrixAt(i, compose(p[o], p[o + 1], p[o + 2], p[o + 3], p[o + 4], p[o + 4], p[o + 4]));
      }
      mesh.castShadow = true;
      this.addPart(rec, mesh, 7000);
    }

    if (cell.wires.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(cell.wires, 3));
      const lines = new THREE.LineSegments(geo, this.mWire);
      lines.frustumCulled = false;
      rec.disposables.push(geo);
      this.addPart(rec, lines, 3500);
    }

    n = cell.turbines.length / POLE_STRIDE;
    if (n > 0) {
      const towers = this.instanced(rec, this.gTower, this.mProp, n, false);
      const rotors = this.instanced(rec, this.gRotor, this.mRotor, n, false);
      for (let i = 0; i < n; i++) {
        const o = i * POLE_STRIDE, t = cell.turbines;
        const H = t[o + 4], yaw = t[o + 3];
        towers.setMatrixAt(i, compose(t[o], t[o + 1], t[o + 2], yaw, H, H, H));
        // Hub sits just in front of the nacelle.
        rotors.setMatrixAt(i, compose(t[o] - Math.sin(yaw) * 0.04 * H, t[o + 1] + H, t[o + 2] - Math.cos(yaw) * 0.04 * H, yaw, H, H, H));
      }
      towers.castShadow = true;
      rotors.frustumCulled = false;
      this.addPart(rec, towers, Infinity);
      this.addPart(rec, rotors, Infinity);
    }

    n = cell.boats.length / BOAT_STRIDE;
    if (n > 0) {
      const mesh = this.instanced(rec, this.gBoat, this.mProp, n, false);
      for (let i = 0; i < n; i++) {
        const o = i * BOAT_STRIDE, b = cell.boats;
        mesh.setMatrixAt(i, compose(b[o], 0, b[o + 1], b[o + 2], b[o + 3], b[o + 3], b[o + 3]));
      }
      this.addPart(rec, mesh, 6000);
    }

    this.addTrees(rec, cell.farTrees, this.gFarTree, this.mFarTree, PROPS.farTreeRadius + PROPS.structureCell);
    for (const p of rec.parts) p.obj.updateMatrix();
  }

  private buildForest(rec: CellRec, cell: ForestCell): void {
    this.callbacks.onForest?.(cell);
    if (cell.trees.length === 0) return;
    this.newGroup(rec);
    rec.trees = new Map();
    this.addTrees(rec, cell.trees, this.gTree, this.mTree, Infinity, true);
    this.stats.trees += cell.trees.length / TREE_STRIDE;
    // Trees felled before this cell came in: stumps from the start.
    for (const [key, t] of rec.trees) if (this.callbacks.isFelled?.(key)) this.toStump(rec, t);
  }

  /** A tree came down: draw its stump, and (if `fall`) the tree toppling the way (dx, dz). */
  fellTree(key: string, x: number, z: number, dx: number, dz: number, fall: boolean): void {
    const C = PROPS.forestCell;
    const rec = this.forests.get(Math.floor(x / C) + ',' + Math.floor(z / C));
    const t = rec?.trees?.get(key);
    if (!rec || !t || t.mesh.userData.down?.has(t.i)) return;
    this.toStump(rec, t);
    if (fall) this.startFall(rec.x0 + t.x, t.y, rec.z0 + t.z, t, dx, dz);
  }

  private toStump(rec: CellRec, t: TreeInstance): void {
    const down: Set<number> = t.mesh.userData.down ?? (t.mesh.userData.down = new Set<number>());
    if (down.has(t.i)) return;
    down.add(t.i);
    t.mesh.setMatrixAt(t.i, ZERO);
    t.mesh.instanceMatrix.needsUpdate = true;
    if (!rec.stumps) {
      const m = this.instanced(rec, this.gStump, this.mStump, rec.trees!.size, false);
      m.count = 0;
      m.castShadow = true;
      this.addPart(rec, m, 900);
      m.updateMatrix();
      rec.stumps = m;
    }
    const st = rec.stumps;
    st.setMatrixAt(st.count++, compose(t.x, t.y, t.z, t.yaw * 3.1, t.s * (0.8 + 0.3 * t.type), t.s, t.s * (0.8 + 0.3 * t.type)));
    st.instanceMatrix.needsUpdate = true;
    st.computeBoundingSphere();
  }

  private startFall(x: number, y: number, z: number, t: TreeInstance, dx: number, dz: number): void {
    if (!this.fallMeshes.length) {
      for (let type = 0; type < 2; type++) {
        const m = new THREE.InstancedMesh(this.gTree[type], this.mTree, MAX_FALLING);
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.frustumCulled = false;
        m.castShadow = true;
        for (let i = 0; i < MAX_FALLING; i++) {
          m.setMatrixAt(i, ZERO);
          m.setColorAt(i, _c.setRGB(0.9, 0.88, 0.8));
          this.fallFree[type].push(i);
        }
        this.engine.scene.add(m);
        this.fallMeshes.push(m);
      }
    }
    let slot = this.fallFree[t.type].pop();
    if (slot === undefined) {
      // All in use: the oldest of this type makes way.
      const k = this.falling.findIndex((f) => f.type === t.type);
      slot = this.falling[k].slot;
      this.falling.splice(k, 1);
    }
    const l = Math.hypot(dx, dz) || 1;
    this.falling.push({ type: t.type, slot, x, y, z, yaw: t.yaw, s: t.s, sy: t.sy, dx: dx / l, dz: dz / l, age: 0 });
  }

  private readonly fq = new THREE.Quaternion();
  private readonly fq2 = new THREE.Quaternion();
  private readonly fAxis = new THREE.Vector3();

  /** Topple, lie, then sink the felled trees. */
  private updateFalling(): void {
    const now = performance.now() / 1000;
    const dt = Math.min(0.1, this.lastFallAt ? now - this.lastFallAt : 0);
    this.lastFallAt = now;
    if (!this.falling.length) return;
    const o = this.engine.origin;
    for (let k = this.falling.length - 1; k >= 0; k--) {
      const f = this.falling[k];
      f.age += dt;
      const mesh = this.fallMeshes[f.type];
      if (f.age > FALL_T + LIE_T + SINK_T) {
        mesh.setMatrixAt(f.slot, ZERO);
        this.fallFree[f.type].push(f.slot);
        this.falling.splice(k, 1);
        continue;
      }
      // Slow to start, quickening as it goes, a small bounce as it lands.
      const u = Math.min(1, f.age / FALL_T);
      let a = (Math.PI / 2 - 0.06) * u * u;
      if (f.age > FALL_T) a -= 0.06 * Math.exp(-(f.age - FALL_T) * 6) * Math.sin((f.age - FALL_T) * 18);
      const sink = f.age > FALL_T + LIE_T ? ((f.age - FALL_T - LIE_T) / SINK_T) * 3 * f.s : 0;
      // Over about the axis across the fall, at the foot of the trunk.
      this.fAxis.set(f.dz, 0, -f.dx);
      this.fq.setFromAxisAngle(this.fAxis, a);
      this.fq2.setFromAxisAngle(_up, f.yaw);
      this.fq.multiply(this.fq2);
      _m.compose(_p.set(f.x - o.x, f.y - sink, f.z - o.z), this.fq, _s.set(f.s, f.sy, f.s));
      mesh.setMatrixAt(f.slot, _m);
    }
    for (const m of this.fallMeshes) m.instanceMatrix.needsUpdate = true;
  }

  private addTrees(rec: CellRec, trees: Float32Array, geos: THREE.BufferGeometry[], mat: THREE.Material, maxDist: number, track = false): void {
    const total = trees.length / TREE_STRIDE;
    if (total === 0) return;
    for (let type = 0; type < 2; type++) {
      let count = 0;
      for (let i = 0; i < total; i++) if (trees[i * TREE_STRIDE + 4] === type) count++;
      if (count === 0) continue;
      const mesh = this.instanced(rec, geos[type], mat, count, false);
      let k = 0;
      for (let i = 0; i < total; i++) {
        const o = i * TREE_STRIDE;
        if (trees[o + 4] !== type) continue;
        const s = trees[o + 3];
        const r = (trees[o] * 12.9898 + trees[o + 2] * 78.233) % 6.283;
        const sy = s * (0.9 + 0.2 * Math.abs(Math.sin(r * 3)));
        mesh.setMatrixAt(k, compose(trees[o], trees[o + 1], trees[o + 2], r, s, sy, s));
        if (track) rec.trees!.set(`${trees[o + 5]},${trees[o + 6]}`, { mesh, i: k, x: trees[o], y: trees[o + 1], z: trees[o + 2], yaw: r, s, sy, type });
        const v = 0.82 + 0.3 * Math.abs(Math.sin(r * 7.1));
        mesh.setColorAt(k, _c.setRGB(v, v * (0.96 + 0.08 * Math.sin(r * 5)), v * 0.9));
        k++;
      }
      mesh.castShadow = true;
      this.addPart(rec, mesh, maxDist);
    }
  }

  private refreshVisibility(): void {
    const cam = this.cam, C = PROPS.structureCell;
    const nightOn = this.night.value > 0.03;
    for (const rec of this.structures.values()) {
      if (!rec.group) continue;
      const d = Math.max(0, Math.hypot(rec.x0 + C / 2 - cam.x, rec.z0 + C / 2 - cam.z) - C * 0.71);
      for (const p of rec.parts) p.obj.visible = d < p.maxDist && (!p.night || nightOn);
    }
  }

  /** Remember which instance stands where; hide it at once if it has already fallen. */
  private trackBuilding(rec: CellRec, x: number, z: number, mesh: THREE.InstancedMesh, i: number): void {
    const k = spot(x, z);
    const map = rec.buildings ?? (rec.buildings = new Map());
    const list = map.get(k);
    if (list) list.push([mesh, i]);
    else map.set(k, [[mesh, i]]);
    if (this.fallen.get(rec.key)?.has(k)) mesh.setMatrixAt(i, ZERO);
  }

  /** A building came down: stop drawing it (its rubble is drawn elsewhere). `x`, `z` are cell-relative. */
  hideBuilding(cell: string, x: number, z: number): void {
    const k = spot(x, z);
    let set = this.fallen.get(cell);
    if (!set) this.fallen.set(cell, (set = new Set()));
    set.add(k);
    const list = this.structures.get(cell)?.buildings?.get(k);
    if (!list) return;
    for (const [mesh, i] of list) {
      mesh.setMatrixAt(i, ZERO);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }

  private disposeCell(rec: CellRec, structures: boolean): void {
    if (rec.job) rec.job.cancel();
    if (structures) this.callbacks.onRemove(rec.key);
    else if (rec.ready) this.callbacks.onForestRemove?.(rec.cx, rec.cz);
    if (rec.group) this.group.remove(rec.group);
    for (const d of rec.disposables) d.dispose();
    rec.disposables.length = 0;
    rec.parts.length = 0;
    rec.group = null;
    rec.buildings = undefined;
    rec.trees = undefined;
    rec.stumps = undefined;
  }

  dispose(): void {
    for (const r of this.structures.values()) this.disposeCell(r, true);
    for (const r of this.forests.values()) this.disposeCell(r, false);
    this.structures.clear();
    this.forests.clear();
    this.engine.scene.remove(this.group);
  }
}
