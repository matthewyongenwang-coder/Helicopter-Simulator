import * as THREE from 'three';

/** Look of the post-processing. */
export const POST = {
  /** Linear brightness where bloom starts, and the width of its soft knee. */
  bloomThreshold: 1.1,
  bloomKnee: 0.6,
  bloomStrength: 0.4,
  /** Spread of each upsample, in source texels. */
  bloomRadius: 1.0,
  shaftStrength: 0.42,
  vignette: 0.32,
  saturation: 1.1,
  contrast: 1.06,
  /** Colour fringe at the screen edge, in pixels at 1080p. */
  aberration: 1.2,
};

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

// 13-tap downsample (Jimenez 2014). The first pass also thresholds and uses a Karis
// average so single bright pixels (glints, sparks) do not flicker.
const DOWN_FRAG = /* glsl */ `
  uniform sampler2D tSrc;
  uniform vec2 uTexel;
  uniform float uFirst;
  uniform vec2 uThreshold;
  varying vec2 vUv;
  vec3 s(float x, float y) { return texture2D(tSrc, vUv + vec2(x, y) * uTexel).rgb; }
  float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
  vec3 kavg(vec3 a, vec3 b, vec3 c, vec3 d) {
    float wa = 1.0 / (1.0 + luma(a)), wb = 1.0 / (1.0 + luma(b)), wc = 1.0 / (1.0 + luma(c)), wd = 1.0 / (1.0 + luma(d));
    return (a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd);
  }
  void main() {
    vec3 a = s(-2.0, 2.0), b = s(0.0, 2.0), c = s(2.0, 2.0);
    vec3 d = s(-2.0, 0.0), e = s(0.0, 0.0), f = s(2.0, 0.0);
    vec3 g = s(-2.0, -2.0), h = s(0.0, -2.0), i = s(2.0, -2.0);
    vec3 j = s(-1.0, 1.0), k = s(1.0, 1.0), l = s(-1.0, -1.0), m = s(1.0, -1.0);
    vec3 col;
    if (uFirst > 0.5) {
      col = kavg(j, k, l, m) * 0.5
        + (kavg(a, b, d, e) + kavg(b, c, e, f) + kavg(d, e, g, h) + kavg(e, f, h, i)) * 0.125;
      // Soft threshold: a quadratic knee below the threshold, linear above.
      float br = max(col.r, max(col.g, col.b));
      float knee = uThreshold.y;
      float rq = clamp(br - uThreshold.x + knee, 0.0, 2.0 * knee);
      rq = rq * rq / (4.0 * knee + 1e-5);
      col *= max(rq, br - uThreshold.x) / max(br, 1e-5);
      col = min(col, vec3(60.0));
    } else {
      col = (j + k + l + m) * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + e * 0.125;
    }
    gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
  }`;

// 3×3 tent upsample, added onto the next larger level.
const UP_FRAG = /* glsl */ `
  uniform sampler2D tSrc;
  uniform vec2 uTexel;
  uniform float uRadius;
  varying vec2 vUv;
  vec3 s(float x, float y) { return texture2D(tSrc, vUv + vec2(x, y) * uTexel * uRadius).rgb; }
  void main() {
    vec3 c = s(-1.0, 1.0) + s(1.0, 1.0) + s(-1.0, -1.0) + s(1.0, -1.0)
      + (s(0.0, 1.0) + s(-1.0, 0.0) + s(1.0, 0.0) + s(0.0, -1.0)) * 2.0
      + s(0.0, 0.0) * 4.0;
    gl_FragColor = vec4(c / 16.0, 1.0);
  }`;

// Sun shafts: keep only the bright sky close to the sun, then smear it toward the sun.
const SHAFT_MASK_FRAG = /* glsl */ `
  uniform sampler2D tSrc;
  uniform vec2 uSun;
  uniform float uAspect;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tSrc, vUv).rgb;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec2 d = (vUv - uSun) * vec2(uAspect, 1.0);
    float near = 1.0 - smoothstep(0.0, 0.42, length(d));
    float bright = smoothstep(0.85, 2.2, l);
    gl_FragColor = vec4(c / max(l, 1e-3) * bright * near, 1.0);
  }`;

const SHAFT_BLUR_FRAG = /* glsl */ `
  uniform sampler2D tSrc;
  uniform vec2 uSun;
  varying vec2 vUv;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  void main() {
    const int N = 48;
    vec2 delta = (vUv - uSun) * (0.92 / float(N));
    vec2 uv = vUv - delta * hash(gl_FragCoord.xy);
    float decay = 1.0;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < N; i++) {
      acc += texture2D(tSrc, uv).rgb * decay;
      decay *= 0.955;
      uv -= delta;
    }
    gl_FragColor = vec4(acc / float(N) * 3.0, 1.0);
  }`;

const COMPOSITE_FRAG = /* glsl */ `
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform sampler2D tShafts;
  uniform float uBloom, uShafts, uExposure, uVignette, uSaturation, uContrast, uAberration, uTime, uFlash;
  uniform vec3 uShaftColor;
  uniform vec2 uRes;
  varying vec2 vUv;

  vec3 RRTAndODTFit(vec3 v) {
    vec3 a = v * (v + 0.0245786) - 0.000090537;
    vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
  }
  vec3 aces(vec3 c) {
    const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
    const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
    c = IN * (c / 0.6);
    c = RRTAndODTFit(c);
    return clamp(OUT * c, 0.0, 1.0);
  }
  vec3 toSRGB(vec3 c) {
    return mix(pow(c, vec3(1.0 / 2.4)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
  }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

  void main() {
    vec2 fromC = vUv - 0.5;
    // Lens: a faint colour fringe that grows toward the corners.
    vec2 ab = fromC * dot(fromC, fromC) * 4.0 * uAberration * (uRes.y / 1080.0) / uRes;
    vec3 col;
    col.r = texture2D(tScene, vUv - ab).r;
    col.g = texture2D(tScene, vUv).g;
    col.b = texture2D(tScene, vUv + ab).b;
    col += texture2D(tBloom, vUv).rgb * uBloom;
    col += texture2D(tShafts, vUv).rgb * uShaftColor * uShafts;
    col += uFlash * vec3(1.0, 0.86, 0.66);
    col = aces(col * uExposure);
    // Grade: a gentle S-curve, a little more colour, warm highlights and cool shadows.
    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(l), col, uSaturation);
    col = clamp((col - 0.5) * uContrast + 0.5, 0.0, 1.0);
    col *= mix(vec3(0.965, 0.99, 1.04), vec3(1.035, 1.0, 0.955), smoothstep(0.05, 0.7, l));
    vec2 v = fromC * vec2(uRes.x / uRes.y, 1.0);
    col *= 1.0 - uVignette * smoothstep(0.35, 1.05, length(v));
    col = toSRGB(clamp(col, 0.0, 1.0));
    // Dither away banding in the sky and the smoke.
    col += (hash(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) / 255.0 * 1.5;
    gl_FragColor = vec4(col, 1.0);
  }`;

export interface PostFrame {
  dt: number;
  exposure: number;
  /** Sun position on screen (0–1 uv) and how strongly it lights the haze (0 when hidden). */
  sunUv: THREE.Vector2;
  sunAmount: number;
  sunColor: THREE.Color;
  /** A white-orange flash over the whole frame, linear. */
  flash: number;
}

/**
 * HDR pipeline: the scene is drawn into a linear half-float target, then
 * bloomed (a mip chain, so bright fire and the sun glow wide and soft), given
 * sun shafts, tone-mapped with ACES, graded and dithered to the screen.
 */
export class PostFX {
  readonly target: THREE.WebGLRenderTarget;
  private mips: THREE.WebGLRenderTarget[] = [];
  private shaftA: THREE.WebGLRenderTarget;
  private shaftB: THREE.WebGLRenderTarget;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh;
  private down: THREE.ShaderMaterial;
  private up: THREE.ShaderMaterial;
  private mask: THREE.ShaderMaterial;
  private blur: THREE.ShaderMaterial;
  private comp: THREE.ShaderMaterial;
  private size = new THREE.Vector2();
  private time = 0;

  constructor(private renderer: THREE.WebGLRenderer, samples: number, private levels = 6) {
    const opts = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples, depthBuffer: true });
    for (let i = 0; i < levels; i++) this.mips.push(new THREE.WebGLRenderTarget(1, 1, opts));
    this.shaftA = new THREE.WebGLRenderTarget(1, 1, opts);
    this.shaftB = new THREE.WebGLRenderTarget(1, 1, opts);
    const mat = (frag: string, uniforms: Record<string, THREE.IUniform>, blending: THREE.Blending = THREE.NoBlending) =>
      new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false, blending, toneMapped: false });
    this.down = mat(DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 }, uThreshold: { value: new THREE.Vector2() } });
    this.up = mat(UP_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uRadius: { value: 1 } }, THREE.AdditiveBlending);
    this.mask = mat(SHAFT_MASK_FRAG, { tSrc: { value: null }, uSun: { value: new THREE.Vector2() }, uAspect: { value: 1 } });
    this.blur = mat(SHAFT_BLUR_FRAG, { tSrc: { value: null }, uSun: { value: new THREE.Vector2() } });
    this.comp = mat(COMPOSITE_FRAG, {
      tScene: { value: this.target.texture },
      tBloom: { value: this.mips[0].texture },
      tShafts: { value: this.shaftB.texture },
      uBloom: { value: POST.bloomStrength },
      uShafts: { value: 0 },
      uShaftColor: { value: new THREE.Color() },
      uExposure: { value: 1 },
      uVignette: { value: POST.vignette },
      uSaturation: { value: POST.saturation },
      uContrast: { value: POST.contrast },
      uAberration: { value: POST.aberration },
      uTime: { value: 0 },
      uFlash: { value: 0 },
      uRes: { value: new THREE.Vector2(1, 1) },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.comp);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  private resize(): void {
    this.renderer.getDrawingBufferSize(this.size);
    const w = Math.max(1, this.size.x), h = Math.max(1, this.size.y);
    if (this.target.width === w && this.target.height === h) return;
    this.target.setSize(w, h);
    let mw = w, mh = h;
    for (const m of this.mips) {
      mw = Math.max(1, Math.floor(mw / 2));
      mh = Math.max(1, Math.floor(mh / 2));
      m.setSize(mw, mh);
    }
    const sw = Math.max(1, Math.floor(w / 4)), sh = Math.max(1, Math.floor(h / 4));
    this.shaftA.setSize(sw, sh);
    this.shaftB.setSize(sw, sh);
  }

  private pass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null, clear = true): void {
    const r = this.renderer;
    this.quad.material = material;
    r.setRenderTarget(target);
    if (clear) r.clear(true, false, false);
    r.render(this.scene, this.camera);
  }

  render(scene: THREE.Scene, camera: THREE.Camera, f: PostFrame): void {
    const r = this.renderer;
    this.resize();
    this.time += f.dt;
    const autoClear = r.autoClear;

    r.setRenderTarget(this.target);
    r.render(scene, camera);
    r.autoClear = false;

    // Bloom: down the chain, then back up adding each level onto the one above.
    const d = this.down.uniforms;
    d.uThreshold.value.set(POST.bloomThreshold, POST.bloomKnee);
    let src: THREE.WebGLRenderTarget = this.target;
    for (let i = 0; i < this.levels; i++) {
      d.tSrc.value = src.texture;
      d.uTexel.value.set(1 / src.width, 1 / src.height);
      d.uFirst.value = i === 0 ? 1 : 0;
      this.pass(this.down, this.mips[i]);
      src = this.mips[i];
    }
    const u = this.up.uniforms;
    u.uRadius.value = POST.bloomRadius;
    for (let i = this.levels - 1; i > 0; i--) {
      const s = this.mips[i];
      u.tSrc.value = s.texture;
      u.uTexel.value.set(1 / s.width, 1 / s.height);
      this.pass(this.up, this.mips[i - 1], false);
    }

    // Sun shafts, only while the sun is up and roughly in view.
    const shafts = f.sunAmount > 0.01;
    if (shafts) {
      this.mask.uniforms.tSrc.value = this.target.texture;
      this.mask.uniforms.uSun.value.copy(f.sunUv);
      this.mask.uniforms.uAspect.value = this.size.x / Math.max(1, this.size.y);
      this.pass(this.mask, this.shaftA);
      this.blur.uniforms.tSrc.value = this.shaftA.texture;
      this.blur.uniforms.uSun.value.copy(f.sunUv);
      this.pass(this.blur, this.shaftB);
    }

    const c = this.comp.uniforms;
    c.uShafts.value = shafts ? POST.shaftStrength * f.sunAmount : 0;
    c.uShaftColor.value.copy(f.sunColor);
    c.uExposure.value = f.exposure;
    c.uTime.value = this.time;
    c.uFlash.value = f.flash;
    c.uRes.value.copy(this.size);
    this.pass(this.comp, null);
    r.autoClear = autoClear;
  }

  dispose(): void {
    this.target.dispose();
    for (const m of this.mips) m.dispose();
    this.shaftA.dispose();
    this.shaftB.dispose();
    for (const m of [this.down, this.up, this.mask, this.blur, this.comp]) m.dispose();
  }
}
