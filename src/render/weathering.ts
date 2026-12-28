import * as THREE from 'three';

/**
 * Wear and dirt laid over a finished vehicle in its shader, so every model gets it
 * without new textures: mud and dust thrown up from the ground, thickest low down;
 * a film of dust on the surfaces that face up; rain-run grime streaks down the sides;
 * oily soot on the undersides; and a faint mottling that breaks up flat paint.
 *
 * Positions are measured in the vehicle's own axes, so the dirt stays put as it drives,
 * flies and turns its turret.
 */
import type { FormKind } from '../data/vehicles';

export type WeatherKind = FormKind;

const AMOUNT: Record<WeatherKind, { mud: number; dust: number; streak: number; soot: number; mottle: number; top: number }> = {
  ground: { mud: 0.5, dust: 0.3, streak: 0.2, soot: 0.25, mottle: 0.08, top: 0.32 },
  heli: { mud: 0.18, dust: 0.1, streak: 0.14, soot: 0.3, mottle: 0.06, top: 0.15 },
  jet: { mud: 0.08, dust: 0.05, streak: 0.1, soot: 0.25, mottle: 0.05, top: 0.1 },
};

const GLSL = /* glsl */ `
uniform vec4 uWxBox;
uniform vec4 uWxAmt;
uniform vec2 uWxMore;
uniform vec3 uWxDust;
uniform mat4 uWxRoot;
varying vec3 vWxP;
float wxHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float wxNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(wxHash(i), wxHash(i + vec3(1, 0, 0)), f.x), mix(wxHash(i + vec3(0, 1, 0)), wxHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(wxHash(i + vec3(0, 0, 1)), wxHash(i + vec3(1, 0, 1)), f.x), mix(wxHash(i + vec3(0, 1, 1)), wxHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}`;

/** Weather the opaque painted and metal materials of a finished model under `root`. `bounds`: its size in its own axes, when known. */
export function weather(root: THREE.Object3D, materials: THREE.MeshStandardMaterial[], kind: WeatherKind, bounds?: THREE.Box3): void {
  root.updateMatrixWorld(true);
  const mats = new Set(materials);
  const box = bounds?.clone() ?? new THREE.Box3();
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const v = new THREE.Vector3();
  const meshes: THREE.Mesh[] = [];
  // The bounds in the vehicle's own axes, from the skin itself (not lights or interiors).
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !mats.has(m.material as THREE.MeshStandardMaterial)) return;
    meshes.push(m);
    const pos = m.geometry.getAttribute('position');
    if (!pos || bounds) return;
    const step = Math.max(1, Math.floor(pos.count / 400));
    const toRoot = new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld);
    for (let i = 0; i < pos.count; i += step) box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(toRoot));
  });
  if (box.isEmpty()) return;

  const a = AMOUNT[kind];
  const uRoot = { value: new THREE.Matrix4() };
  const uBox = { value: new THREE.Vector4(box.min.y, box.max.y, 0, 0) };
  const uAmt = { value: new THREE.Vector4(a.mud, a.dust, a.streak, a.soot) };
  const uMore = { value: new THREE.Vector2(a.mottle, a.top) };
  // Dried mud and road dust, in linear light.
  const uDust = { value: new THREE.Color().setRGB(0.52, 0.45, 0.35, THREE.SRGBColorSpace) };

  // Keep the inverse of the vehicle's frame current: once a frame is enough.
  let frame = -1;
  for (const m of meshes) {
    const prev = m.onBeforeRender;
    m.onBeforeRender = function (renderer, ...rest) {
      const f = renderer.info.render.frame;
      if (f !== frame) {
        frame = f;
        uRoot.value.copy(root.matrixWorld).invert();
      }
      prev.call(this, renderer, ...rest);
    };
  }

  for (const mat of mats) {
    // Glass, chrome and see-through parts stay clean.
    if (mat.transparent || (mat.metalness > 0.8 && mat.roughness < 0.2)) continue;
    if (kind === 'ground') mat.defines = { ...mat.defines, ARMOUR_RIM: 1 };
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uWxRoot: uRoot, uWxBox: uBox, uWxAmt: uAmt, uWxMore: uMore, uWxDust: uDust });
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform mat4 uWxRoot;\nvarying vec3 vWxP;')
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          vWxP = (uWxRoot * modelMatrix * vec4(transformed, 1.0)).xyz;`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\n${GLSL}`)
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          {
            float wxH = clamp((vWxP.y - uWxBox.x) / max(uWxBox.y - uWxBox.x, 0.1), 0.0, 1.0);
            // "Up" in the vehicle's own frame, in view space.
            vec3 wxRootUp = normalize((viewMatrix * vec4(inverse(mat3(uWxRoot)) * vec3(0.0, 1.0, 0.0), 0.0)).xyz);
            float wxUp = dot(normal, wxRootUp);
            float wxN1 = wxNoise(vWxP * 1.7);
            float wxN2 = wxNoise(vWxP * 6.3 + 17.0);
            float wxN3 = wxNoise(vWxP * 23.0 + 5.0);
            float wxBreak = wxN1 * 0.6 + wxN2 * 0.3 + wxN3 * 0.1;

            // Mottling: paint faded and touched up unevenly.
            diffuseColor.rgb *= 1.0 + (wxBreak - 0.5) * 2.0 * uWxMore.x;

            // Rain-run streaks: thin vertical bands of grime down the sides.
            float wxCol = wxNoise(vec3(vWxP.x * 9.0, vWxP.y * 0.6, vWxP.z * 9.0));
            float wxStreak = smoothstep(0.55, 0.85, wxCol) * (1.0 - abs(wxUp)) * (0.4 + 0.6 * wxN2);
            diffuseColor.rgb *= 1.0 - wxStreak * uWxAmt.z;

            // Mud and dust thrown up from below: a ragged tide line, splashes above it.
            float wxTide = 0.2 + (wxN1 - 0.5) * 0.16 + (wxN2 - 0.5) * 0.06;
            float wxMud = (1.0 - smoothstep(wxTide - 0.08, wxTide + 0.06, wxH)) * (0.55 + 0.45 * wxN3);
            wxMud += smoothstep(0.8, 0.95, wxN3 * 0.6 + wxN2 * 0.4) * (1.0 - smoothstep(0.0, 0.5, wxH)) * 0.45;
            // Dust settles on surfaces that face up, gathered in patches.
            float wxTop = smoothstep(0.35, 0.9, wxUp) * smoothstep(0.3, 0.75, wxBreak) * uWxMore.y;
            float wxMudA = wxMud * uWxAmt.x;
            float wxDirt = clamp(wxMudA + wxTop + uWxAmt.y * 0.2 * wxBreak, 0.0, 0.8);
            // Wet mud low down is darker than the dry dust on top.
            vec3 wxCol3 = mix(uWxDust, uWxDust * vec3(0.5, 0.46, 0.42), clamp(wxMudA / max(wxDirt, 1e-3), 0.0, 1.0));
            diffuseColor.rgb = mix(diffuseColor.rgb, wxCol3 * (0.75 + 0.4 * wxN2), wxDirt);
            roughnessFactor = mix(roughnessFactor, 0.95, wxDirt);
            metalnessFactor = mix(metalnessFactor, 0.0, wxDirt);

            // Oily soot on the bellies.
            float wxBelly = smoothstep(0.2, 0.85, -wxUp) * (0.5 + 0.5 * wxN1);
            diffuseColor.rgb *= 1.0 - wxBelly * uWxAmt.w;
            roughnessFactor = mix(roughnessFactor, 0.55, wxBelly * uWxAmt.w);
          }`,
        )
        .replace('#include <opaque_fragment>', `#ifdef ARMOUR_RIM
          // Sky reflected at grazing angles on weathered armour. Use the
          // incident irradiance so the rim goes dim in shadow and at night.
          float rim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 5.0);
          outgoingLight += rim * (0.035 * irradiance + 0.07 * reflectedLight.directDiffuse);
        #endif
        #include <opaque_fragment>`);
    };
    mat.needsUpdate = true;
  }
}
