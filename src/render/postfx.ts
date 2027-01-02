import * as THREE from 'three';
import { volumeNoise } from './noise';

/** Look of the post-processing. */
export const POST = {
  /** Linear brightness where bloom starts, and the width of its soft knee. */
  bloomThreshold: 1.1,
  bloomKnee: 0.6,
  bloomStrength: 0.4,
  /** Spread of each upsample, in source texels. */
  bloomRadius: 1.0,
  shaftStrength: 0.52,
  vignette: 0.21,
  saturation: 1.06,
  contrast: 1.02,
  /** Lift of the deepest shadows, so shade has something in it (0 none). */
  toe: 0.035,
  /** Maximum blur radius in scene pixels. */
  blurRadius: 3.0,
  /** Ambient occlusion: how dark the creases get (0 none … 1 full), and its reach as a fraction of the distance. */
  aoStrength: 0.85,
  aoRadius: 0.06,
  /** Unsharp mask on the final image, limited so it never rings. */
  sharpen: 0.32,
  /** Sun lens flare: ghosts along the line through the centre, and a starburst on the sun. */
  flare: 1.0,
  /**
   * Eye adaptation. The metered scene luminance that needs no correction (a clear
   * midday view), how hard the eye pulls toward it beyond the dead zone (0 none … 1
   * full), the limits of the correction, and how fast it adapts (1/s, brightening
   * slower than darkening).
   */
  adaptKey: 0.2,
  /** Natural-log band around the key left alone, so ordinary daylight views keep their tuned look. */
  adaptDeadZone: 0.45,
  adaptAmount: 0.5,
  adaptMin: 0.75,
  /** The eye opens up well at night, as a pilot's does, but night still reads as night. */
  adaptMax: 2.3,
  adaptSpeedUp: 0.9,
  adaptSpeedDown: 2.2,
};

/** Per-quality knobs of the post pipeline. */
export interface PostOptions {
  /** MSAA samples of the HDR target. */
  samples: number;
  shaftSamples: number;
  /** AO taps per pixel (0 turns it off). */
  aoSamples: number;
  mistSteps: number;
}

// Inside a loop, textures are read with textureLod. Direct3D's compiler unrolls any loop that picks
// a mip level, which takes it far longer; these textures have only the one level anyway.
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
  uniform sampler2D tDepth;
  uniform float uSkyDepth;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tSrc, vUv).rgb;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec2 d = (vUv - uSun) * vec2(uAspect, 1.0);
    float near = 1.0 - smoothstep(0.0, 0.42, length(d));
    // Only uncovered sky emits rays. This also excludes glints on the fuselage,
    // runway lights and cockpit instruments, with either depth convention.
    float sky = 1.0 - step(1e-7, abs(texture2D(tDepth, vUv).r - uSkyDepth));
    float bright = sky * smoothstep(0.66, 1.95, l);
    gl_FragColor = vec4(c / max(l, 1e-3) * bright * near, 1.0);
  }`;

const SHAFT_BLUR_FRAG = /* glsl */ `
  uniform sampler2D tSrc;
  uniform vec2 uSun;
  varying vec2 vUv;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  void main() {
    const int N = SHAFT_SAMPLES;
    vec2 delta = (vUv - uSun) * (0.92 / float(N));
    vec2 uv = vUv - delta * hash(gl_FragCoord.xy);
    // Keep the integrated brightness constant as sample counts change.
    const float falloff = exp(-2.2 / float(N));
    float decay = 1.0;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < N; i++) {
      acc += textureLod(tSrc, uv, 0.0).rgb * decay;
      decay *= falloff;
      uv -= delta;
    }
    gl_FragColor = vec4(acc * (1.0 - falloff) * 1.55, 1.0);
  }`;

// Reconstruct view-space positions from the scene depth (reversed or not).
const DEPTH_GLSL = /* glsl */ `
  uniform sampler2D tDepth;
  uniform mat4 uProjInv;
  uniform vec2 uDepthToNdc;
  vec3 viewPos(vec2 uv, float depth) {
    vec4 p = uProjInv * vec4(uv * 2.0 - 1.0, depth * uDepthToNdc.x + uDepthToNdc.y, 1.0);
    return p.xyz / p.w;
  }
  vec3 viewPosAt(vec2 uv) { return viewPos(uv, texture2D(tDepth, uv).r); }
  // Depth value of the empty sky (cleared): 0 when reversed, 1 otherwise.
  uniform float uSkyDepth;
  bool isSky(float d) { return abs(d - uSkyDepth) < 1e-7; }
`;

// Scalable ambient obscurance (McGuire 2012) at half resolution. The reach grows with
// distance so creases read at every range: a cockpit's corners up close, streets
// between tower blocks from the air. Writes AO in r and view distance in g for the blur.
const AO_FRAG = /* glsl */ `
  ${DEPTH_GLSL}
  uniform vec2 uTexel;
  uniform float uProjScale;
  uniform float uRadiusFrac;
  varying vec2 vUv;
  float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
  void main() {
    float d0 = texture2D(tDepth, vUv).r;
    // Stay finite in the half-float target. Infinity minus infinity breaks the bilateral blur.
    if (isSky(d0)) { gl_FragColor = vec4(1.0, 64000.0, 0.0, 1.0); return; }
    vec3 P = viewPos(vUv, d0);
    float dist = -P.z;
    // Normal from the depth, taking the nearer neighbour on each axis so edges stay clean.
    vec3 px1 = viewPosAt(vUv + vec2(uTexel.x, 0.0)) - P, px0 = P - viewPosAt(vUv - vec2(uTexel.x, 0.0));
    vec3 py1 = viewPosAt(vUv + vec2(0.0, uTexel.y)) - P, py0 = P - viewPosAt(vUv - vec2(0.0, uTexel.y));
    vec3 dx = abs(px1.z) < abs(px0.z) ? px1 : px0;
    vec3 dy = abs(py1.z) < abs(py0.z) ? py1 : py0;
    vec3 N = normalize(cross(dx, dy));
    float r = clamp(dist * uRadiusFrac, 0.25, 28.0);
    float rPx = clamp(r * uProjScale / dist, 2.0, 64.0);
    float r2 = r * r;
    float bias = 0.04 * r;
    float sum = 0.0;
    float spin = ign(gl_FragCoord.xy) * 6.2831853;
    float shift = ign(gl_FragCoord.yx + 17.0);
    for (int i = 0; i < AO_SAMPLES; i++) {
      float t = (float(i) + shift) / float(AO_SAMPLES);
      float a = float(i) * 2.3999632 + spin;
      vec2 off = vec2(cos(a), sin(a)) * t * rPx * uTexel;
      vec2 uv = vUv + off;
      float dq = textureLod(tDepth, uv, 0.0).r;
      if (isSky(dq)) continue;
      vec3 v = viewPos(uv, dq) - P;
      float vv = dot(v, v);
      // Cosine of the occluder above the surface, falling off to nothing at the reach.
      float cosH = (dot(v, N) - bias) * inversesqrt(vv + 1e-4 * r2);
      sum += max(cosH, 0.0) * max(1.0 - vv / r2, 0.0);
    }
    float ao = pow(clamp(1.0 - sum * 4.0 / float(AO_SAMPLES), 0.0, 1.0), 1.4);
    // Fade out into the haze, where creases are too small to matter.
    ao = mix(ao, 1.0, smoothstep(2500.0, 6000.0, dist));
    gl_FragColor = vec4(ao, dist, 0.0, 1.0);
  }`;

// Depth-aware blur of the AO, one axis at a time.
const AO_BLUR_FRAG = /* glsl */ `
  uniform sampler2D tSrc;
  uniform vec2 uStep;
  varying vec2 vUv;
  void main() {
    vec2 c = texture2D(tSrc, vUv).rg;
    float sum = c.r, wsum = 1.0;
    for (int i = -4; i <= 4; i++) {
      if (i == 0) continue;
      vec2 s = textureLod(tSrc, vUv + uStep * float(i), 0.0).rg;
      float w = exp(-float(i * i) * 0.08) * max(0.0, 1.0 - abs(s.g - c.g) / (0.04 * c.g + 0.05));
      sum += s.r * w;
      wsum += w;
    }
    gl_FragColor = vec4(sum / wsum, c.g, 0.0, 1.0);
  }`;

// Metering for eye adaptation: log luminance of the scene, centre weighted.
const LUM_FRAG = /* glsl */ `
  uniform sampler2D tSrc;
  uniform vec2 uTexel;
  varying vec2 vUv;
  void main() {
    float s = 0.0;
    for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
      vec2 o = (vec2(float(x), float(y)) - 1.5) * 0.25 * uTexel;
      vec3 c = textureLod(tSrc, vUv + o, 0.0).rgb;
      s += log(max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-4));
    }
    vec2 fromC = (vUv - 0.5) * vec2(1.4, 1.0);
    float w = mix(0.35, 1.0, exp(-dot(fromC, fromC) * 5.0));
    gl_FragColor = vec4(s / 16.0 * w, w, 0.0, 1.0);
  }`;

// Average the metering grid and ease the adapted exposure toward it.
const ADAPT_FRAG = /* glsl */ `
  uniform sampler2D tSrc;
  uniform sampler2D tPrev;
  uniform float uDt, uKey, uDead, uAmount, uMin, uMax, uUp, uDown, uReset;
  void main() {
    vec2 acc = vec2(0.0);
    for (int y = 0; y < 16; y++) for (int x = 0; x < 16; x++) {
      acc += textureLod(tSrc, (vec2(float(x), float(y)) + 0.5) / 16.0, 0.0).rg;
    }
    float avg = exp(acc.x / max(acc.y, 1e-4));
    // Inside the dead zone the scene is as lit; beyond it the eye corrects part of the difference.
    float off = log(uKey / avg);
    off = sign(off) * max(abs(off) - uDead, 0.0);
    float want = clamp(off * uAmount, log(uMin), log(uMax));
    float prev = texture2D(tPrev, vec2(0.5)).r;
    float speed = want > prev ? uUp : uDown;
    float now = uReset > 0.5 ? want : prev + (want - prev) * (1.0 - exp(-uDt * speed));
    gl_FragColor = vec4(now, avg, 0.0, 1.0);
  }`;

const COMPOSITE_FRAG = /* glsl */ `
  ${DEPTH_GLSL}
  uniform sampler2D tScene;
  uniform mat4 uReproject, uViewToWorld;
  uniform highp sampler3D tMist;
  uniform vec3 uMistEye, uMistLight;
  uniform float uMistDensity;
  uniform float uShutter, uMaxRadius, uDaylight;
  uniform sampler2D tBloom;
  uniform sampler2D tShafts;
  uniform sampler2D tShaftMask;
  uniform sampler2D tAO;
  uniform sampler2D tAdapt;
  uniform float uBloom, uShafts, uExposure, uVignette, uSaturation, uContrast, uTime, uFlash;
  uniform float uAO, uSharpen, uFlare, uToe;
  uniform vec3 uShaftColor;
  uniform vec2 uRes;
  uniform vec2 uSun;
  varying vec2 vUv;

  // Integrate local banks of mist up to the first opaque surface. The
  // atmosphere shader already accounts for the uniform haze farther away.
  vec3 groundFog(vec3 color) {
    if (uMistDensity <= 0.0) return color;
    vec3 ray = mat3(uViewToWorld) * viewPosAt(vUv);
    float dist = length(ray);
    float reach = min(dist, 480.0);
    vec3 stepRay = ray * (reach / max(0.001, dist) / float(MIST_STEPS));
    float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec3 p = uMistEye + stepRay * jitter;
    float density = 0.0;
    for (int i = 0; i < MIST_STEPS; ++i) {
      float n = textureLod(tMist, p / vec3(2048.0, 640.0, 2048.0), 0.0).r;
      density += smoothstep(0.38, 0.83, n) * (1.0 - smoothstep(20.0, 220.0, p.y));
      p += stepRay;
    }
    float tau = density * uMistDensity * reach / float(MIST_STEPS);
    return mix(color, uMistLight, 1.0 - exp(-tau));
  }

  // A soft disc with a brighter rim, like the image of an iris blade ring.
  float ghost(vec2 p, vec2 at, float r, float asp) {
    float d = length((p - at) * vec2(asp, 1.0));
    return smoothstep(r, r * 0.8, d) * (0.45 + 0.55 * smoothstep(r * 0.5, r * 0.95, d));
  }
  vec3 lensFlare(vec2 p, float asp) {
    vec2 axis = vec2(0.5) - uSun;
    vec3 c = vec3(0.0);
    c += ghost(p, uSun + axis * 0.55, 0.035, asp) * vec3(0.55, 0.75, 1.0) * 0.06;
    c += ghost(p, uSun + axis * 0.85, 0.018, asp) * vec3(1.0, 0.75, 0.4) * 0.09;
    c += ghost(p, uSun + axis * 1.3, 0.07, asp) * vec3(0.4, 1.0, 0.6) * 0.035;
    c += ghost(p, uSun + axis * 1.62, 0.028, asp) * vec3(1.0, 0.45, 0.6) * 0.06;
    c += ghost(p, uSun + axis * 2.05, 0.11, asp) * vec3(0.45, 0.6, 1.0) * 0.025;
    c += ghost(p, uSun + axis * 2.4, 0.045, asp) * vec3(1.0, 0.85, 0.55) * 0.04;
    // Starburst: thin rays from the aperture blades, fading out from the sun.
    vec2 d = (p - uSun) * vec2(asp, 1.0);
    float r = length(d);
    float ang = atan(d.y, d.x);
    float rays = pow(abs(cos(ang * 3.0)), 60.0) + 0.6 * pow(abs(cos(ang * 3.0 + 1.0472 * 0.5)), 90.0);
    c += vec3(1.0, 0.95, 0.85) * rays * exp(-r * 9.0) * 0.35;
    return c;
  }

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
    vec2 texel = 1.0 / uRes;
    float asp = uRes.x / uRes.y;
    vec3 centre = texture2D(tScene, vUv).rgb;
    vec3 col = centre;
    // Reproject static scenery into the last camera. Resolve in this frame
    // only: no history texture, no ghost image behind moving objects.
    float motion = 0.0;
    float outer = smoothstep(0.24, 0.56, length(fromC));
    if (uShutter > 0.0 && outer > 0.0) {
      float z = texture2D(tDepth, vUv).r;
      vec4 old = uReproject * vec4(fromC * 2.0, z * uDepthToNdc.x + uDepthToNdc.y, 1.0);
      vec2 travel = (old.xy / max(old.w, 0.01) * 0.5 - fromC) * uRes;
      float speed = length(travel);
      float radius = min(uMaxRadius, speed * uShutter) * outer;
      if (old.w > 0.0 && radius > 0.4) {
        vec2 offset = travel * (radius / speed) * texel;
        // Reject across silhouettes using the distance from the depth clear
        // value, proportional to inverse distance with either depth convention.
        float tolerance = max(0.000002, 0.14 * abs(z + uDepthToNdc.y));
        vec2 delta = abs(vec2(texture2D(tDepth, vUv - offset).r, texture2D(tDepth, vUv + offset).r) - z);
        vec2 weights = 1.0 - smoothstep(vec2(tolerance), vec2(tolerance * 2.0), delta);
        vec3 sides = texture2D(tScene, vUv - offset).rgb * weights.x + texture2D(tScene, vUv + offset).rgb * weights.y;
        motion = smoothstep(0.4, 1.25, radius);
        col = mix(centre, (centre * 1.5 + sides) / (1.5 + weights.x + weights.y), motion);
      }
    }
    // Sharpen: push the pixel away from its neighbours' mean, limited by their spread
    // so hard edges (the sun, a lit window) are left alone rather than haloed.
    if (uSharpen > 0.0 && motion < 1.0) {
      vec3 n = texture2D(tScene, vUv + vec2(texel.x, 0.0)).rgb, s = texture2D(tScene, vUv - vec2(texel.x, 0.0)).rgb;
      vec3 e = texture2D(tScene, vUv + vec2(0.0, texel.y)).rgb, w = texture2D(tScene, vUv - vec2(0.0, texel.y)).rgb;
      vec3 mn = min(min(min(n, s), min(e, w)), centre), mx = max(max(max(n, s), max(e, w)), centre);
      vec3 detail = centre - (n + s + e + w) * 0.25;
      float limit = 0.25 * (dot(mn, vec3(0.333)) + 0.02);
      col += clamp(detail * uSharpen * (1.0 - motion), -limit, limit);
      col = max(col, vec3(0.0));
    }
    // Ambient occlusion darkens the creases (light from the sky cannot reach them).
    if (uAO > 0.0) col *= mix(1.0, texture2D(tAO, vUv).r, uAO);
    col = groundFog(col);
    col += texture2D(tBloom, vUv).rgb * uBloom;
    if (uShafts > 0.0) {
      // A short air column in front of a windscreen cannot scatter as much
      // light as the open valley. Use the existing resolved scene depth.
      float path = -viewPosAt(vUv).z;
      float scatter = smoothstep(1.0, 65.0, path);
      col += texture2D(tShafts, vUv).rgb * uShaftColor * uShafts * scatter;
    }
    if (uFlare > 0.0) {
      // How much of the sun is actually visible (not behind a hill or the airframe).
      float vis = 0.0;
      for (int i = 0; i < 5; i++) {
        vec2 o = vec2(i == 1 ? 1.0 : i == 2 ? -1.0 : 0.0, i == 3 ? 1.0 : i == 4 ? -1.0 : 0.0) * 0.006;
        vis += dot(textureLod(tShaftMask, uSun + o, 0.0).rgb, vec3(0.333));
      }
      vis = clamp(vis / 5.0 * 1.4, 0.0, 1.0);
      col += lensFlare(vUv, asp) * uShaftColor * uFlare * vis;
    }
    col += uFlash * vec3(1.0, 0.86, 0.66);
    float adapt = exp(texture2D(tAdapt, vec2(0.5)).r);
    col = aces(col * uExposure * adapt);
    // Grade: a gentle S-curve, a little more colour, warm highlights and cool shadows.
    float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
    // In the dark the eye loses colour and leans blue.
    float dim = smoothstep(1.15, 1.9, adapt) * (1.0 - smoothstep(0.02, 0.3, l));
    col = mix(col, l * vec3(0.8, 0.96, 1.28), dim * 0.6);
    // Favour muted midtones. Already saturated paint and navigation lights
    // receive little extra chroma, and night vision has its own pipeline.
    float chroma = max(max(col.r, col.g), col.b) - min(min(col.r, col.g), col.b);
    float vibrance = uDaylight * (1.0 - smoothstep(0.08, 0.45, chroma));
    col = mix(vec3(l), col, mix(1.0, uSaturation, vibrance));
    col = clamp((col - 0.5) * uContrast + 0.5, 0.0, 1.0);
    // Open the shadows: strongest at black, nothing by the mid tones.
    col += uToe * sqrt(col) * (1.0 - smoothstep(0.0, 0.35, col));
    vec3 shade = mix(vec3(0.94, 0.99, 1.08), vec3(0.96, 1.0, 1.045), uDaylight);
    vec3 sunlit = mix(vec3(0.99, 1.0, 1.03), vec3(1.04, 1.01, 0.96), uDaylight);
    col *= mix(shade, sunlit, smoothstep(0.075, 0.65, l));
    vec2 v = fromC * vec2(uRes.x / uRes.y, 1.0);
    col *= 1.0 - uVignette * smoothstep(0.35, 1.05, length(v));
    col = toSRGB(clamp(col, 0.0, 1.0));
    // Dither away banding in the sky and the smoke.
    col += (hash(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) / 255.0 * 1.5;
    gl_FragColor = vec4(col, 1.0);
  }`;

export interface PostFrame {
  /** World offset plus wind drift, and local extinction per metre. Outdoor views only. */
  mist?: { offset: THREE.Vector2; density: number };
  daylight: number;
  motionBlur: boolean;
  dt: number;
  exposure: number;
  /** Sun position on screen (0–1 uv) and how strongly it lights the haze (0 when hidden). */
  sunUv: THREE.Vector2;
  sunAmount: number;
  sunColor: THREE.Color;
  /** A white-orange flash over the whole frame, linear. */
  flash: number;
  /** Share of the ambient occlusion to keep (default all): screen-space occlusion smears inside a closed turret. */
  ao?: number;
  /** Size of the scene's picture as a fraction of the canvas (default 1); the composite scales it up. */
  scale?: number;
  /** Costly effects to leave out (default none), see Engine.relief. */
  relief?: number;
}

/**
 * HDR pipeline: the scene is drawn into a linear half-float target, then given
 * ambient occlusion from its depth, bloomed (a mip chain, so bright fire and the
 * sun glow wide and soft), given sun shafts and a lens flare, exposed by an eye
 * that adapts to the light, tone-mapped with ACES, sharpened, graded and
 * dithered to the screen.
 */
export class PostFX {
  readonly target: THREE.WebGLRenderTarget;
  private mips: THREE.WebGLRenderTarget[] = [];
  private shaftA: THREE.WebGLRenderTarget;
  private shaftB: THREE.WebGLRenderTarget;
  private aoA: THREE.WebGLRenderTarget | null = null;
  private aoB: THREE.WebGLRenderTarget | null = null;
  private lum: THREE.WebGLRenderTarget;
  private adapt: THREE.WebGLRenderTarget[];
  private adaptIndex = 0;
  private adaptReset = true;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh;
  private down: THREE.ShaderMaterial;
  private up: THREE.ShaderMaterial;
  private mask: THREE.ShaderMaterial;
  private blur: THREE.ShaderMaterial;
  private comp: THREE.ShaderMaterial;
  private ao: THREE.ShaderMaterial | null = null;
  private aoBlur: THREE.ShaderMaterial | null = null;
  private lumMat: THREE.ShaderMaterial;
  private adaptMat: THREE.ShaderMaterial;
  private size = new THREE.Vector2();
  private time = 0;
  private levels = 6;
  private previousVP = new THREE.Matrix4();
  private previousPosition = new THREE.Vector3();
  private previousRotation = new THREE.Quaternion();
  private previousProjection = new THREE.Matrix4();
  private hasHistory = false;

  resetMotion(): void {
    this.hasHistory = false;
  }

  constructor(private renderer: THREE.WebGLRenderer, private opts: PostOptions) {
    const rt = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    const aoOn = opts.aoSamples > 0;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: opts.samples,
      depthBuffer: true,
      depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType),
    });
    for (let i = 0; i < this.levels; i++) this.mips.push(new THREE.WebGLRenderTarget(1, 1, rt));
    this.shaftA = new THREE.WebGLRenderTarget(1, 1, rt);
    this.shaftB = new THREE.WebGLRenderTarget(1, 1, rt);
    this.lum = new THREE.WebGLRenderTarget(16, 16, rt);
    const point = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
    this.adapt = [new THREE.WebGLRenderTarget(1, 1, point), new THREE.WebGLRenderTarget(1, 1, point)];
    const mat = (frag: string, uniforms: Record<string, THREE.IUniform>, blending: THREE.Blending = THREE.NoBlending, defines: Record<string, number> = {}) =>
      new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, defines, depthTest: false, depthWrite: false, blending, toneMapped: false });
    this.down = mat(DOWN_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 }, uThreshold: { value: new THREE.Vector2() } });
    this.up = mat(UP_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uRadius: { value: 1 } }, THREE.AdditiveBlending);
    this.mask = mat(SHAFT_MASK_FRAG, {
      tDepth: { value: this.target.depthTexture },
      uSkyDepth: { value: renderer.capabilities.reversedDepthBuffer ? 0 : 1 },
      tSrc: { value: null }, uSun: { value: new THREE.Vector2() }, uAspect: { value: 1 } });
    this.blur = mat(SHAFT_BLUR_FRAG, { tSrc: { value: null }, uSun: { value: new THREE.Vector2() } },
      THREE.NoBlending, { SHAFT_SAMPLES: opts.shaftSamples });
    const reversed = renderer.capabilities.reversedDepthBuffer;
    const depthToNdc = reversed ? new THREE.Vector2(1, 0) : new THREE.Vector2(2, -1);
    if (aoOn) {
      this.aoA = new THREE.WebGLRenderTarget(1, 1, rt);
      this.aoB = new THREE.WebGLRenderTarget(1, 1, rt);
      this.ao = mat(
        AO_FRAG,
        {
          tDepth: { value: this.target.depthTexture },
          uProjInv: { value: new THREE.Matrix4() },
          // Reversed depth is written with a [0, 1] clip range; the classic one with [-1, 1].
          uDepthToNdc: { value: depthToNdc },
          uSkyDepth: { value: reversed ? 0 : 1 },
          uTexel: { value: new THREE.Vector2() },
          uProjScale: { value: 1 },
          uRadiusFrac: { value: POST.aoRadius },
        },
        THREE.NoBlending,
        { AO_SAMPLES: opts.aoSamples },
      );
      this.aoBlur = mat(AO_BLUR_FRAG, { tSrc: { value: null }, uStep: { value: new THREE.Vector2() } });
    }
    this.lumMat = mat(LUM_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2(1 / 16, 1 / 16) } });
    this.adaptMat = mat(ADAPT_FRAG, {
      tSrc: { value: this.lum.texture },
      tPrev: { value: null },
      uDt: { value: 0 },
      uKey: { value: POST.adaptKey },
      uDead: { value: POST.adaptDeadZone },
      uAmount: { value: POST.adaptAmount },
      uMin: { value: POST.adaptMin },
      uMax: { value: POST.adaptMax },
      uUp: { value: POST.adaptSpeedUp },
      uDown: { value: POST.adaptSpeedDown },
      uReset: { value: 1 },
    });
    this.comp = mat(COMPOSITE_FRAG, {
      tMist: { value: volumeNoise() },
      uProjInv: { value: new THREE.Matrix4() },
      uViewToWorld: { value: new THREE.Matrix4() },
      uMistEye: { value: new THREE.Vector3() },
      uMistLight: { value: new THREE.Color() },
      uMistDensity: { value: 0 },
      tScene: { value: this.target.texture },
      tBloom: { value: this.mips[0].texture },
      tShafts: { value: this.shaftB.texture },
      tShaftMask: { value: this.shaftA.texture },
      tAO: { value: this.aoA ? this.aoA.texture : null },
      tAdapt: { value: this.adapt[0].texture },
      uBloom: { value: POST.bloomStrength },
      uShafts: { value: 0 },
      uShaftColor: { value: new THREE.Color() },
      uSun: { value: new THREE.Vector2() },
      uFlare: { value: 0 },
      uAO: { value: aoOn ? POST.aoStrength : 0 },
      uSharpen: { value: POST.sharpen },
      uExposure: { value: 1 },
      uVignette: { value: POST.vignette },
      uSaturation: { value: POST.saturation },
      uContrast: { value: POST.contrast },
      uToe: { value: POST.toe },
      tDepth: { value: this.target.depthTexture },
      uReproject: { value: new THREE.Matrix4() },
      uDepthToNdc: { value: depthToNdc },
      uDaylight: { value: 1 },
      uShutter: { value: 0 },
      uMaxRadius: { value: POST.blurRadius },
      uTime: { value: 0 },
      uFlash: { value: 0 },
      uRes: { value: new THREE.Vector2(1, 1) },
    }, THREE.NoBlending, { MIST_STEPS: opts.mistSteps });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.comp);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /** Metered scene luminance and the eye's exposure factor (debug; reads back the GPU, so slow). */
  readAdaptation(): { luminance: number; factor: number } {
    const buf = new Uint16Array(4);
    this.renderer.readRenderTargetPixels(this.adapt[this.adaptIndex], 0, 0, 1, 1, buf);
    const h = THREE.DataUtils.fromHalfFloat;
    return { luminance: h(buf[1]), factor: Math.exp(h(buf[0])) };
  }

  /** Snap the eye to the current light on the next frame (after a cut, not a gradual change). */
  resetAdaptation(): void {
    this.adaptReset = true;
    this.resetMotion();
  }

  /** Start compiling every pass, so the first frame does not wait for them. */
  compile(): void {
    const r = this.renderer, was = r.getRenderTarget();
    for (const m of [this.down, this.up, this.mask, this.blur, this.lumMat, this.adaptMat, this.ao, this.aoBlur, this.comp]) {
      if (!m) continue;
      this.quad.material = m;
      r.setRenderTarget(m === this.comp ? null : this.mips[0]);
      r.compile(this.scene, this.camera);
    }
    r.setRenderTarget(was);
  }

  private resize(scale: number): void {
    this.renderer.getDrawingBufferSize(this.size).multiplyScalar(scale).floor();
    const w = Math.max(1, this.size.x), h = Math.max(1, this.size.y);
    if (this.target.width === w && this.target.height === h) return;
    this.resetMotion();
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
    const aw = Math.max(1, Math.floor(w / 2)), ah = Math.max(1, Math.floor(h / 2));
    this.aoA?.setSize(aw, ah);
    this.aoB?.setSize(aw, ah);
  }

  private pass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null, clear = true): void {
    const r = this.renderer;
    this.quad.material = material;
    r.setRenderTarget(target);
    if (clear) r.clear(true, false, false);
    r.render(this.scene, this.camera);
  }

  /** What the scene itself is drawn into. */
  get sceneTarget(): THREE.WebGLRenderTarget {
    return this.target;
  }

  render(scene: THREE.Scene, camera: THREE.Camera, f: PostFrame): void {
    const r = this.renderer;
    this.resize(f.scale ?? 1);
    const relief = f.relief ?? 0;
    const samples = relief >= 2 ? Math.min(2, this.opts.samples) : this.opts.samples;
    if (this.target.samples !== samples) {
      this.target.samples = samples;
      this.target.dispose(); // made again, with these, when next drawn into
    }
    this.time += f.dt;
    const autoClear = r.autoClear;

    r.setRenderTarget(this.target);
    r.render(scene, camera);
    r.autoClear = false;

    // Ambient occlusion from the depth, at half resolution, then blurred along each axis.
    const aoOn = relief < 2;
    if (aoOn && this.ao && this.aoBlur && this.aoA && this.aoB) {
      const a = this.ao.uniforms;
      a.uProjInv.value.copy(camera.projectionMatrixInverse);
      a.uTexel.value.set(1 / this.aoA.width, 1 / this.aoA.height);
      // Pixels (at AO resolution) per metre at one metre away.
      a.uProjScale.value = camera.projectionMatrix.elements[5] * 0.5 * this.aoA.height;
      this.pass(this.ao, this.aoA);
      const b = this.aoBlur.uniforms;
      b.tSrc.value = this.aoA.texture;
      b.uStep.value.set(1 / this.aoA.width, 0);
      this.pass(this.aoBlur, this.aoB);
      b.tSrc.value = this.aoB.texture;
      b.uStep.value.set(0, 1 / this.aoA.height);
      this.pass(this.aoBlur, this.aoA);
    }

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

    // Eye adaptation: meter the scene sparsely into a 16×16 grid, then ease toward it.
    this.lumMat.uniforms.tSrc.value = this.target.texture;
    this.pass(this.lumMat, this.lum);
    const prev = this.adapt[this.adaptIndex];
    this.adaptIndex = 1 - this.adaptIndex;
    const am = this.adaptMat.uniforms;
    am.tPrev.value = prev.texture;
    am.uDt.value = Math.min(f.dt, 0.25);
    am.uReset.value = this.adaptReset ? 1 : 0;
    this.adaptReset = false;
    this.pass(this.adaptMat, this.adapt[this.adaptIndex]);

    // Sun shafts and the lens flare, only while the sun is up and roughly in view.
    const shafts = f.sunAmount > 0.01 && relief < 3;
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
    c.uMistDensity.value = 0;
    c.uProjInv.value.copy(camera.projectionMatrixInverse);
    if (f.mist && scene.fog && camera.position.y < 700 && relief < 3) {
      c.uMistDensity.value = f.mist.density;
      c.uMistEye.value.copy(camera.position);
      c.uMistEye.value.x += f.mist.offset.x;
      c.uMistEye.value.z += f.mist.offset.y;
      c.uMistLight.value.copy(scene.fog.color);
      c.uViewToWorld.value.copy(camera.matrixWorld);
    }
    c.uDaylight.value = f.daylight;
    c.uShutter.value = 0;
    if (f.motionBlur && f.dt > 0 && f.dt < 0.09) {
      // Reject cuts, teleports, projection changes and floating-origin shifts.
      if (this.hasHistory && this.previousProjection.equals(camera.projectionMatrix)
        && camera.position.distanceToSquared(this.previousPosition) < 36 * 36
        && Math.abs(camera.quaternion.dot(this.previousRotation)) > 0.995) {
        c.uReproject.value.copy(this.previousVP).multiply(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
        c.uShutter.value = Math.min(0.4, 0.0035 / f.dt);
      }
      this.previousVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.previousProjection.copy(camera.projectionMatrix);
      this.previousRotation.copy(camera.quaternion);
      this.previousPosition.copy(camera.position);
      this.hasHistory = true;
    } else this.resetMotion();
    c.uShafts.value = shafts ? POST.shaftStrength * f.sunAmount : 0;
    c.uFlare.value = shafts ? POST.flare * f.sunAmount : 0;
    c.uSun.value.copy(f.sunUv);
    c.uShaftColor.value.copy(f.sunColor);
    c.uExposure.value = f.exposure;
    c.uTime.value = this.time;
    c.uFlash.value = f.flash;
    if (this.ao) c.uAO.value = aoOn ? POST.aoStrength * (f.ao ?? 1) : 0;
    c.uRes.value.copy(this.size);
    c.tAdapt.value = this.adapt[this.adaptIndex].texture;
    this.pass(this.comp, null);
    r.autoClear = autoClear;
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    for (const m of this.mips) m.dispose();
    this.shaftA.dispose();
    this.shaftB.dispose();
    this.aoA?.dispose();
    this.aoB?.dispose();
    this.lum.dispose();
    for (const a of this.adapt) a.dispose();
    for (const m of [this.down, this.up, this.mask, this.blur, this.comp, this.lumMat, this.adaptMat, this.ao, this.aoBlur]) m?.dispose();
  }
}
