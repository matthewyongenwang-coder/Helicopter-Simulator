import { GroundShade, GROUND_SHADE_GLSL } from './groundShade';
import * as THREE from 'three';
import { TERRAIN_LOD } from '../data/graphics';
import { terrainIndices } from '../world/meshgen';
import type { JobHandle, WorkerPool } from '../world/workerPool';
import type { Engine } from './engine';
import { CLOUD_GLSL } from './clouds';
import { DEFORM_MASK, DeformTiles } from './deformTiles';
import type { CraterField } from '../world/craters';
import { NOISE_CELLS, NOISE_GLSL, noiseUniforms } from './noise';
import { NUKE_GLSL, nukeUniforms } from './nukeWarp';
import { mapSurface } from './surface';
import { Water } from './water';

// Sample as relative detail, so the biome, season and burn marks keep their colours.
function groundMap(url: string): THREE.Texture {
  const map = new THREE.TextureLoader().load(url);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 2;
  return map;
}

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

/**
 * Streaming terrain: a quadtree of LOD nodes around the camera. Meshes are
 * generated in workers. A node is only replaced by its children once all four
 * are ready, so there are never holes, and skirts hide the seams between levels.
 */
export class TerrainSystem {
  readonly group = new THREE.Group();
  readonly material: THREE.MeshLambertMaterial | THREE.MeshStandardMaterial;
  private roots = new Map<string, Node>();
  private index: THREE.BufferAttribute;
  private cells: number;
  private rootSize: number;
  private cam = new THREE.Vector3();
  /** `lag`: how overdue the most overdue LOD split is this frame (1 = on time, Infinity = none waiting). */
  stats = { nodes: 0, shown: 0, triangles: 0, generated: 0, lag: Infinity };

  /** Cloud-shadow strength on the ground (0 none … 1 full), set by the weather each frame. */
  readonly cloudShadow = { value: 0 };
  /**
   * The same ground with holes where patches are drawn. Only squares that have a patch use it: a
   * shader that can discard stops the GPU skipping ground hidden behind other ground.
   */
  private holed!: THREE.MeshLambertMaterial | THREE.MeshStandardMaterial;
  private holesSeen = 0;
  /** Finely meshed patches of dug ground, drawn in place of the terrain there. */
  readonly deform: DeformTiles;
  readonly shade = new GroundShade();
  private readonly meadow = groundMap(new URL('./textures/aerial_grass_rock.jpg', import.meta.url).href);
  private readonly crag = groundMap(new URL('./textures/aerial_rocks_02.jpg', import.meta.url).href);
  private readonly fieldOrigin = new THREE.Vector2();

  constructor(private engine: Engine, private pool: WorkerPool, craters: CraterField, cloudUniforms?: Record<string, THREE.IUniform>, sunDir?: THREE.IUniform) {
    this.cells = engine.quality.terrainCells;
    this.rootSize = TERRAIN_LOD.leafSize * 2 ** TERRAIN_LOD.levels;
    this.index = new THREE.BufferAttribute(terrainIndices(this.cells), 1);
    const Ground = engine.quality.postfx ? THREE.MeshStandardMaterial : THREE.MeshLambertMaterial;
    this.material = new Ground({ vertexColors: true });
    const originUniform = engine.originUniform, farUniform = engine.originFarUniform;
    const maskUniforms = { uDeformMask: { value: null as THREE.Texture | null }, uDeformCorner: { value: new THREE.Vector2(1e9, 1e9) } };
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uGroundShade = { value: this.shade.texture };
      shader.uniforms.uShadeCorner = { value: this.shade.corner };
      shader.uniforms.uFieldOrigin = { value: this.fieldOrigin };
      shader.uniforms.uMeadow = { value: this.meadow };
      shader.uniforms.uCrag = { value: this.crag };
      shader.uniforms.uDaylight = engine.daylight;
      shader.uniforms.uSurfTime = engine.timeUniform;
      shader.uniforms.uOffset = originUniform;
      shader.uniforms.uOffsetFar = farUniform;
      Object.assign(shader.uniforms, maskUniforms, noiseUniforms(), nukeUniforms());
      shader.uniforms.uDeep = { value: Water.DEEP };
      const shadows = !!cloudUniforms && !!sunDir;
      if (shadows) Object.assign(shader.uniforms, cloudUniforms, { uSunDir: sunDir, uCloudShadow: this.cloudShadow });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float planting;\nvarying float vPlanting;\nuniform vec2 uOffset;\nuniform vec2 uOffsetFar;\nvarying vec2 vDetail;\nvarying vec2 vFar;\nvarying float vHeight;\nvarying vec2 vLocalXZ;\nvarying vec3 vWorldN;\n' + NUKE_GLSL)
        // A nuclear burst's crater, dug as the ground is drawn (Game digs the same one for the wheels, see nuke.ts).
        .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
          vec2 nukeAt = (modelMatrix * vec4(position, 1.0)).xz;
          // Never dug below the sea: the floor of a crater in low ground is level.
          float nukeDug = nukeAny() ? max(position.y + nukeDig(nukeAt), min(position.y, 0.05)) - position.y : 0.0;
          if (nukeDug != 0.0 && position.y + nukeDug > 0.06) { vec2 ns = nukeSlope(nukeAt); objectNormal = normalize(objectNormal - vec3(ns.x, 0.0, ns.y)); }`)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.y += nukeDug;')
        .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb = pow(vColor.rgb, vec3(2.2));')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\nvLocalXZ = (modelMatrix * vec4(transformed, 1.0)).xz;\nvDetail = vLocalXZ + uOffset;\nvFar = vLocalXZ + uOffsetFar;\nvPlanting = planting; vHeight = transformed.y;\nvWorldN = objectNormal;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform sampler2D uMeadow, uCrag;\nuniform float uSurfTime, uDaylight;\nuniform vec2 uFieldOrigin;\nvarying float vPlanting;\nuniform vec3 uDeep;\nuniform sampler2D uDeformMask;\nuniform vec2 uDeformCorner;\nvarying vec2 vDetail;\nvarying vec2 vFar;\nvarying float vHeight;\nvarying vec2 vLocalXZ;\nvarying vec3 vWorldN;\nvec3 nukeEmber = vec3(0.0);\n' + NUKE_GLSL + GROUND_SHADE_GLSL + NOISE_GLSL +
            (shadows ? '#define CLOUD_SHADOWS 1\nuniform vec3 uSunDir;\nuniform float uCloudShadow;\n' + CLOUD_GLSL : ''),
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
          #ifdef DEFORM_HOLES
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
          // Every scale below repeats a whole number of times over the origin's wrap, so
          // nothing jumps when the floating origin moves.
          float turfMask = 0.0, shoreWet = 0.0, caustic = 0.0;
          float coverRock = 0.0, coverSnow = 0.0, strata = 0.5;
          vec4 gFine = vec4(0.0, 0.0, 0.5, 0.0), gMicro = gFine;
          float gDist = length(vViewPosition);
          {
            float code = vColor.a;
            diffuseColor.a = 1.0;
            vec3 wn = normalize(vWorldN);
            float steep = 1.0 - wn.y;
            vec4 nRegion = field4(vFar * ${(2 / 4096).toFixed(7)});
            vec4 nBroad = field4(vFar * ${(9 / 4096).toFixed(7)});
            vec4 nMid = field4(vFar * ${(64 / 4096).toFixed(7)});
            vec4 nNear = field4(vDetail * ${(3 / 64).toFixed(7)});
            // The finer layers average out to nothing further off, so distant ground skips them.
            // (Their mip is worked out here: inside a branch the GPU cannot.)
            vec4 nSpeck = vec4(0.5);
            vec2 gdx = dFdx(vDetail), gdy = dFdy(vDetail);
            if (gDist < 1000.0) {
              const float S = ${(17 / 64 / NOISE_CELLS).toFixed(9)};
              nSpeck = mix(textureGrad(uNoise, vDetail * S, gdx * S, gdy * S), nSpeck, smoothstep(700.0, 1000.0, gDist));
              gFine = textureGrad(uRelief, vDetail.yx / 16.0, gdx.yx / 16.0, gdy.yx / 16.0);
              gFine.b = mix(gFine.b, 0.5, smoothstep(90.0, 420.0, gDist));
              if (gDist < 260.0) gMicro = textureGrad(uRelief, vDetail / 3.2, gdx / 3.2, gdy / 3.2);
            }
            // Relief at three sizes: hummocks, clods and stones, grit underfoot.
            // Each layer's tone settles to the mean once its tile would show as a pattern.
            vec4 gMid = texture2D(uRelief, (vDetail + (nMid.rg - 0.5) * 24.0) / 128.0);
            gMid.b = mix(gMid.b, 0.5, smoothstep(700.0, 2600.0, gDist));
            float closeUp = 1.0 - smoothstep(30.0, 140.0, gDist);

            float blot = nMid.a * 0.6 + nNear.r * 0.4;
            float rockV = clamp(code * 2.0, 0.0, 1.0);
            // Steep faces show rock even where the coarse cover says grass; gentle ledges keep soil.
            float rockF = rockV + smoothstep(0.24, 0.42, steep) * 0.45 - smoothstep(0.1, 0.0, steep) * 0.3
              + (blot - 0.5) * 0.55 + (nSpeck.r - 0.5) * 0.3 + (gFine.b - 0.5) * 0.5;
            float aw = max(0.05, fwidth(rockF) * 1.2);
            coverRock = smoothstep(0.5 - aw, 0.5 + aw, rockF) * step(0.5, vHeight);
            // Snow settles on what is flat enough to hold it; cliffs stay bare.
            float snowV = clamp(code * 2.0 - 1.0, 0.0, 1.0);
            float hold = smoothstep(0.42, 0.2, steep + (blot - 0.5) * 0.12);
            float snowF = snowV * (0.35 + 0.9 * hold) + (nMid.g - 0.5) * 0.5 + (nSpeck.g - 0.5) * 0.25 - (gFine.b - 0.5) * 0.3;
            float sw = max(0.07, fwidth(snowF) * 1.2);
            coverSnow = smoothstep(0.5 - sw, 0.5 + sw, snowF);
            // Thin, wind-scoured snow at the edges lets the rock show through.
            float snowDepth = smoothstep(0.5, 0.85, snowF);

            // --- Soil and grass. Never one green: drier and lusher swathes, tussocks, worn earth between them.
            vec3 c = diffuseColor.rgb;
            float grassy = smoothstep(0.004, 0.03, c.g - max(c.r, c.b));
            float swathe = nBroad.r * 0.65 + nMid.b * 0.35;
            vec3 turf = c * mix(vec3(0.84, 0.98, 0.98), vec3(1.26, 1.06, 0.74), smoothstep(0.25, 0.75, swathe));
            turf *= 0.8 + 0.4 * nNear.g;
            float tl = dot(turf, vec3(0.2126, 0.7152, 0.0722));
            turf = mix(vec3(tl), turf, 0.84);
            // Alpine turf thins to brown scree as it climbs toward the rock.
            turf = mix(turf, vec3(0.13, 0.115, 0.08) * (0.8 + 0.4 * nMid.r), smoothstep(0.12, 0.45, code) * 0.7);
            // Bare earth shows where the grass is thin, more so on slopes and dry ground.
            float bare = smoothstep(0.6, 0.8, nNear.b * 0.55 + gMid.b * 0.45 + (gFine.b - 0.5) * 0.6 + smoothstep(0.08, 0.3, steep) * 0.16 + (swathe - 0.5) * 0.2);
            vec3 earth = mix(vec3(0.105, 0.078, 0.05), vec3(0.17, 0.135, 0.09), nBroad.g) * (0.75 + 0.5 * gFine.b);
            turf = mix(turf, earth, bare * 0.72);
            // Tussocks close by: dark at the root, sunlit straw at the tips.
            turf *= 1.0 + (gFine.b - 0.5) * 1.15;
            turf *= mix(1.0, 0.52 + 0.92 * gMicro.b, closeUp);
            turf = mix(turf, turf * vec3(1.32, 1.18, 0.72), smoothstep(0.56, 0.75, gMicro.b) * closeUp * 0.6);
            // Fields, sand and shingle keep their own colour, with clods and pebbles in it.
            vec3 soil = c * (1.0 + (nNear.g - 0.5) * 0.2 + (gFine.b - 0.5) * 0.7 + (gMicro.b - 0.5) * 0.8 * closeUp);
            // Paving in the middle of towns: worn concrete and tarmac, patched and stained, not lumpy earth.
            float spread = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
            float paving = (1.0 - smoothstep(0.012, 0.03, spread)) * (1.0 - smoothstep(0.02, 0.2, code)) * step(0.3, vHeight);
            vec3 slabs = c * (0.8 + 0.3 * step(0.5, nNear.r) * step(0.42, nNear.b)) * (0.88 + 0.24 * nSpeck.g) * (1.0 - 0.3 * smoothstep(0.62, 0.8, nNear.a));
            soil = mix(soil, slabs, paving);
            turfMask = grassy * (1.0 - coverRock);
            vec3 ground = mix(soil, turf, grassy);
            gFine = mix(gFine, vec4(gFine.rg * 0.08, 0.5, 0.0), paving);
            gMicro.rg *= 1.0 - 0.85 * paving;
            // Loose stones lying about, thicker on bare and stony ground.
            float stony = smoothstep(0.25, 0.6, gFine.a) * smoothstep(0.5, 0.78, nSpeck.b * 0.5 + nNear.a * 0.5 + bare * 0.12 + rockV * 0.35) * (1.0 - smoothstep(180.0, 700.0, gDist));
            ground = mix(ground, vec3(0.13, 0.122, 0.108) * (0.6 + 0.8 * gMicro.b), stony * 0.75 * step(0.3, vHeight) * (1.0 - smoothstep(0.1, 0.35, steep)) * (1.0 - paving));
            // Aerial scans at two scales. Warp the broad layer to break repetition.
            vec2 meadowUV = (vDetail + (nMid.rg - 0.5) * 38.0) / 256.0;
            vec3 meadow = texture2D(uMeadow, meadowUV).rgb;
            float grain = dot(meadow, vec3(0.45, 0.45, 0.1));
            float worn = smoothstep(0.11, 0.37, meadow.b);
            float fineGrain = 0.36;
            if (gDist < 1300.0) {
              fineGrain = textureGrad(uMeadow, vDetail.yx / 32.0, gdx.yx / 32.0, gdy.yx / 32.0).g;
              fineGrain = mix(fineGrain, 0.36, smoothstep(500.0, 1300.0, gDist));
            }
            float grassMask = (1.0 - paving) * smoothstep(1.0, 4.0, vHeight);
            vec3 scrub = mix(vec3(0.62, 0.73, 0.69), vec3(1.27, 1.03, 0.77), smoothstep(0.19, 0.8, swathe));
            scrub = mix(scrub, vec3(1.45, 1.0, 0.94), worn * 0.72);
            ground *= mix(vec3(1.0), scrub, grassMask * grassy);
            ground *= clamp(1.0 + ((grain - 0.34) * 2.3 + (fineGrain - 0.36) * 1.65) * (1.0 - 0.65 * paving), 0.48, 1.63);
            // Match the 170 by 210 m parcels in Terrain.classify. Fade rows before they alias.
            vec2 field = vLocalXZ + uFieldOrigin;
            field.x += mod(floor(field.y / 210.0), 2.0) * 85.0;
            vec2 border = abs(mod(field, vec2(170.0, 210.0)) - vec2(85.0, 105.0));
            float edge = min(85.0 - border.x, 105.0 - border.y);
            float footprint = max(length(gdx), length(gdy));
            float crop = smoothstep(0.24, 0.78, vPlanting);
            float track = mix(field.x, field.y, step(c.g, c.r));
            float furrow = cos(track * 1.0472) * (1.0 - smoothstep(0.7, 3.0, footprint));
            float trails = abs(abs(mod(track, 24.0) - 12.0) - 1.1);
            float tyre = (1.0 - smoothstep(0.2, 0.6 + footprint, trails)) * (1.0 - smoothstep(0.7, 2.6, footprint));
            ground *= 1.0 + crop * (0.14 * furrow - 0.37 * tyre);
            float hedge = 1.0 - smoothstep(0.9, 3.7 + nNear.r, edge);
            ground = mix(ground, vec3(0.038, 0.062, 0.017) * (0.5 + nNear.g), hedge * crop * (1.0 - smoothstep(3.0, 10.0, footprint)));
            // Cool shadows beneath trees extend into the distant canopy.
            ground *= mix(vec3(1.0), vec3(0.8, 0.85, 1.06) * (0.6 + nNear.a * 0.8), max(-vPlanting, 0.0));
            diffuseColor.rgb = ground;

            // --- Layered rock: bands that follow the height, warped and tilted by region,
            // with side-on grain so cliff faces are not stretched.
            vec2 sideUv = abs(wn.x) > abs(wn.z) ? vec2(vDetail.y, vHeight) : vec2(vDetail.x, vHeight);
            vec2 sdx = abs(wn.x) > abs(wn.z) ? dFdx(vec2(vDetail.y, vHeight)) : dFdx(vec2(vDetail.x, vHeight));
            vec2 sdy = abs(wn.x) > abs(wn.z) ? dFdy(vec2(vDetail.y, vHeight)) : dFdy(vec2(vDetail.x, vHeight));
            float hy = vHeight + nBroad.b * 80.0 + nMid.b * 24.0 + nNear.a * 5.0 + dot(vDetail, vec2(0.035, -0.02));
            float hdx = dFdx(hy), hdy = dFdy(hy);
            if (coverRock > 0.002) {
              const float C = ${(1 / 64).toFixed(6)};
              float s1 = textureGrad(uNoise, vec2(hy * 0.085, 1.7) * C, vec2(hdx * 0.085 * C, 0.0), vec2(hdy * 0.085 * C, 0.0)).r;
              float s2 = textureGrad(uNoise, vec2(hy * 0.33, 8.3) * C, vec2(hdx * 0.33 * C, 0.0), vec2(hdy * 0.33 * C, 0.0)).g;
              float s3 = textureGrad(uNoise, vec2(hy * 1.4, 20.3) * C, vec2(hdx * 1.4 * C, 0.0), vec2(hdy * 1.4 * C, 0.0)).b;
              strata = s1 * 0.5 + s2 * 0.32 + s3 * 0.18;
              // Pushed about by the broad noise, so no two stretches of cliff are the same tile.
              vec2 shove = (nNear.rg - 0.5) * 9.0 + (nMid.gb - 0.5) * 60.0;
              vec4 faceA = vec4(0.0, 0.0, 0.5, 0.0);
              if (gDist < 900.0) faceA = textureGrad(uRelief, (sideUv + shove * 0.4) / 24.0, sdx / 24.0, sdy / 24.0);
              vec4 faceB = textureGrad(uRelief, (sideUv.yx + shove) / 107.0, sdx.yx / 107.0, sdy.yx / 107.0);
              vec4 faceC = textureGrad(uRelief, (sideUv + shove * 2.0) / 530.0, sdx / 530.0, sdy / 530.0);
              faceA.b = mix(faceA.b, 0.5, smoothstep(120.0, 600.0, gDist));
              faceB.b = mix(faceB.b, 0.5, smoothstep(900.0, 3000.0, gDist)) * 0.55 + faceC.b * 0.45;
              float side = smoothstep(0.12, 0.35, steep);
              float grain = mix(gFine.b, faceA.b, side), grainB = mix(gMid.b, faceB.b, side);
              // Each range has its own stone: grey granite, warm sandstone, dark slate.
              vec3 stoneA = mix(vec3(0.175, 0.16, 0.14), vec3(0.22, 0.165, 0.115), smoothstep(0.45, 0.8, nRegion.r));
              stoneA = mix(vec3(0.1, 0.1, 0.102), stoneA, smoothstep(0.08, 0.3, nRegion.r));
              vec3 stoneB = stoneA * vec3(0.72, 0.7, 0.68);
              // Bands come and go: strong in some outcrops, faint or absent in others.
              strata = mix(0.5, strata, smoothstep(0.35, 0.7, nBroad.g));
              vec3 rockCol = mix(stoneB, stoneA, smoothstep(0.25, 0.72, strata));
              rockCol *= (0.35 + 1.3 * grainB) * (0.45 + 1.1 * grain);
              // Joints and crevices: dark lines where the face has split.
              rockCol *= 1.0 - 0.5 * smoothstep(0.38, 0.24, min(grain, grainB + 0.03));
              // Lichen and dirt collect on the gentler ledges.
              rockCol = mix(rockCol, vec3(0.085, 0.09, 0.055), smoothstep(0.5, 0.15, steep) * 0.45 * smoothstep(0.4, 0.7, nNear.g));
              // Damp, darker rock just above the snow and in the gullies' shade.
              vec2 rockUV = mix(vDetail, sideUv, step(0.22, steep));
              vec2 dx = mix(gdx, sdx, step(0.22, steep)), dy = mix(gdy, sdy, step(0.22, steep));
              vec3 stone = textureGrad(uCrag, (rockUV + shove * 0.93) / 256.0, dx / 256.0, dy / 256.0).rgb;
              rockCol *= clamp(0.95 + (stone - vec3(0.41, 0.36, 0.26)) * 2.45, 0.36, 1.8);
              rockCol *= 1.0 - 0.18 * snowV;
              diffuseColor.rgb = mix(diffuseColor.rgb, rockCol, coverRock);
              // The face's own relief takes over from the ground's.
              gFine = mix(gFine, faceA, side * coverRock);
            }
            vec3 snowCol = vec3(0.74, 0.77, 0.82) * (0.9 + 0.1 * nNear.r + 0.08 * (gFine.b - 0.5));
            snowCol = mix(mix(diffuseColor.rgb, snowCol, 0.55), snowCol, snowDepth);
            diffuseColor.rgb = mix(diffuseColor.rgb, snowCol, coverSnow);
            // Hollows keep a little of their own shade.
            diffuseColor.rgb *= (0.86 + 0.27 * gMid.b) * (1.0 - contactShade(vLocalXZ));
            // Where a nuclear burst has been: the flash chars it, the shock scours it and lays down
            // streaks of ash running away from the burst, and close in the glassy ground glows on.
            if (nukeAny()) {
              vec3 burn = nukeBurn(vLocalXZ) * step(-0.5, vHeight);
              if (burn.x + burn.y > 0.0) {
                vec2 to = vLocalXZ - nukeZ0.xy, dir = normalize(to + 1e-3);
                float far_ = length(to);
                // Streaks: noise laid out on the bearing from the burst, stretched along it.
                float ray = field4(dir * 31.0 + far_ * 0.0011).r * 0.6 + field4(dir * 97.0 + vec2(far_ * 0.004, 3.1)).g * 0.4;
                float mottle = nMid.r * 0.4 + nNear.g * 0.35 + gFine.b * 0.25;
                vec3 soot = mix(vec3(0.012, 0.011, 0.01), vec3(0.05, 0.043, 0.036), mottle);
                vec3 ash = mix(vec3(0.075, 0.07, 0.064), vec3(0.2, 0.188, 0.17), smoothstep(0.3, 0.75, mottle));
                vec3 swept = mix(soot, ash, smoothstep(0.46, 0.7, ray) * 0.6 * smoothstep(400.0, 2600.0, far_));
                // Fused, almost black, in and round the crater.
                swept = mix(swept, vec3(0.016, 0.017, 0.015) + 0.03 * gMid.b * vec3(0.8, 1.0, 0.85), smoothstep(1500.0, 500.0, far_));
                float sear = burn.x * (0.62 + 0.38 * smoothstep(0.3, 0.6, mottle));
                diffuseColor.rgb = mix(diffuseColor.rgb, soot * 1.6, sear);
                diffuseColor.rgb = mix(diffuseColor.rgb, swept, burn.y * (0.75 + 0.25 * smoothstep(0.25, 0.55, mottle + burn.y - 0.6)));
                coverSnow *= 1.0 - max(burn.x, burn.y);
                // Heat: cracks of light where the noise folds, dimming from the outside in.
                float crack = 1.0 - smoothstep(0.0, 0.085, abs(nNear.r - 0.5) + (1.0 - burn.z) * 0.06);
                float pool = smoothstep(0.5, 0.9, burn.z * 0.75 + nMid.b * 0.5);
                nukeEmber = vec3(2.8, 0.55, 0.06) * burn.z * (crack * 0.9 + pool * 0.5) * (0.5 + gFine.b);
              }
            }
            // rg of the hummocks rides along for the normal below.
            gMicro.rg = gMicro.rg * closeUp * 0.055 + gMid.rg * 0.02 * (1.0 - smoothstep(600.0, 5000.0, gDist));
          }`,
        )
        .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directDiffuse *= 1.0 + caustic * uDaylight;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += nukeEmber;')
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          {
            // Ground relief too fine for the mesh: hummocks, clods, stones and rock, lit by the sun.
            vec3 up = mat3(viewMatrix) * vec3(0.0, 1.0, 0.0);
            vec2 g = gMicro.rg + gFine.gr * 0.05 * (1.0 - smoothstep(120.0, 900.0, gDist));
            // Flat ground (roads, water's edge, pads) stays smoother than slopes; snow smooths everything.
            g *= (0.6 + 0.4 * smoothstep(0.98, 0.85, dot(normal, up))) * (1.0 + 0.9 * coverRock) * (1.0 - 0.65 * coverSnow);
            normal = normalize(normal - mat3(viewMatrix) * vec3(g.x, 0.0, g.y));
            // Strata ledges catch the light: tilt rock faces up along the bands.
            if (coverRock > 0.0) {
              float face = 1.0 - smoothstep(0.75, 0.95, normalize(vWorldN).y);
              float tilt = (strata - 0.5) * 0.6 * face * coverRock * (1.0 - smoothstep(800.0, 5000.0, gDist));
              normal = normalize(normal + up * tilt);
            }
          }
          {
            // Under water the sea bed fades into the water colour with depth.
            float depth = max(0.0, -vHeight);
            // Sand darkens where the waves reach it. The actual shore contour drives the wash.
            vec2 bedDx = dFdx(vDetail), bedDy = dFdy(vDetail);
            vec2 surfDx = bedDx * (0.625 / 64.0), surfDy = bedDy * (0.625 / 64.0);
            if (vHeight < -10.0) diffuseColor.rgb = uDeep * 0.5;
            else if (vHeight < 0.8) {
              vec4 surf = textureGrad(uNoise, (vDetail * 0.625 + uSurfTime * 0.24) / 64.0, surfDx, surfDy);
              float wet = 1.0 - smoothstep(0.03, 0.63, vHeight + (surf.g - 0.5) * 0.28);
              shoreWet = wet * (1.0 - smoothstep(0.0, 0.45, depth));
              diffuseColor.rgb *= 1.0 - 0.38 * wet;
              vec3 lagoon = mix(vec3(0.045, 0.39, 0.29), uDeep * 0.5, smoothstep(0.0, 10.0, depth));
              diffuseColor.rgb = mix(diffuseColor.rgb, lagoon, smoothstep(0.0, 1.35, depth));
              // Intersecting wave fronts focus sunlight into moving filaments
              // on the bottom. Fade before their spacing falls below a pixel.
              #ifdef CLOUD_SHADOWS
              float sun = smoothstep(0.025, 0.32, uSunDir.y);
              float visibility = smoothstep(0.08, 0.7, depth) * (1.0 - smoothstep(2.0, 9.0, depth))
                * (1.0 - smoothstep(0.05, 0.32, max(length(bedDx), length(bedDy))));
              if (visibility > 0.0) {
                vec2 bed = vDetail + uSunDir.xz * depth * 0.62;
                vec2 drift = vec2(0.21, -0.14) * uSurfTime;
                vec2 a = textureGrad(uNoise, (bed + drift) / 64.0, bedDx / 64.0, bedDy / 64.0).rg;
                vec2 b = textureGrad(uNoise, (bed.yx - drift * 0.7) / 32.0, bedDx.yx / 32.0, bedDy.yx / 32.0).ba;
                vec2 fold = abs(a + b * 0.42 - 0.71);
                float focus = 1.0 - smoothstep(0.005, 0.075, min(fold.x, fold.y));
                caustic = visibility * sun * (focus * 1.65 - 0.21);
              }
              #endif
              float wave = depth + 0.19 * sin(uSurfTime * 1.45 + surf.r * 3.0) + 0.23 * (surf.b - 0.5);
              float wash = (1.0 - smoothstep(0.04, 0.42, abs(wave - 0.25))) * (0.46 + 0.54 * surf.a);
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.95, 0.89), wash * (1.0 - smoothstep(0.02, 0.16, vHeight)));
            }
            #ifdef CLOUD_SHADOWS
            if (uCloudShadow > 0.01 && uSunDir.y > 0.05) {
              // Follow the sun ray up to the middle of the cloud layer.
              float lift = (uCloudBase + 0.3 * (uCloudTop - uCloudBase) - vHeight) / uSunDir.y;
              vec2 p = vLocalXZ + uCloudOrigin + uSunDir.xz * lift;
              float shade = smoothstep(0.0, 0.22, cloudColumnLo(p));
              diffuseColor.rgb *= 1.0 - 0.5 * shade * uCloudShadow;
            }
            #endif
          }`,
        );
    };
    this.group.matrixAutoUpdate = false;
    engine.scene.add(this.group);
    engine.onRebase(() => this.reposition());
    const tileMaterial = new Ground({ vertexColors: true });
    tileMaterial.onBeforeCompile = this.material.onBeforeCompile;
    this.holed = new Ground({ vertexColors: true });
    this.holed.defines = { ...this.holed.defines, DEFORM_HOLES: '' };
    this.holed.onBeforeCompile = this.material.onBeforeCompile;
    for (const mat of [this.material, this.holed, tileMaterial]) mapSurface(engine, mat, true);
    this.deform = new DeformTiles(engine, pool, craters, tileMaterial, maskUniforms);
  }

  /** True once nothing is waiting to be generated. */
  get settled(): boolean {
    return this.pool.pending === 0;
  }

  /** Refresh the quadtree for a camera at world position (x, y, z). */
  update(x: number, y: number, z: number): void {
    this.cam.set(x, y, z);
    // Repeat after an even number of field rows, including the offset of every other row.
    this.fieldOrigin.set(this.engine.origin.x % 170, this.engine.origin.z % 420);
    this.deform.update(x, z);
    if (this.holesSeen !== this.deform.version) {
      this.holesSeen = this.deform.version;
      for (const n of this.roots.values()) this.cutHoles(n);
    }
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

  /** Conservative CPU occlusion for decorative groves. At any intermediate
   * distance, the entire cone of sight must fit under one drawn tile's
   * lowest vertex (including its skirt). Never infer cover from an unloaded
   * tile, a parent being replaced, a crater cutout or a single centre ray. */
  hides(bounds: THREE.Box3): boolean {
    const c = this.cam, rs = this.rootSize;
    for (let step = 1; step <= 4; step++) {
      const t = step / 5;
      const x = c.x + (bounds.min.x - c.x) * t, z = c.z + (bounds.min.z - c.z) * t;
      const right = c.x + (bounds.max.x - c.x) * t, back = c.z + (bounds.max.z - c.z) * t;
      const top = c.y + (bounds.max.y - c.y) * t;
      let n = this.roots.get(Math.floor(x / rs) + ',' + Math.floor(z / rs));
      while (n && right < n.x0 + n.size && back < n.z0 + n.size) {
        if (n.shown) {
          if (n.mesh?.material === this.material && top + 2 < n.minY) return true;
          break;
        }
        if (!n.children) break;
        n = n.children[(x >= n.x0 + n.size / 2 ? 1 : 0) + (z >= n.z0 + n.size / 2 ? 2 : 0)];
      }
    }
    return false;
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
        geo.setAttribute('planting', new THREE.BufferAttribute(res.planting, 1, true));
        geo.setIndex(this.index);
        const cy = (res.minY + res.maxY) / 2;
        geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(n.size / 2, cy, n.size / 2), Math.hypot(n.size * 0.7072, (res.maxY - res.minY) / 2));
        const mesh = new THREE.Mesh(geo, this.materialFor(n));
        mesh.matrixAutoUpdate = false;
        mesh.receiveShadow = true;
        mesh.visible = n.shown;
        n.mesh = mesh;
        this.place(n);
        this.group.add(mesh);
      },
    );
  }

  private materialFor(n: Node): THREE.Material {
    return this.deform.covers(n.x0, n.z0, n.size) ? this.holed : this.material;
  }

  private cutHoles(n: Node): void {
    if (n.mesh) n.mesh.material = this.materialFor(n);
    if (n.children) for (const c of n.children) this.cutHoles(c);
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
    this.shade.texture.dispose();
    this.meadow.dispose();
    this.crag.dispose();
    this.material.dispose();
    this.holed.dispose();
    this.engine.scene.remove(this.group);
  }
}
