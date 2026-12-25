import * as THREE from 'three';
import { HEAPS, NUKE, TREES_DOWN } from '../data/nuke';

/**
 * What a nuclear burst does to the scenery, worked out in the shaders.
 *
 * Tens of thousands of buildings, trees and poles stand inside one blast, and more stream in
 * as the camera moves. None of them is touched one by one: every material asks the same
 * question of the same few numbers (where the bursts were and how far each shock has got)
 * and bends itself to fit. So a town falls block by block as the shock crosses it, a forest
 * lies down pointing away from the burst, and a street that loads ten minutes later is
 * already rubble. Collision follows the same rule on the processor (see game/nuke.ts).
 *
 * The values are plain objects so three passes them to every material by reference
 * (see FOG_SUN in atmosphere.ts).
 */
const v4 = () => ({ x: 0, y: 0, z: 0, w: 0 });

/** Bursts the scenery remembers at once. */
export const MAX_ZEROS = 3;

export const NUKE_FX = {
  /** Ground zeros: scene x and z, how far the shock has got (m; 0: none), and how much of a crater there is (0–1). */
  zeros: [v4(), v4(), v4()],
  /** How hot each ground zero still is (0–1, x to z). */
  heat: v4(),
  /** The fireball as a lamp: where it is (scene), and the light it throws into the air (0: out). */
  lamp: v4(),
  lampColor: { x: 0, y: 0, z: 0 },
};

export const nukeUniforms = (): Record<string, THREE.IUniform> => ({
  nukeZ0: { value: NUKE_FX.zeros[0] }, nukeZ1: { value: NUKE_FX.zeros[1] }, nukeZ2: { value: NUKE_FX.zeros[2] },
  nukeHeat: { value: NUKE_FX.heat },
});

const f1 = (v: number) => v.toFixed(1);
const C = NUKE.crater;

/** Shared by everything that asks: the crater's shape, and how burnt a spot is. */
export const NUKE_GLSL = /* glsl */ `
uniform vec4 nukeZ0;
uniform vec4 nukeZ1;
uniform vec4 nukeZ2;
uniform vec4 nukeHeat;
bool nukeAny() { return nukeZ0.z + nukeZ1.z + nukeZ2.z > 0.0; }
float nukeHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
/** Smooth noise in three dimensions, 0–1: rubble, soot and embers. */
float nukeNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  vec2 a = i.xy + i.z * vec2(37.0, 17.0), b = a + vec2(37.0, 17.0);
  vec4 lo = vec4(nukeHash(a), nukeHash(a + vec2(1.0, 0.0)), nukeHash(a + vec2(0.0, 1.0)), nukeHash(a + 1.0));
  vec4 hi = vec4(nukeHash(b), nukeHash(b + vec2(1.0, 0.0)), nukeHash(b + vec2(0.0, 1.0)), nukeHash(b + 1.0));
  vec4 m = mix(lo, hi, f.z);
  return mix(mix(m.x, m.y, f.x), mix(m.z, m.w, f.x), f.y);
}
/** How much of a building's height is left at d metres (standing() in data/nuke.ts). */
float nukeStanding(float d) {
  float k = mix(${HEAPS.fireball.toFixed(3)}, ${HEAPS.heavy.toFixed(3)}, clamp((d - ${f1(NUKE.fireball)}) / ${f1(NUKE.heavy - NUKE.fireball)}, 0.0, 1.0));
  k = mix(k, ${HEAPS.kill.toFixed(3)}, clamp((d - ${f1(NUKE.heavy)}) / ${f1(NUKE.kill - NUKE.heavy)}, 0.0, 1.0));
  return mix(k, 1.0, smoothstep(${f1(NUKE.kill)}, ${f1(NUKE.kill + HEAPS.past)}, d));
}
/** Ground moved by one crater at d metres, and (y) its slope. The ground goes as the fireball lifts off it. */
vec2 nukeDigOne(vec4 Z, vec2 p) {
  float d = distance(p, Z.xy);
  if (Z.z <= 0.0 || Z.w <= 0.0 || d >= ${f1(C.r * C.edge)}) return vec2(0.0);
  float k = d / ${f1(C.r)}, open = Z.w * smoothstep(0.0, 1400.0, Z.z);
  if (k <= 1.0) return vec2(-${f1(C.depth)} + ${f1(C.depth + C.lip)} * k * k, ${f1(C.depth + C.lip)} * 2.0 * k / ${f1(C.r)}) * open;
  float u = 1.0 - (k - 1.0) / ${(C.edge - 1).toFixed(3)};
  return vec2(${f1(C.lip)} * u * u, -${f1(C.lip)} * 2.0 * u / ${f1(C.r * (C.edge - 1))}) * open;
}
float nukeDig(vec2 p) { return nukeDigOne(nukeZ0, p).x + nukeDigOne(nukeZ1, p).x + nukeDigOne(nukeZ2, p).x; }
vec2 nukeSlope(vec2 p) {
  vec2 s = vec2(0.0);
  s += nukeDigOne(nukeZ0, p).y * normalize(p - nukeZ0.xy + 1e-3);
  s += nukeDigOne(nukeZ1, p).y * normalize(p - nukeZ1.xy + 1e-3);
  s += nukeDigOne(nukeZ2, p).y * normalize(p - nukeZ2.xy + 1e-3);
  return s;
}
/** x: scorched by the heat (over the first seconds, while the light is at its height), y: swept by the shock, z: still glowing. */
vec3 nukeBurnOne(vec4 Z, float heat, vec2 p) {
  if (Z.z <= 0.0) return vec3(0.0);
  float d = distance(p, Z.xy);
  return vec3(
    smoothstep(17500.0, 8500.0, d) * smoothstep(2300.0, 5200.0, Z.z),
    smoothstep(0.0, 260.0, Z.z - d) * smoothstep(${f1(TREES_DOWN)}, 11500.0, d),
    smoothstep(4200.0, 200.0, d) * heat);
}
vec3 nukeBurn(vec2 p) {
  return max(nukeBurnOne(nukeZ0, nukeHeat.x, p), max(nukeBurnOne(nukeZ1, nukeHeat.y, p), nukeBurnOne(nukeZ2, nukeHeat.z, p)));
}
`;

/** How a material gives way: NUKE_WARP is set to one of these. */
export enum Warp {
  /** Crushed to a heap of itself. */
  Building = 1,
  /** Blown over, away from the burst; close in, gone. Trees, poles, pylons, boats. */
  Topple = 2,
  /** Laid on the ground: roads, pads, decks. Goes with the ground into the crater. */
  Flat = 3,
  /** A turbine's rotor: topples about the foot of its tower. */
  Rotor = 4,
  /** Wires: down. */
  Wire = 5,
  /** Grass and brush: burnt away. */
  Grass = 6,
}

const WARP_VERT = /* glsl */ `
#ifdef NUKE_WARP
varying vec4 vNuke; // burnt, glowing, swept, unused
varying vec3 vNukeP;
// How far above the ground this stands (rooftop pads, the crowns of towers); 0 where nothing is given.
attribute float aRise;
void nukeWarpOne(vec4 Z, float heat, vec3 root, inout vec3 p, inout vec4 mark) {
  if (Z.z <= 0.0) return;
  vec2 to = root.xz - Z.xy;
  float d = max(length(to), 1.0);
  vec2 dir = to / d;
  // Seconds since the shock came through here.
  float since = (Z.z - d) / 390.0;
  // Measured from the burst, not the scene, so nothing changes its mind when the floating origin moves.
  float rnd = nukeHash(floor(to * 2.0 + 0.27) + 7.0);
  vec3 burn = nukeBurnOne(Z, heat, root.xz);
  mark.x = max(mark.x, max(burn.x * 0.72, burn.y));
  mark.y = max(mark.y, burn.z);
  mark.z = max(mark.z, step(0.0, since) * step(d, ${f1(NUKE.reach)}));
  float dig = nukeDigOne(Z, NUKE_WARP == 3 || NUKE_WARP == 5 ? p.xz : root.xz).x;
  #if NUKE_WARP == 1
  {
    // The front of the building meets it first; the walls lean, fold and come down in a second or two.
    // Measured from the ground: a tower's crown stands on the tower, and comes down with it.
    float base = root.y - aRise, h = max(p.y - base, 0.0);
    float left = nukeStanding(d), down = smoothstep(0.0, 1.0, since / (1.1 + rnd * 0.9)), gone = (1.0 - left) * down;
    // What is left is ragged: each corner stands at its own height, on a skirt of its own rubble.
    float rag = mix(1.0, 0.3 + 1.6 * nukeHash(floor((p.xz - Z.xy) * 1.7 + 0.31) + 3.0), gone);
    float lean = sin(3.14159 * clamp(since / 1.6, 0.0, 1.0)) * (1.0 - left);
    float spread = h > 0.3 ? 1.0 - (0.12 + 0.3 * rnd) * gone : 1.0 + 0.24 * gone * rag;
    p.xz = root.xz + (p.xz - root.xz) * spread + dir * h * (lean * 0.55 + 0.05 * gone);
    p.y = base + h * mix(1.0, left, down) * rag + dig;
  }
  #elif NUKE_WARP == 2 || NUKE_WARP == 4
  {
    vec3 foot = root;
    #if NUKE_WARP == 4
      foot.y -= length(instanceMatrix[1].xyz);
    #endif
    vec3 rel = p - foot;
    // Past the edge more and more of them hold.
    float falls = step(rnd, smoothstep(${f1(TREES_DOWN)}, ${f1(TREES_DOWN - 5000)}, d));
    float u = clamp((since + rnd * 0.3) / (0.85 + rnd * 0.6), 0.0, 1.0);
    float a = falls * step(0.0, since) * (1.5 - 0.1 * rnd) * u * u;
    // Each lies a little off the line from the burst.
    vec2 n = normalize(dir + (rnd - 0.5) * 0.35 * vec2(-dir.y, dir.x));
    float al = dot(rel.xz, n), ac = cos(a), as_ = sin(a);
    vec2 across = rel.xz - al * n;
    vec3 q = vec3(0.0);
    q.xz = across + n * (al * ac + rel.y * as_);
    q.y = rel.y * ac - al * as_;
    // Bent over by the wind before it goes, and gone altogether close to the burst.
    float size = 1.0 - smoothstep(0.0, 0.5, since) * smoothstep(5600.0, 3800.0, d + rnd * 900.0);
    p = foot + q * size + vec3(0.0, dig + 0.12 * a, 0.0);
  }
  #elif NUKE_WARP == 3
    // Into the crater with the ground; torn away altogether inside its rim.
    // What lay on a roof comes down with the building under it.
    p.y -= aRise * (1.0 - nukeStanding(d)) * smoothstep(0.0, 1.0, since / (1.1 + rnd * 0.9));
    p.y += dig - smoothstep(${f1(C.r * 1.5)}, ${f1(C.r)}, distance(p.xz, Z.xy)) * Z.w * 6.0 * step(1.0, Z.z);
  #elif NUKE_WARP == 5
    p.y -= 400.0 * smoothstep(0.0, 0.5, since) * step(d, ${f1(TREES_DOWN)});
  #elif NUKE_WARP == 6
    p = root + (p - root) * (1.0 - max(burn.y, burn.x) * 0.98) + vec3(0.0, dig, 0.0);
  #endif
}
vec3 nukeWarp(vec3 p, vec3 root) {
  vNuke = vec4(0.0);
  if (nukeAny()) {
    vec3 at = p;
    nukeWarpOne(nukeZ0, nukeHeat.x, root, at, vNuke);
    nukeWarpOne(nukeZ1, nukeHeat.y, root, at, vNuke);
    nukeWarpOne(nukeZ2, nukeHeat.z, root, at, vNuke);
    p = at;
  }
  vNukeP = p - vec3(nukeZ0.x, 0.0, nukeZ0.y);
  return p;
}
#ifdef USE_INSTANCING
  #define NUKE_ROOT(w) (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz
#else
  #define NUKE_ROOT(w) (w)
#endif
#endif
`;

let patched = false;

/** Teach three's shader chunks the warp. Must run before any material is compiled (with installAtmosphere). */
export function installNukeWarp(): void {
  if (patched) return;
  patched = true;
  const S = THREE.ShaderChunk as unknown as Record<string, string>;
  S.project_vertex = /* glsl */ `
#ifdef NUKE_WARP
  vec4 nukeWorld = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    nukeWorld = instanceMatrix * nukeWorld;
  #endif
  nukeWorld = modelMatrix * nukeWorld;
  nukeWorld.xyz = nukeWarp( nukeWorld.xyz, NUKE_ROOT( nukeWorld.xyz ) );
  vec4 mvPosition = viewMatrix * nukeWorld;
  gl_Position = projectionMatrix * mvPosition;
#else
${S.project_vertex}
#endif
`;
  S.worldpos_vertex = /* glsl */ `
#if defined( NUKE_WARP ) && ( defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0 )
  vec4 worldPosition = nukeWorld;
#else
${S.worldpos_vertex}
#endif
`;
  // Charred before it is lit: soot, with paler ash and broken masonry showing through it.
  S.alphatest_fragment = /* glsl */ `
#ifdef NUKE_WARP
  if ( vNuke.x > 0.0 ) {
    float nukeB = nukeNoise( vNukeP * 0.13 );
    #if NUKE_WARP == 1
      // Broken masonry: lumps at three sizes, lit from one side so they stand out of the heap.
      vec3 nukeQ = vNukeP * vec3( 0.55, 0.8, 0.55 ), nukeS = vec3( 0.28, 0.42, 0.18 );
      float nukeN = nukeNoise( nukeQ ) * 0.55 + nukeNoise( nukeQ * 2.7 + 4.0 ) * 0.3 + nukeNoise( nukeQ * 7.1 + 9.0 ) * 0.15;
      float nukeR = nukeNoise( nukeQ + nukeS ) * 0.55 + nukeNoise( nukeQ * 2.7 + 4.0 + nukeS * 1.6 ) * 0.3 + nukeNoise( nukeQ * 7.1 + 9.0 + nukeS * 2.2 ) * 0.15;
      float nukeH = clamp( 1.0 + 2.6 * ( nukeN - nukeR ), 0.4, 1.7 );
      vec3 nukeC = mix( vec3( 0.05, 0.044, 0.038 ), vec3( 0.17, 0.148, 0.124 ), smoothstep( 0.28, 0.74, nukeN * 0.55 + nukeB * 0.5 ) ) * nukeH;
      // A little of its own colour is left in it, until the shock grinds it to dust.
      nukeC = mix( nukeC, diffuseColor.rgb * ( 0.12 + 0.3 * nukeN ), 0.55 * ( 1.0 - 0.7 * vNuke.z ) );
    #elif NUKE_WARP == 3
      vec3 nukeC = diffuseColor.rgb * 0.22 + vec3( 0.045, 0.04, 0.035 ) * nukeNoise( vNukeP * 0.7 );
      nukeC = mix( nukeC, vec3( 0.1, 0.088, 0.074 ), 0.8 * smoothstep( 0.42, 0.7, nukeB * 0.6 + 0.4 * nukeNoise( vNukeP * 0.45 ) ) * vNuke.z );
    #else
      vec3 nukeC = mix( vec3( 0.012, 0.011, 0.01 ), vec3( 0.06, 0.052, 0.045 ), nukeNoise( vNukeP * 1.6 ) );
    #endif
    diffuseColor.rgb = mix( diffuseColor.rgb, nukeC, vNuke.x );
  }
#endif
${S.alphatest_fragment}
`;
  // The power is out, and what burns glows.
  S.lights_fragment_begin = /* glsl */ `
#ifdef NUKE_WARP
  {
    totalEmissiveRadiance *= 1.0 - max( vNuke.z, vNuke.x );
    if ( vNuke.y > 0.0 ) totalEmissiveRadiance += vec3( 2.6, 0.62, 0.09 ) * vNuke.y * vNuke.x * smoothstep( 0.6, 0.8, nukeNoise( vNukeP * 0.8 ) * 0.7 + nukeNoise( vNukeP * 3.1 ) * 0.3 );
  }
#endif
${S.lights_fragment_begin}
`;
  S.lights_physical_fragment = /* glsl */ `
#ifdef NUKE_WARP
  roughnessFactor = mix( roughnessFactor, 0.96, vNuke.x );
  metalnessFactor *= 1.0 - vNuke.x;
#endif
${S.lights_physical_fragment}
`;
}

/** Make a material give way to a nuclear burst the way `how` says. Call it after the material's own shader patch is set. */
export function nukeProof<T extends THREE.Material>(mat: T, how: Warp): T {
  const before = mat.onBeforeCompile.bind(mat), key = mat.customProgramCacheKey();
  mat.defines = { ...mat.defines, NUKE_WARP: how };
  mat.onBeforeCompile = (sh, renderer) => {
    before(sh, renderer);
    Object.assign(sh.uniforms, nukeUniforms());
    const frag = `#ifdef NUKE_WARP\nvarying vec4 vNuke;\nvarying vec3 vNukeP;\n#endif\n`;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', () => `#include <common>\n${NUKE_GLSL}${WARP_VERT}`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', () => `#include <common>\n${NUKE_GLSL}${frag}`);
  };
  // Three keys a program by the text of its patch: these all share this one, so say whose it wraps.
  mat.customProgramCacheKey = () => `${key}|nuke${how}`;
  return mat;
}

/** A shadow caster that gives way like the building or pole that throws it. */
export const nukeDepth = (how: Warp): THREE.MeshDepthMaterial => nukeProof(new THREE.MeshDepthMaterial(), how);
