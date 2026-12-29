import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace, type BufferGeometry } from 'three';

const W = 128, H = 128, ROW = 32;
export const enum Trim { Nozzle, Lip, Vane, Cone }

/** Reserve a strip before batching. Two gutter texels keep adjacent finishes apart. */
export function trimUV(geometry: BufferGeometry, row: Trim): BufferGeometry {
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, (row * ROW + 2 + uv.getY(i) * (ROW - 4)) / H);
  geometry.setAttribute('trimUV', uv);
  return geometry;
}

function texture(data: Uint8Array) {
  const t = new DataTexture(data, W, H);
  t.wrapS = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

let cached: ReturnType<typeof bake> | undefined;
export function exhaustTrim() {
  return cached ??= bake();
}

/** Shared by all helicopter exhaust assemblies. Darken recesses in the bake,
 * leave direct glints on the brushed lip to the moving sun. */
function bake() {
  const albedo = new Uint8Array(W * H * 4), orm = new Uint8Array(albedo.length);
  for (let y = 0; y < H; y++) {
    const row = Math.floor(y / ROW), v = Math.min(1, Math.max(0, (y % ROW - 2) / (ROW - 4)));
    for (let x = 0; x < W; x++) {
      const k = (y * W + x) * 4;
      const grain = Math.sin(x * 17.39 + y * 3.2) * 0.035 + Math.cos(y * 5.2) * 0.038;
      const seam = x % 16 === 0;
      let r = 0, g = 0, b = 0, rough = 0, metal = 0, ao = 1;
      switch (row) {
        case Trim.Nozzle: {
          const blue = Math.exp(-((v - 0.76) ** 2) * 57);
          const heat = Math.exp(-((v - 0.49) ** 2) * 36);
          r = 119 + 29 * heat - 34 * blue;
          g = 111 - 25 * blue;
          b = 105 + 15 * blue - 30 * heat;
          ao = (seam ? 0.66 : 1) * (0.57 + 0.43 * v) * (1 - 0.46 * v ** 8);
          rough = 0.46 + 0.22 * v;
          metal = 0.78 - 0.31 * v ** 6;
          break;
        }
        case Trim.Lip:
          r = 172; g = 161; b = 143; rough = 0.29; metal = 0.91;
          ao = 0.75 + 0.25 * Math.cos(2 * Math.PI * v);
          break;
        case Trim.Vane:
          r = 78; g = 70; b = 63; rough = 0.71; metal = 0.49;
          ao = 0.38 + 0.5 * Math.sin(v * Math.PI);
          break;
        case Trim.Cone:
          r = 99; g = 85; b = 77; rough = 0.59; metal = 0.73;
          ao = 0.33 + v * 0.48;
      }
      albedo[k] = r * (1 + grain);
      albedo[k + 1] = g * (1 + grain);
      albedo[k + 2] = b * (1 + grain);
      orm[k] = ao * 255;
      orm[k + 1] = (rough + grain) * 255;
      orm[k + 2] = metal * 255;
      albedo[k + 3] = orm[k + 3] = 255;
    }
  }
  const map = texture(albedo), packed = texture(orm);
  map.colorSpace = SRGBColorSpace;
  return { map, roughnessMap: packed, metalnessMap: packed, aoMap: packed };
}
