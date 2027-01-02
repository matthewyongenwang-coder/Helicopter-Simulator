/** Graphics quality presets. Distances in metres. */
export interface GraphicsPreset {
  label: string;
  /** Cells per side of a terrain node. Finest ground spacing is 256 / cells metres. */
  terrainCells: number;
  /** A node splits when the camera is closer than its size × this. */
  splitFactor: number;
  /** Fog reaches the sky colour at about this distance. */
  viewDistance: number;
  /** Cap on device pixel ratio. */
  pixelRatio: number;
  /** Bound both MSAA storage and the cost of full-screen passes on high-DPI panels. */
  maxPixels: number;
  shaftSamples: number;
  /**
   * Size of the 3-D picture as a fraction of the canvas: where it starts, and how far it may
   * move to hold the frame rate (Low scales the drawing buffer directly).
   */
  renderScale: { start: number; min: number; max: number };
  antialias: boolean;
  shadows: boolean;
  /** Pixels per side of each of the two sun cascades. */
  shadowMapSize: number;
  /** Prop view radii (milestone 3). Trees are not here: every setting gets the same ones (PROPS.treeRadius). */
  buildingRadius: number;
  detailRadius: number;
  /** Water wave octaves and cloud detail. */
  waterDetail: number;
  /** Planar reflections in the water, as a fraction of the screen resolution (0 off: the sky only). */
  reflectionScale: number;
  clouds: boolean;
  /** HDR bloom, sun shafts and colour grading. */
  postfx: boolean;
  /** Ambient-occlusion taps per pixel (0 off; needs postfx). */
  aoSamples: number;
  /** Samples along each view ray through local mist. */
  mistSteps: number;
  /** Sun shadow distance at ground level and maximum distance aloft, m. */
  shadowNear: number;
  shadowFar: number;
  /** Softening of shadow edges, in shadow-map texels. */
  shadowSoftness: number;
  workers: number;
}

export const GRAPHICS: Record<'low' | 'medium' | 'high', GraphicsPreset> = {
  low: {
    label: 'Low',
    terrainCells: 32,
    splitFactor: 1.5,
    viewDistance: 12000,
    pixelRatio: 1,
    maxPixels: 1_440_000,
    shaftSamples: 0,
    renderScale: { start: 1, min: 0.6, max: 1 },
    antialias: false,
    shadows: false,
    shadowMapSize: 1024,
    buildingRadius: 4500,
    detailRadius: 600,
    waterDetail: 3,
    reflectionScale: 0,
    clouds: false,
    postfx: false,
    aoSamples: 0,
    mistSteps: 0,
    shadowNear: 60,
    shadowFar: 60,
    shadowSoftness: 1,
    workers: 2,
  },
  medium: {
    label: 'Medium',
    terrainCells: 48,
    splitFactor: 1.75,
    viewDistance: 18000,
    pixelRatio: 1.5,
    maxPixels: 2_304_000,
    shaftSamples: 24,
    renderScale: { start: 0.8, min: 0.55, max: 1 },
    antialias: true,
    shadows: true,
    shadowMapSize: 1536,
    buildingRadius: 7000,
    detailRadius: 900,
    waterDetail: 5,
    reflectionScale: 1 / 3,
    clouds: true,
    postfx: true,
    aoSamples: 8,
    mistSteps: 8,
    shadowNear: 170,
    shadowFar: 840,
    shadowSoftness: 1.35,
    workers: 4,
  },
  high: {
    label: 'High',
    terrainCells: 64,
    splitFactor: 2.0,
    viewDistance: 24000,
    pixelRatio: 2,
    maxPixels: 4_147_200,
    shaftSamples: 40,
    renderScale: { start: 0.75, min: 0.5, max: 1 },
    antialias: true,
    shadows: true,
    shadowMapSize: 2560,
    buildingRadius: 9500,
    detailRadius: 1200,
    waterDetail: 6,
    reflectionScale: 0.5,
    clouds: true,
    postfx: true,
    aoSamples: 14,
    mistSteps: 12,
    shadowNear: 250,
    shadowFar: 1400,
    shadowSoftness: 1.75,
    workers: 6,
  },
};

export type QualityName = keyof typeof GRAPHICS;

export const TERRAIN_LOD = {
  /** Size of the finest node, m. */
  leafSize: 256,
  /** Levels above the leaf. Root size = leafSize × 2^levels. */
  levels: 6,
  /** A split node merges back only beyond splitFactor × this, to stop flicker. */
  mergeHysteresis: 1.15,
  /** Floating origin: re-centre when the camera is this far from the scene origin. */
  rebaseDistance: 1536,
  rebaseSnap: 512,
};

/** A preset for this device. Phones start on Low: its effects, but as sharp as their dense screens need. */
export function presetFor(name: QualityName, touch: boolean): GraphicsPreset {
  return touch && name === 'low' ? { ...GRAPHICS.low, pixelRatio: 2 } : GRAPHICS[name];
}

/** Only a starting preset. Saved preferences and explicit quality links take priority. */
export function initialQuality(cores?: number, memoryGB?: number, touch = false): QualityName {
  return touch || (cores && cores <= 4) || (memoryGB && memoryGB <= 4) ? 'low' : 'medium';
}

/** Does WebGL's renderer name say graphics built into a Windows processor, or none at all (drawn in software)? */
export function slowWindowsGpu(gpu: string): boolean {
  if (/SwiftShader|Basic Render/i.test(gpu)) return true;
  if (!/Direct3D|D3D/i.test(gpu)) return false;
  // Intel's Arc A and B cards and AMD's RX cards are separate ones.
  return (/Intel/i.test(gpu) && !/Arc\(TM\) [AB]\d/i.test(gpu)) || /AMD Radeon[^,]* Graphics/i.test(gpu) || /Adreno/i.test(gpu);
}

export function drawingRatio(q: GraphicsPreset, width: number, height: number, dpr: number, scale: number): number {
  const cap = Math.sqrt(q.maxPixels / Math.max(1, width * height));
  return Math.min(dpr, q.pixelRatio, cap) * (q.postfx ? 1 : scale);
}
