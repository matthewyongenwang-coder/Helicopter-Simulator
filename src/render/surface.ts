import * as THREE from 'three';
import type { Engine } from './engine';
import { groundDetail } from './noise';

/** Ground and paving share one filtered detail lookup, including across tile boundaries. */
export function mapSurface(engine: Engine, mat: THREE.Material, terrain = false): void {
  if (!engine.quality.postfx) return;
  const previous = mat.onBeforeCompile.bind(mat), key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => key + (terrain ? '|earth' : '|paving');
  mat.onBeforeCompile = (shader, renderer) => {
    previous(shader, renderer);
    shader.uniforms.uAggregate = { value: groundDetail() };
    shader.uniforms.uWetness = engine.wetness;
    shader.uniforms.uHullInverse = engine.hullInverse;
    shader.uniforms.uHullSize = engine.hullSize;
    shader.uniforms.uSurfaceOrigin = engine.originUniform;
    shader.fragmentShader = /* glsl */ `
      uniform sampler2D uAggregate;
      uniform float uWetness;
      uniform vec2 uSurfaceOrigin;
      uniform mat4 uHullInverse;
      uniform vec3 uHullSize;
    ` + shader.fragmentShader
      .replace('#include <lights_physical_fragment>', /* glsl */ `
        float cavity = 1.0;
        {
          // Metres in the horizontal plane, independent of road and runway UVs.
          vec3 surfacePoint = cameraPosition - (vec4(vViewPosition, 0.0) * viewMatrix).xyz;
          vec2 uvGround = (surfacePoint.xz + uSurfaceOrigin) / 4.0;
          vec2 dx = dFdx(uvGround), dy = dFdy(uvGround);
          float detail = 1.0 - smoothstep(28.0, 110.0, length(vViewPosition));
          vec4 grain = vec4(0.5, 0.5, 0.78, 1.0);
          if (detail > 0.0) grain = textureGrad(uAggregate, uvGround, dx, dy);
          float wet = uWetness;
          float relief = 0.28;
          ${terrain ? `
            // Snow insulates, grass stays matte. The tide leaves a strip of wet sand.
            float absorb = (1.0 - coverSnow) * (1.0 - 0.6 * turfMask);
            wet = max(wet * absorb, shoreWet);
            relief = mix(0.60, 0.24, coverSnow) * smoothstep(0.3, 0.8, normalize(vWorldN).y);
            roughnessFactor = mix(0.89, 0.68, coverRock);
            roughnessFactor = mix(roughnessFactor, 0.81, coverSnow);
          ` : ''}
          // RG encodes a tangent-space normal. Project its slope onto the surface.
          vec2 xy = (grain.rg * 2.0 - 1.0);
          vec3 slope = mat3(viewMatrix) * vec3(xy.x, 0.0, xy.y) / sqrt(max(0.1, 1.0 - dot(xy, xy)));
          normal = normalize(normal + (slope - normal * dot(slope, normal)) * relief * detail * (1.0 - 0.55 * wet));
          roughnessFactor = clamp(roughnessFactor + (grain.b - 0.78) * detail * (1.0 - 0.5 * wet) - 0.41 * wet, 0.24, 1.0);
          diffuseColor.rgb *= (1.0 - wet * 0.22) * (1.0 + detail * (grain.b - 0.78) * 0.55);
          cavity = mix(1.0, grain.a, detail);
          // The depth buffer cannot see beneath the hull. Attenuate ambient
          // light there, fading with clearance on slopes, jumps and bridges.
          if (uHullSize.x > 0.0 && detail > 0.0) {
            vec3 hull = (uHullInverse * vec4(surfacePoint, 1.0)).xyz;
            vec2 edge = max(abs(hull.xz) - 0.78 * uHullSize.xz, vec2(0.0));
            float gap = abs(hull.y + uHullSize.y);
            cavity *= 1.0 - 0.79 * detail * exp(-1.55 * dot(edge, edge) - 1.9 * gap * gap);
          }
        }
        #include <lights_physical_fragment>`)
      .replace('#include <aomap_fragment>', /* glsl */ `#include <aomap_fragment>
        reflectedLight.indirectDiffuse *= cavity;
        reflectedLight.indirectSpecular *= cavity;`);
  };
}
