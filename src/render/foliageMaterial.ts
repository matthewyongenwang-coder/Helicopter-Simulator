import * as THREE from 'three';
import type { Engine } from './engine';
import { foliageAtlas } from './foliage';

/** Leaf motion and see-through light shared by the trees and the undergrowth. */
export interface FoliageOptions {
  /** Metres over which this level of detail comes in, then goes out (x..y in, z..w out). */
  fade: THREE.Vector4;
  /** Camera position the fade is measured from (not the light's, in the shadow pass). */
  eye: { value: THREE.Vector3 };
  /** How far the wind moves it, and whether it is a tree (stiff trunk) or grass (moves from the root). */
  sway: number;
  grass?: boolean;
  wash?: THREE.IUniform<THREE.Vector4>;
}

const VERT_PARS = /* glsl */ `
uniform vec4 uFade;
uniform vec3 uEye;
uniform float uTime;
uniform vec4 uWash;
attribute float leaf;
varying float vLeaf;
varying vec2 vLeafUv;
varying vec2 vDither;`;

const vertBody = (o: FoliageOptions) => /* glsl */ `
vec3 tBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
float tDist = distance(tBase, uEye);
float tPh = tBase.x * 0.071 + tBase.z * 0.053;
${o.grass
    ? `float tBend = position.y * position.y * ${o.sway.toFixed(3)};
       transformed.x += tBend * (sin(uTime * 1.9 + tPh * 9.0) + 0.6 * sin(uTime * 3.7 + tPh * 23.0));
       transformed.z += tBend * 0.7 * sin(uTime * 2.3 + tPh * 13.0);
       // The downwash spreads into an annular wall jet. Bend in world space,
       // then undo each tuft's random yaw before Three applies its transform.
       if (uWash.w > 0.001) {
         vec2 radial = (tBase.xz - uWash.xy) / uWash.z;
         float radius = length(radial);
         float push = uWash.w * (1.0 - smoothstep(0.75, 2.9, radius))
                    * (0.88 + 0.12 * sin(13.0 * radius - 9.0 * uTime));
         vec2 flow = radial / max(radius, 0.42);
         vec2 axis = instanceMatrix[0].xz;
         vec2 local = vec2(dot(axis, flow), dot(vec2(-axis.y, axis.x), flow)) / max(0.01, length(axis));
         float bend = push * clamp(position.y, 0.0, 1.0);
         transformed.xz += local * bend * 0.66;
         transformed.y -= bend * 0.36;
       }`
    : `float tBend = max(position.y - 2.0, 0.0);
       tBend *= tBend * ${(0.0032 * o.sway).toFixed(5)};
       transformed.x += tBend * (sin(uTime * 1.05 + tPh) * 0.8 + sin(uTime * 2.3 + tPh * 1.7) * 0.25);
       transformed.z += tBend * sin(uTime * 0.83 + tPh * 1.3) * 0.5;
       transformed += leaf * 0.045 * sin(uTime * 4.5 + dot(position, vec3(3.1, 2.3, 1.7)) + tPh) * normal;`}
vLeaf = leaf;
vLeafUv = uv;
vDither = vec2(smoothstep(uFade.x, uFade.y, tDist), smoothstep(uFade.z, uFade.w, tDist));
// Out of this level's range: folded to a point, so it costs nothing to fill.
if (tDist < uFade.x || tDist > uFade.w) transformed *= 0.0;`;

const FRAG_PARS = /* glsl */ `
uniform sampler2D uLeaves;
varying float vLeaf;
varying vec2 vLeafUv;
varying vec2 vDither;
// One level fades out in the same pixels the next fades in, so the swap is never a pop.
void lodDither(vec2 px) {
  float n = fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
  if (n >= vDither.x || n < vDither.y) discard;
}
// Leaf coverage. Averaging thins leaves out with distance; the lift per mip level puts them back.
vec4 leafTexel() {
  vec4 t = texture2D(uLeaves, vLeafUv);
  vec2 dx = dFdx(vLeafUv * 1024.0), dy = dFdy(vLeafUv * 1024.0);
  t.a *= 1.0 + 0.3 * max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
  return t;
}`;

/** The lit material for cards of leaves and the bark under them. */
export function foliageMaterial(engine: Engine, o: FoliageOptions): THREE.MeshLambertMaterial {
  const smooth = engine.quality.antialias;
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, alphaToCoverage: smooth });
  m.defines = smooth ? {} : { HARD_EDGE: '' };
  // The shader text depends on these, which three's own cache key cannot see.
  m.customProgramCacheKey = () => `foliage ${o.sway} ${!!o.grass}`;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, {
      uFade: { value: o.fade }, uEye: o.eye, uTime: engine.timeUniform, uWash: o.wash ?? { value: new THREE.Vector4() }, uLeaves: { value: foliageAtlas() },
    });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>' + VERT_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>' + vertBody(o));
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>' + FRAG_PARS)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        lodDither(gl_FragCoord.xy);
        if (vLeaf > 0.5) {
          vec4 t = leafTexel();
          #ifdef HARD_EDGE
            if (t.a < 0.5) discard;
          #else
            diffuseColor.a = clamp((t.a - 0.5) / max(fwidth(t.a), 0.02) + 0.5, 0.0, 1.0);
            if (diffuseColor.a < 0.02) discard;
          #endif
          diffuseColor.rgb *= t.rgb * t.rgb * 1.75;
        }`,
      )
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
        // Leaves are lit as the crown they make up, whichever way each card happens to face.
        if (vLeaf > 0.5) normal = normalize(vNormal);`,
      )
      .replace(
        '#include <lights_lambert_pars_fragment>',
        `#include <lights_lambert_pars_fragment>
        // Thin-sheet subsurface approximation. Use the incident light after
        // shadow filtering, so leaves in a building's shadow cannot glow.
        void leafDirect(IncidentLight light, vec3 P, vec3 N, vec3 V, vec3 coat,
                        LambertMaterial surface, inout ReflectedLight result) {
          RE_Direct_Lambert(light, P, N, V, coat, surface, result);
          if (vLeaf < 0.5) return;
          vec3 facing = dot(N, V) < 0.0 ? -N : N;
          float back = clamp(0.35 - 0.65 * dot(facing, light.direction), 0.0, 1.0);
          float forward = pow(max(dot(-V, light.direction), 0.0), 4.0);
          float thickness = 1.0 - smoothstep(0.025, 0.25, surface.diffuseColor.g);
          vec3 transmission = exp(-vec3(1.35, 0.8, 2.6) * (0.38 + thickness));
          vec3 scatter = surface.diffuseColor * transmission * back * (0.38 + 1.85 * forward);
          float rim = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 5.0);
          vec3 sheen = vec3(0.035, 0.046, 0.018) * rim * (0.25 + forward);
          result.directDiffuse += (scatter + sheen) * light.color * RECIPROCAL_PI;
        }
        #undef RE_Direct
        #define RE_Direct leafDirect`,
      );
  };
  return m;
}

/** The same leaves as the shadow map sees them. */
export function foliageDepthMaterial(engine: Engine, o: FoliageOptions): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  m.customProgramCacheKey = () => `foliage depth ${o.sway} ${!!o.grass}`;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uFade: { value: o.fade }, uEye: o.eye, uTime: engine.timeUniform, uWash: o.wash ?? { value: new THREE.Vector4() }, uLeaves: { value: foliageAtlas() } });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>' + VERT_PARS)
      .replace('#include <begin_vertex>', '#include <beginnormal_vertex>\n#include <begin_vertex>' + vertBody(o).replace('* normal;', '* objectNormal;'));
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>' + FRAG_PARS)
      .replace('#include <map_fragment>', '#include <map_fragment>\nif (vDither.y > 0.5 || (vLeaf > 0.5 && leafTexel().a < 0.4)) discard;');
  };
  return m;
}
