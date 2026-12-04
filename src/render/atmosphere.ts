import * as THREE from 'three';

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
};

let patched = false;

/** Install the sun-lit fog. Must run before any fogged material is created. */
export function installAtmosphere(): void {
  if (patched) return;
  patched = true;
  const extra = {
    fogSunDir: { value: FOG_SUN.dir },
    fogSunColor: { value: FOG_SUN.color },
  };
  Object.assign(THREE.UniformsLib.fog, extra);
  for (const lib of Object.values(THREE.ShaderLib)) {
    if (lib.uniforms && 'fogColor' in lib.uniforms) Object.assign(lib.uniforms, extra);
  }
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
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
  varying float vFogDepth;
  varying vec3 vFogDir;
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
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
    // Outdoor haze toward the sun is lit by it: the same glow the sky dome draws at the horizon.
    float fogMu = max( dot( normalize( vFogDir ), fogSunDir ), 0.0 );
    vec3 fogCol = fogColor + fogSunColor * ( pow( fogMu, 4.0 ) * 0.2 + pow( fogMu, 24.0 ) * 0.38 );
  #else
    // Linear fog is the indoor hangar: no sun in there.
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
    vec3 fogCol = fogColor;
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogCol, fogFactor );
#endif
`;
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
