/// <reference lib="webworker" />
import { buildCoverCell } from './cover';
import { buildForestCell, type ForestCell } from './forest';
import { buildMapTile, buildTerrainMesh } from './meshgen';
import { buildNavTile, NavSource, type NavTile } from './navTile';
import { buildStructureCell, type StructureCell } from './structures';
import { World, type MapKind } from './world';

export type WorkerRequest =
  | { type: 'init'; seed: number; map?: MapKind }
  | { type: 'terrain'; id: number; x0: number; z0: number; size: number; cells: number; craters?: Float32Array }
  | { type: 'structures'; id: number; cx: number; cz: number }
  | { type: 'forest'; id: number; cx: number; cz: number }
  | { type: 'nav'; id: number; tx: number; tz: number }
  | { type: 'cover'; id: number; cx: number; cz: number }
  | { type: 'map'; id: number; x0: number; z0: number; size: number; px: number };

export type TerrainResponse = {
  type: 'terrain';
  id: number;
  positions: Float32Array;
  normals: Int8Array;
  colors: Uint8Array;
  minY: number;
  maxY: number;
};
export type StructureResponse = { type: 'structures'; id: number; cell: StructureCell };
export type ForestResponse = { type: 'forest'; id: number; cell: ForestCell };
/** Where soldiers can stand (see navTile.ts). */
export type NavResponse = { type: 'nav'; id: number; tile: NavTile };
export type CoverResponse = { type: 'cover'; id: number; items: Float32Array };
export type MapResponse = { type: 'map'; id: number; rgba: Uint8ClampedArray };
/** A job that threw. The pool logs it and frees the worker; the job's callback is not called. */
export type ErrorResponse = { type: 'error'; id: number; message: string };
export type WorkerResponse = TerrainResponse | StructureResponse | ForestResponse | NavResponse | CoverResponse | MapResponse | ErrorResponse;

let world: World | null = null;
let nav: NavSource | null = null;
const post = (res: WorkerResponse, transfer: Transferable[]) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(res, transfer);

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const m = e.data;
  if (m.type === 'init') {
    world = new World(m.seed, m.map ?? 'open');
    return;
  }
  if (!world) return;
  try {
    run(world, m);
  } catch (err) {
    // Always answer, or the pool would wait on this worker forever.
    post({ type: 'error', id: m.id, message: String(err) }, []);
  }
};

function run(world: World, m: Exclude<WorkerRequest, { type: 'init' }>): void {
  if (m.type === 'terrain') {
    const d = buildTerrainMesh(world, m.x0, m.z0, m.size, m.cells, m.craters);
    post({ type: 'terrain', id: m.id, ...d }, [d.positions.buffer, d.normals.buffer, d.colors.buffer]);
  } else if (m.type === 'structures') {
    const cell = buildStructureCell(world, m.cx, m.cz);
    const buffers: Transferable[] = [];
    for (const v of Object.values(cell)) if (ArrayBuffer.isView(v)) buffers.push(v.buffer);
    post({ type: 'structures', id: m.id, cell }, buffers);
  } else if (m.type === 'forest') {
    const cell = buildForestCell(world, m.cx, m.cz);
    post({ type: 'forest', id: m.id, cell }, [cell.trees.buffer]);
  } else if (m.type === 'nav') {
    const tile = buildNavTile((nav ??= new NavSource(world)), m.tx, m.tz);
    post({ type: 'nav', id: m.id, tile }, [tile.y.buffer, tile.open.buffer, tile.boxes.buffer]);
  } else if (m.type === 'cover') {
    const items = buildCoverCell(world, m.cx, m.cz);
    post({ type: 'cover', id: m.id, items }, [items.buffer]);
  } else if (m.type === 'map') {
    const rgba = buildMapTile(world, m.x0, m.z0, m.size, m.px);
    post({ type: 'map', id: m.id, rgba }, [rgba.buffer]);
  }
}
