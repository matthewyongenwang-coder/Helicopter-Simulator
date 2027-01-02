import * as THREE from 'three';
import { noiseUniforms, NOISE_GLSL } from './noise';
import type { Engine } from './engine';
import { SKY_GLSL, type Sky } from './sky';

/**
 * One large plane at sea level that follows the camera. Waves are analytic
 * (summed directional sines evaluated per pixel), with fresnel reflection and a
 * sun glint. On Medium and High the scene is drawn mirrored in the sea
 * plane every few frames, so the water reflects the shore, the hills, the city and the clouds;
 * otherwise (and past the reflection's edges) it reflects the sky function.
 */
export class Water {
  readonly mesh: THREE.Mesh;
  private uniforms: Record<string, THREE.IUniform>;

  constructor(private engine: Engine, sky: Sky) {
    this.uniforms = {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      ...sky.uniforms,
      ...noiseUniforms(),
      uTime: engine.timeUniform,
      uOffset: engine.originUniform,
      uDeep: { value: Water.DEEP },
      uScatter: { value: new THREE.Color(0.03, 0.2, 0.2) },
      uDaylight: { value: 1 },
      uWind: { value: new THREE.Vector2(1, 0.3).normalize() },
      uChop: { value: 1 },
      tReflect: { value: null },
      uReflectMatrix: { value: new THREE.Matrix4() },
      uReflectOn: { value: 0 },
    };
    const octaves = engine.quality.waterDetail;
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      fog: true,
      depthWrite: false,
      defines: { WAVES: octaves },
      vertexShader: /* glsl */ `
        uniform vec2 uOffset;
        varying vec3 vWorld;
        varying vec2 vWave;
        #include <fog_pars_vertex>
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          vWave = wp.xz + uOffset;
          vec4 mvPosition = viewMatrix * wp;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        ${SKY_GLSL}
        ${NOISE_GLSL}
        uniform float uTime;
        uniform vec3 uDeep;
        uniform vec3 uScatter;
        uniform float uDaylight;
        uniform vec2 uWind;
        uniform float uChop;
        uniform sampler2D tReflect;
        uniform mat4 uReflectMatrix;
        uniform float uReflectOn;
        varying vec3 vWorld;
        varying vec2 vWave;
        #include <fog_pars_fragment>

        // Slope of the wave field: a sum of directional waves, each faded out
        // once it is too fine to resolve at this distance.
        vec2 waveSlope(vec2 p, float px) {
          vec2 g = vec2(0.0);
          float L = 83.0, A = 0.34, ang = 0.0;
          for (int i = 0; i < WAVES; i++) {
            vec2 dir = vec2(uWind.x * cos(ang) - uWind.y * sin(ang), uWind.x * sin(ang) + uWind.y * cos(ang));
            float k = 6.2831853 / L;
            // Drop a wave once a pixel covers more than a quarter of its length.
            float fade = clamp((L / px - 4.0) / 6.0, 0.0, 1.0);
            // Bend the wave fronts a little so they do not read as ruled lines.
            vec2 q = p + 0.35 * L * vec2(sin(p.y * k * 0.37 + float(i)), cos(p.x * k * 0.41 - float(i) * 2.0));
            float ph = dot(dir, q) * k + uTime * sqrt(9.81 * k) + float(i) * 1.7;
            g += dir * (A * k * cos(ph)) * fade;
            L *= 0.53; A *= 0.56;
            ang += (mod(float(i), 2.0) < 0.5 ? 1.0 : -1.0) * (0.55 + 0.33 * float(i));
          }
          return g * uChop;
        }

        void main() {
          vec3 toCam = cameraPosition - vWorld;
          float dist = length(toCam);
          vec3 V = toCam / dist;
          float px = max(length(dFdx(vWave)), length(dFdy(vWave)));
          // Mip-filtered capillary waves ride the slower swell. Two drifting scales
          // keep reflected shorelines broken up even at low wind speeds.
          vec2 wind = uWind * uTime;
          vec4 swell = texture2D(uRelief, (vWave - wind * 1.25) / 128.0);
          vec2 ripple = texture2D(uRelief, (vWave.yx + wind.yx * 0.55) / 16.0).gr;
          vec2 sl = waveSlope(vWave, px);
          float breeze = clamp(0.3 + uChop * 0.72, 0.4, 1.8);
          sl += clamp(0.022 * swell.rg + 0.029 * ripple, -0.28, 0.28) * breeze;
          #if WAVES > 3
            vec2 capillary = texture2D(uRelief, (vWave - wind * 0.27) / 4.0).rg;
            sl += clamp(capillary * 0.019, -0.13, 0.13) * breeze;
          #endif
          vec3 N = normalize(vec3(-sl.x, 1.0, -sl.y));
          float ndv = max(dot(N, V), 0.0);
          float F = 0.035 + 0.965 * pow(1.0 - ndv, 4.2);
          vec3 R = reflect(-V, N);
          R.y = abs(R.y) + 0.02;
          vec3 refl = skyColor(normalize(R));
          if (uReflectOn > 0.5) {
            // The mirrored scene, pushed about by the wave slope (less with distance, where
            // the waves are finer than a pixel and the image would only shimmer).
            vec4 rc = uReflectMatrix * vec4(vWorld, 1.0);
            vec2 ruv = rc.xy / rc.w + sl * (0.05 / (1.0 + dist * 0.0015));
            vec2 edge = smoothstep(vec2(0.0), vec2(0.04), ruv) * (1.0 - smoothstep(vec2(0.96), vec2(1.0), ruv));
            vec3 mirror = texture2D(tReflect, clamp(ruv, 0.001, 0.999)).rgb;
            refl = mix(refl, mirror, edge.x * edge.y);
          }
          // Water body colour: darker looking straight down, lighter on wave faces toward the sun.
          float facing = max(dot(N, uSunDir), 0.0);
          vec3 body = (uDeep + uScatter * (0.045 + 0.24 * swell.b) * facing) * (0.2 + 0.8 * uDaylight);
          vec3 col = mix(body, refl, F);
          // Sun glint: a hot core that blooms, over a broader sheen on the wave faces.
          float rs = max(dot(normalize(R), uSunDir), 0.0);
          float glint = smoothstep(0.12, 2.5, px);
          float spec = pow(rs, mix(1700.0, 230.0, glint)) * mix(7.0, 0.96, glint) + pow(rs, 88.0) * 0.12;
          col += uSunColor * spec * (1.0 - uOvercast);
          // Whitecaps on steep crests when the sea is rough.
          float steep = length(sl);
          float foam = smoothstep(0.15, 0.34, steep) * smoothstep(0.39, 0.72, swell.b) * smoothstep(0.5, 1.8, uChop) * (1.0 - smoothstep(300.0, 2500.0, dist));
          col = mix(col, vec3(0.85, 0.9, 0.92) * (0.1 + 0.9 * uDaylight), foam * 0.6);
          float alpha = mix(0.38, 1.0, clamp(F * 1.8 + foam + spec, 0.0, 1.0));
          alpha = max(alpha, smoothstep(550.0, 2600.0, dist));
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
    });
    const geo = new THREE.PlaneGeometry(1, 1, 1, 1);
    geo.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    engine.scene.add(this.mesh);

    // A dark floor far below, so deep water looks the same whether or not a sea-bed
    // chunk happens to be loaded under it.
    this.floorMat = new THREE.MeshBasicMaterial({ color: 0x000000, fog: true });
    this.floor = new THREE.Mesh(geo, this.floorMat);
    this.floor.frustumCulled = false;
    engine.scene.add(this.floor);
    engine.onRebase(() => {
      // A cached projection refers to the old coordinate system.
      this.viewCheck = this.reflectFrame = 0;
    });
    engine.beforeRender(() => this.renderReflection());
  }

  private floor: THREE.Mesh;
  private floorMat: THREE.MeshBasicMaterial;
  private reflectTarget: THREE.WebGLRenderTarget | null = null;
  /** World ground height, so the reflection is drawn only while some sea or lake is in view. */
  heightAt: ((x: number, z: number) => number) | null = null;
  private waterInView = true;
  private viewCheck = 0;
  private reflectFrame = 0;
  private readonly ray = new THREE.Vector3();
  private mirrorCam = new THREE.PerspectiveCamera();
  private readonly seaPlane = [new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.05)];
  private readonly tmp = { fwd: new THREE.Vector3(), up: new THREE.Vector3(), size: new THREE.Vector2() };
  private static readonly BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

  /**
   * Draw the scene mirrored in the sea plane into a reduced-size target. The mirror
   * camera sits as far below the surface as the camera is above it; everything under
   * the surface is clipped away, and the shadow maps from the main frame are reused.
   */
  private renderReflection(): void {
    const e = this.engine, scale = e.relief >= 1 ? 0 : e.quality.reflectionScale;
    const cam = e.camera, u = this.uniforms;
    const on = scale > 0 && this.mesh.visible && cam.position.y > 0.5;
    u.uReflectOn.value = on ? 1 : 0;
    if (!on) {
      this.viewCheck = this.reflectFrame = 0;
      if (scale <= 0 && this.reflectTarget) {
        this.reflectTarget.dispose();
        this.reflectTarget = null;
      }
      return;
    }
    // Is any water in view? Cast a coarse grid of rays from the camera to the sea plane
    // a few times a second (hills in between are ignored: this only has to be cautious).
    if (this.heightAt && --this.viewCheck <= 0) {
      this.viewCheck = 12;
      this.waterInView = false;
      const o = e.origin;
      for (let j = 0; j < 6 && !this.waterInView; j++) {
        for (let i = 0; i < 9; i++) {
          this.ray.set((i / 8) * 2 - 1, -1 + (j / 5) * 1.02, 0.5).unproject(cam).sub(cam.position).normalize();
          if (this.ray.y > -1e-3) continue;
          const t = Math.min(-cam.position.y / this.ray.y, e.quality.viewDistance);
          const x = cam.position.x + this.ray.x * t + o.x, z = cam.position.z + this.ray.z * t + o.z;
          if (this.heightAt(x, z) < 0.5) { this.waterInView = true; break; }
        }
      }
    }
    if (!this.waterInView) {
      this.reflectFrame = 0;
      u.uReflectOn.value = 0;
      return;
    }
    // Keep the projection with its texture between updates. Refresh immediately
    // when water returns to view, even after a camera cut.
    const interval = e.qualityName === 'high' ? 2 : 3;
    if (this.reflectFrame++ % interval !== 0 && this.reflectTarget) return;
    const r = e.renderer;
    r.getDrawingBufferSize(this.tmp.size);
    const w = Math.max(1, Math.floor(this.tmp.size.x * scale)), h = Math.max(1, Math.floor(this.tmp.size.y * scale));
    if (!this.reflectTarget) {
      this.reflectTarget = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: true });
      u.tReflect.value = this.reflectTarget.texture;
    } else if (this.reflectTarget.width !== w || this.reflectTarget.height !== h) this.reflectTarget.setSize(w, h);

    // Mirror camera: position, view direction and up all reflected in y = 0.
    const m = this.mirrorCam, t = this.tmp;
    if (m.fov !== cam.fov || m.aspect !== cam.aspect || m.near !== cam.near || m.far !== cam.far) {
      m.fov = cam.fov; m.aspect = cam.aspect; m.near = cam.near; m.far = cam.far;
      m.updateProjectionMatrix();
    }
    cam.getWorldDirection(t.fwd);
    t.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    m.position.set(cam.position.x, -cam.position.y, cam.position.z);
    m.up.set(t.up.x, -t.up.y, t.up.z);
    m.lookAt(m.position.x + t.fwd.x, m.position.y - t.fwd.y, m.position.z + t.fwd.z);
    m.updateMatrixWorld();
    u.uReflectMatrix.value.copy(Water.BIAS).multiply(m.projectionMatrix).multiply(m.matrixWorldInverse);

    const prevTarget = r.getRenderTarget();
    const shadowAuto = r.shadowMap.autoUpdate, planes = r.clippingPlanes;
    this.mesh.visible = false;
    this.floor.visible = false;
    r.shadowMap.autoUpdate = false;
    r.clippingPlanes = this.seaPlane;
    r.setRenderTarget(this.reflectTarget);
    r.clear();
    r.render(e.scene, m);
    r.setRenderTarget(prevTarget);
    r.clippingPlanes = planes;
    r.shadowMap.autoUpdate = shadowAuto;
    this.mesh.visible = true;
    this.floor.visible = true;
  }
  /** Linear colour the sea bed fades to with depth. Shared with the terrain shader. */
  static readonly DEEP = new THREE.Color(0.006, 0.067, 0.102);

  setWind(x: number, z: number, chop: number): void {
    const l = Math.hypot(x, z);
    if (l > 0.01) (this.uniforms.uWind.value as THREE.Vector2).set(x / l, z / l);
    this.uniforms.uChop.value = chop;
  }

  update(daylight: number): void {
    const cam = this.engine.camera.position;
    const size = this.engine.quality.viewDistance * 4;
    this.mesh.scale.set(size, 1, size);
    this.mesh.position.set(cam.x, 0, cam.z);
    this.uniforms.uDaylight.value = daylight;
    this.floor.scale.set(size, 1, size);
    this.floor.position.set(cam.x, -40, cam.z);
    this.floorMat.color.copy(Water.DEEP).multiplyScalar(0.08 + 0.92 * daylight);
  }
}
