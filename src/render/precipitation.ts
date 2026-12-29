import * as THREE from 'three';
import type { Engine } from './engine';
import type { EffectsFrame } from './effects';

const BOX = 90;

/** A fixed seed per drop, evaluated on the GPU. Only the displacement of
 * the whole field needs integrating when the wind or camera velocity changes. */
export class Precipitation {
  private readonly offset = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly light = new THREE.Color();
  private readonly opacity = { value: 0 };
  private readonly size = { value: 1 };
  readonly rain: THREE.LineSegments;
  readonly snow: THREE.Points;
  private readonly count: number;

  constructor(private engine: Engine) {
    this.count = engine.qualityName === 'low' ? 1800 : engine.qualityName === 'medium' ? 3600 : 6000;
    const material = (snow: boolean) => new THREE.ShaderMaterial({
      defines: snow ? { SNOW: 1 } : {},
      transparent: true, depthWrite: false,
      uniforms: {
        uOffset: { value: this.offset }, uVelocity: { value: this.velocity },
        uLight: { value: this.light }, uOpacity: this.opacity, uSize: this.size,
        uTime: engine.timeUniform,
      },
      vertexShader: /* glsl */ `
        uniform vec3 uOffset, uVelocity;
        uniform float uTime, uSize;
        varying float vAlpha;
        const float box = ${BOX.toFixed(1)};
        void main() {
          #ifdef SNOW
            float id = float(gl_VertexID);
          #else
            float id = float(gl_VertexID / 2);
          #endif
          vec3 seed = fract((id + 1.0) * vec3(0.1031, 0.1030, 0.0973));
          seed += dot(seed, seed.yzx + 33.33);
          seed = fract((seed.xxy + seed.yzz) * seed.zyx);
          vec3 p = seed * box + uOffset;
          #ifdef SNOW
            p.xz += vec2(sin(uTime * 1.3 + id), cos(uTime * 1.1 + id * 1.7)) * 0.5;
          #endif
          p = mod(p, box) - 0.5 * box;
          vAlpha = smoothstep(0.8, 3.0, length(p)) * (1.0 - smoothstep(36.0, 45.0, length(p)));
          #ifndef SNOW
            float tail = float(gl_VertexID % 2);
            p -= uVelocity * tail / 30.0;
            vAlpha *= 1.45 - tail * 0.9;
          #endif
          vec4 view = viewMatrix * vec4(p + modelMatrix[3].xyz, 1.0);
          #ifdef SNOW
            gl_PointSize = clamp(uSize * (0.65 + 0.7 * seed.y) / max(0.5, -view.z), 1.0, 10.0);
          #endif
          gl_Position = projectionMatrix * view;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uLight;
        uniform float uOpacity;
        varying float vAlpha;
        void main() {
          float a = uOpacity * vAlpha;
          #ifdef SNOW
            a *= 1.0 - smoothstep(0.24, 0.5, length(gl_PointCoord - 0.5));
          #endif
          gl_FragColor = vec4(uLight, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    // gl_VertexID needs only a draw range. No position buffers to rewrite.
    this.rain = new THREE.LineSegments(new THREE.BufferGeometry(), material(false));
    this.snow = new THREE.Points(new THREE.BufferGeometry(), material(true));
    for (const obj of [this.rain, this.snow]) {
      obj.geometry.setDrawRange(0, 0);
      obj.frustumCulled = false;
      obj.visible = false;
      obj.renderOrder = 40;
      engine.scene.add(obj);
    }
  }

  update(f: EffectsFrame): void {
    this.rain.visible = !f.snow && f.precip > 0.02;
    this.snow.visible = f.snow && f.precip > 0.02;
    if (!this.rain.visible && !this.snow.visible) return;
    this.velocity.set(f.windX - f.camVX, -(f.snow ? 1.3 : 9.5) - f.camVY, f.windZ - f.camVZ);
    const p = this.offset.addScaledVector(this.velocity, f.dt);
    p.set(p.x % BOX, p.y % BOX, p.z % BOX);
    const obj = f.snow ? this.snow : this.rain;
    obj.position.copy(this.engine.camera.position);
    obj.geometry.setDrawRange(0, Math.floor(this.count * f.precip) * (f.snow ? 1 : 2));
    if (f.snow) {
      this.size.value = 0.05 * this.engine.canvas.height * (this.engine.postfx ? this.engine.resolution.scale : 1);
      this.opacity.value = 0.85;
      this.light.setScalar(0.3 + 0.7 * f.daylight);
    } else {
      this.opacity.value = 0.18 + 0.25 * f.precip;
      this.light.setRGB(0.55, 0.6, 0.66).multiplyScalar(0.25 + 0.75 * f.daylight);
    }
  }
}
