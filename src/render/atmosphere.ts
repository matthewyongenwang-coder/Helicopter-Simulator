import * as THREE from 'three';
import { NUKE_FX } from './nukeWarp';

/**
 * Aerial perspective for every fogged material.
 *
 * Three's fog fades to one flat colour. Real haze is lit by the sun: it glows
 * warm toward the sun and stays the sky's colour away from it. These shared
 * uniforms carry the sun's direction and in-scatter colour into the fog chunk.
 *
 * The values are plain objects, not Vector3 or Color: three's uniform cloning
 * copies those, but passes plain objects through by reference, so every
 * material compiled from now on reads the same two values.
 */
export const FOG_SUN = {
  dir: { x: 0.4, y: 0.7, z: 0.5 },
  color: { x: 0, y: 0, z: 0 },
  /**
   * Layering of the air: x = scale height of the haze (m; it thins with altitude),
   * y = density of the low mist at sea level (1/m), z = the mist's scale height (m).
   */
  layers: { x: 1400, y: 0.00012, z: 55 },
};

/**
 * Light from a lamp scattered toward the eye along a line of sight of length `reach`, in plain
 * even air: the closed form of the inverse-square integral. `to` is the lamp from the eye.
 */
export const AIRLIGHT_GLSL = /* glsl */ `
float lampAirlight( vec3 to, vec3 dir, float reach ) {
  float along = dot( to, dir );
  // Never nearer than the fireball's own size, so it does not blow up behind it.
  float off = sqrt( max( dot( to, to ) - along * along, 0.0 ) + 1.4e6 );
  return ( atan( ( reach - along ) / off ) + atan( along / off ) ) / off * 1000.0;
}
`;

/** Normalised Rayleigh phase and a forward aerosol lobe, shared by the sky,
 * its reflections and the in-scattered sunlight over distant terrain. */
export const SCATTER_GLSL = /* glsl */ `
#ifndef AIR_PHASE
#define AIR_PHASE
float rayleighPhase(float mu) { return 0.75 * (1.0 + mu * mu); }
float aerosolPhase(float mu) {
  const float g = 0.76;
  float q = max(1.0 + g * g - 2.0 * g * mu, 0.01);
  return (1.0 - g * g) * inversesqrt(q) / q;
}
#endif
`;

let patched = false;

/** Install the sun-lit fog. Must run before any fogged material is created. */
export function installAtmosphere(): void {
  if (patched) return;
  patched = true;
  const extra = {
    fogSunDir: { value: FOG_SUN.dir },
    fogSunColor: { value: FOG_SUN.color },
    fogLayers: { value: FOG_SUN.layers },
    fogLamp: { value: NUKE_FX.lamp },
    fogLampColor: { value: NUKE_FX.lampColor },
  };
  Object.assign(THREE.UniformsLib.fog, extra);
  for (const lib of Object.values(THREE.ShaderLib)) {
    if (lib.uniforms && 'fogColor' in lib.uniforms) Object.assign(lib.uniforms, extra);
  }
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  installShadowFade(C);
  C.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogDir;
#endif
`;
  C.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  // View-space position turned back into a world-space direction (the view matrix is orthonormal).
  vFogDir = ( vec4( mvPosition.xyz, 0.0 ) * viewMatrix ).xyz;
#endif
`;
  C.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  uniform vec3 fogSunDir;
  uniform vec3 fogSunColor;
  uniform vec3 fogLayers;
  uniform vec4 fogLamp;
  uniform vec3 fogLampColor;
  varying float vFogDepth;
  varying vec3 vFogDir;
  ${AIRLIGHT_GLSL}
  ${SCATTER_GLSL}
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif
`;
  C.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    // Haze thins with height: scale the classic exp2 fog by the mean density along the
    // ray (relative to the air ~100 m up, where it was tuned), so valleys and the sea
    // are hazy while peaks seen from altitude stand out clear.
    float fogDist = length( vFogDir );
    float fogY0 = max( cameraPosition.y, 0.0 );
    float fogY1 = max( cameraPosition.y + vFogDir.y, 0.0 );
    float fogDy = fogY1 - fogY0;
    float fogH = fogLayers.x;
    float fogMean = abs( fogDy ) > 1.0
      ? fogH * ( exp( - fogY0 / fogH ) - exp( - fogY1 / fogH ) ) / fogDy
      : exp( - fogY0 / fogH );
    float fogFD = fogDensity * fogDist;
    float fogFactor = 1.0 - exp( - fogFD * fogFD * clamp( fogMean * exp( 100.0 / fogH ), 0.15, 1.2 ) );
    // Whatever the height, the far edge of the world still melts into the sky.
    fogFactor = max( fogFactor, smoothstep( 0.62, 1.0, fogFD * 0.5 ) );
    // Low mist: a thin dense layer hugging the sea and the valley floors.
    float fogHm = fogLayers.z;
    float mistMean = abs( fogDy ) > 0.5
      ? fogHm * ( exp( - fogY0 / fogHm ) - exp( - fogY1 / fogHm ) ) / fogDy
      : exp( - fogY0 / fogHm );
    fogFactor = 1.0 - ( 1.0 - fogFactor ) * exp( - fogLayers.y * mistMean * fogDist );
    // Outdoor haze toward the sun is lit by it: the same glow the sky dome draws at the horizon.
    float fogMu = dot( vFogDir / max( fogDist, 1e-3 ), fogSunDir );
    vec3 fogCol = fogColor + fogSunColor * ( 0.042 * aerosolPhase(fogMu) );
    // More blue in the air between ridges. Fade back to the horizon colour
    // at the far clip so the outer terrain edge remains invisible.
    fogCol += vec3(0.014, 0.044, 0.108) * fogSunColor * rayleighPhase(fogMu) * (1.0 - fogFactor);
  #else
    // Linear fog is the indoor hangar: no sun in there.
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
    vec3 fogCol = fogColor;
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogCol, fogFactor );
  #ifdef FOG_EXP2
    // A nuclear fireball lights up the air itself: its light scattered into this line of sight.
    if ( fogLamp.w > 0.0 ) gl_FragColor.rgb += fogLampColor * lampAirlight( fogLamp.xyz - cameraPosition, vFogDir / max( fogDist, 1e-3 ), fogDist ) * fogLamp.w;
  #endif
#endif
`;
}

/**
 * Fade the sun's shadows out toward the edge of the shadow map, so the map's border
 * never shows as a line across the ground when it is fitted wide around the view.
 */
function installShadowFade(C: Record<string, string>): void {
  const src = C.shadowmap_pars_fragment;
  const cut = src.indexOf('getPointShadow');
  const head = cut < 0 ? src : src.slice(0, cut);
  const tail = cut < 0 ? '' : src.slice(cut);
  const plain = 'return mix( 1.0, shadow, shadowIntensity );';
  if (!head.includes(plain)) return;
  C.shadowmap_pars_fragment = head.split(plain).join(`{
      vec2 shadowEdge = abs( shadowCoord.xy * 2.0 - 1.0 );
      float shadowFade = 1.0 - smoothstep( 0.8, 0.97, max( shadowEdge.x, shadowEdge.y ) );
      return mix( 1.0, shadow, shadowIntensity * shadowFade );
    }`) + tail;
}

/** Set the sun used by the fog (world direction, and its in-scatter colour already scaled for cloud and dusk). */
export function setFogSun(dir: THREE.Vector3, color: THREE.Color, strength: number): void {
  FOG_SUN.dir.x = dir.x;
  FOG_SUN.dir.y = dir.y;
  FOG_SUN.dir.z = dir.z;
  FOG_SUN.color.x = color.r * strength;
  FOG_SUN.color.y = color.g * strength;
  FOG_SUN.color.z = color.b * strength;
}

/** Set how the haze thins with height and how thick the low mist lies (see FOG_SUN.layers). */
export function setFogLayers(hazeHeight: number, mistDensity: number, mistHeight: number): void {
  FOG_SUN.layers.x = hazeHeight;
  FOG_SUN.layers.y = mistDensity;
  FOG_SUN.layers.z = mistHeight;
}
