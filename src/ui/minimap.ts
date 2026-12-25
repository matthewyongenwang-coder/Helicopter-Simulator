import { TEAM_COLORS } from '../game/match';
import type { MapResponse } from '../world/chunkWorker';
import { RoadKind } from '../world/roads';
import { SettlementKind } from '../world/settlements';
import type { Helipad } from '../world/structures';
import type { WorkerPool } from '../world/workerPool';
import type { World } from '../world/world';

/** Zoom levels: half-width shown (m) and the tile size used for it (m per 128 px tile). */
const ZOOMS = [
  { radius: 1100, tile: 1536 },
  { radius: 3200, tile: 4096 },
  { radius: 9000, tile: 12288 },
];
const TILE_PX = 128;
const MAX_TILES = 90;

interface Tile {
  canvas: HTMLCanvasElement | null;
  used: number;
}

/**
 * North-up moving map. Terrain tiles are rendered in the chunk workers and
 * cached; roads, towns, helipads and the aircraft are drawn on top.
 */
export class Minimap {
  readonly canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private tiles = new Map<string, Tile>();
  private frame = 0;
  zoom = 1;
  private pads: Helipad[] = [];
  private padsAt = { x: Infinity, z: Infinity };
  private dpr = Math.min(2, window.devicePixelRatio || 1);

  /** A fixed view instead of following the vehicle (the fire map): centre and half-width, m. */
  view: { x: number; z: number; radius: number } | null = null;
  /** The last frame's map transform: centre, half-width (m) and css px per metre. */
  readonly last = { x: 0, z: 0, radius: 1, scale: 1 };

  constructor(private world: World, private pool: WorkerPool, private helipads: (x: number, z: number, r: number) => Helipad[], private size = 200) {
    this.canvas.width = size * this.dpr;
    this.canvas.height = size * this.dpr;
    this.canvas.style.width = this.canvas.style.height = `${size}px`;
    this.canvas.className = 'minimap';
    this.ctx = this.canvas.getContext('2d')!;
  }

  get radius(): number {
    return this.view?.radius ?? ZOOMS[this.zoom].radius;
  }

  /** Change the drawn size (css px). */
  resize(size: number): void {
    if (size === this.size) return;
    this.size = size;
    this.canvas.width = this.canvas.height = Math.round(size * this.dpr);
    this.canvas.style.width = this.canvas.style.height = `${size}px`;
  }

  /** Map pixel (css, from the canvas's top left) to world x/z, for the last frame drawn. */
  toWorld(px: number, py: number): { x: number; z: number } {
    const L = this.last;
    return { x: L.x + (px - this.size / 2) / L.scale, z: L.z + (py - this.size / 2) / L.scale };
  }

  /** World x/z to map pixels (css), for the last frame drawn. */
  toMap(x: number, z: number): { x: number; y: number } {
    const L = this.last;
    return { x: this.size / 2 + (x - L.x) * L.scale, y: this.size / 2 + (z - L.z) * L.scale };
  }

  cycleZoom(): void {
    this.zoom = (this.zoom + 1) % ZOOMS.length;
  }

  private tile(level: number, i: number, j: number, cx: number, cz: number): Tile {
    const key = `${level}:${i}:${j}`;
    let t = this.tiles.get(key);
    if (!t) {
      t = { canvas: null, used: this.frame };
      this.tiles.set(key, t);
      const size = ZOOMS[level].tile;
      const tile = t;
      this.pool.submit(
        { type: 'map', x0: i * size, z0: j * size, size, px: TILE_PX },
        // After the terrain: map tiles only matter once the world around the aircraft is up.
        () => 1e7 + Math.hypot((i + 0.5) * size - cx, (j + 0.5) * size - cz),
        (res) => {
          const c = document.createElement('canvas');
          c.width = c.height = TILE_PX;
          const img = new ImageData((res as MapResponse).rgba as Uint8ClampedArray<ArrayBuffer>, TILE_PX, TILE_PX);
          c.getContext('2d')!.putImageData(img, 0, 0);
          tile.canvas = c;
        },
      );
      if (this.tiles.size > MAX_TILES) this.evict();
    }
    t.used = this.frame;
    return t;
  }

  private evict(): void {
    const old = [...this.tiles.entries()].filter(([, t]) => t.canvas).sort((a, b) => a[1].used - b[1].used);
    for (let k = 0; k < old.length && this.tiles.size > MAX_TILES * 0.8; k++) this.tiles.delete(old[k][0]);
  }

  /** Draw the map around (x, z). `heading` in radians (0 = north, clockwise). */
  /** Enemy compounds to mark: position, whether it still stands, and whether a friendly squad holds it. */
  compounds: { x: number; z: number; dead: boolean; hot: boolean; held: boolean }[] = [];
  /** A stranded squad to fetch. */
  rescue: { x: number; z: number } | null = null;
  /** Squads on the ground, in their side's colour. */
  squads: { x: number; z: number; color: string }[] = [];
  /** Supply points to mark. */
  supplies: { x: number; z: number }[] = [];
  /** Runways to draw (every airfield, whatever is being flown or driven). */
  runways: { x: number; z: number; heading: number; length: number }[] = [];
  /** A nuclear bomb's ground zero (falling, or burst and its shock still running): how far it kills, and how far the shock has got. */
  zero: { x: number; z: number; kill: number; shock: number } | null = null;
  /** Other pilots in a multiplayer room: position, heading (rad, clockwise from north) and whether shot down. */
  pilots: { x: number; z: number; heading: number; dead: boolean; color?: string; /** A friendly repair truck. */ fixes?: boolean }[] = [];
  /** Drones of ours in the air (and team mates'). */
  drones: { x: number; z: number; heading: number; mine: boolean }[] = [];
  /** The battlefield's edge (half side, m), objectives and bases, on the multiplayer map. */
  bounds = 0;
  objectives: { x: number; z: number; label: string; color: string }[] = [];

  draw(selfX: number, selfZ: number, heading: number, last: { x: number; z: number } | null, wind: { x: number; z: number }): void {
    this.frame++;
    const c = this.ctx, S = this.size, dpr = this.dpr;
    // The fire map shows a fixed area in the middle level's tiles (sharp enough drawn large);
    // the moving map follows the vehicle.
    const level = this.view ? 1 : this.zoom;
    const z0 = ZOOMS[level];
    const R = this.view?.radius ?? z0.radius;
    const x = this.view?.x ?? selfX, z = this.view?.z ?? selfZ;
    const scale = S / (2 * R); // css px per metre
    Object.assign(this.last, { x, z, radius: R, scale });
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#1d4a63';
    c.fillRect(0, 0, S, S);
    // World → map: north (−z) up.
    const mx = (wx: number) => S / 2 + (wx - x) * scale;
    const my = (wz: number) => S / 2 + (wz - z) * scale;

    // Terrain tiles (fall back to the next coarser level while a tile is coming).
    c.imageSmoothingEnabled = true;
    const ts = z0.tile;
    const i0 = Math.floor((x - R) / ts), i1 = Math.floor((x + R) / ts);
    const j0 = Math.floor((z - R) / ts), j1 = Math.floor((z + R) / ts);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const t = this.tile(level, i, j, x, z);
        const px = mx(i * ts), py = my(j * ts), w = ts * scale;
        if (t.canvas) c.drawImage(t.canvas, px, py, w + 0.5, w + 0.5);
        else if (level + 1 < ZOOMS.length) {
          const big = ZOOMS[level + 1].tile;
          const bi = Math.floor((i * ts) / big), bj = Math.floor((j * ts) / big);
          const bt = this.tiles.get(`${level + 1}:${bi}:${bj}`);
          if (bt?.canvas) {
            const f = TILE_PX / big;
            c.drawImage(bt.canvas, (i * ts - bi * big) * f, (j * ts - bj * big) * f, ts * f, ts * f, px, py, w + 0.5, w + 0.5);
          }
        }
      }
    }

    // Roads.
    const roads = this.world.roads.inRect(x - R, z - R, x + R, z + R);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (const pass of [0, 1]) {
      for (const road of roads) {
        const hw = road.kind === RoadKind.Highway;
        c.strokeStyle = pass === 0 ? 'rgba(20,22,26,0.55)' : hw ? '#f5d76e' : '#e9e4da';
        c.lineWidth = (hw ? 2.4 : 1.4) + (pass === 0 ? 1.4 : 0);
        c.beginPath();
        const step = Math.max(1, Math.floor(road.points.length / 400));
        for (let k = 0; k < road.points.length; k += step) {
          const p = road.points[k];
          if (k === 0) c.moveTo(mx(p.x), my(p.z));
          else c.lineTo(mx(p.x), my(p.z));
        }
        const lastP = road.points[road.points.length - 1];
        c.lineTo(mx(lastP.x), my(lastP.z));
        c.stroke();
      }
    }

    // Helipads (refreshed when the aircraft has moved a little).
    if (Math.hypot(x - this.padsAt.x, z - this.padsAt.z) > 400) {
      this.pads = this.helipads(x, z, 12000);
      this.padsAt = { x, z };
    }
    c.font = '700 9px -apple-system, system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const p of this.pads) {
      const px = mx(p.x), py = my(p.z);
      if (px < -6 || py < -6 || px > S + 6 || py > S + 6) continue;
      if (p.kind === 'roof' && (this.zoom > 0 || this.view)) continue;
      c.fillStyle = 'rgba(10,12,16,0.75)';
      c.beginPath();
      c.arc(px, py, 5.5, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#64d2ff';
      c.fillText('H', px, py + 0.5);
    }

    // Town names.
    c.font = '600 10px -apple-system, system-ui, sans-serif';
    for (const s of this.world.settlements.within(x, z, R * 1.4)) {
      if (s.kind < SettlementKind.Town && (this.zoom > 0 || this.view)) continue;
      const px = mx(s.x), py = my(s.z);
      if (px < 0 || py < 0 || px > S || py > S) continue;
      c.lineWidth = 3;
      c.strokeStyle = 'rgba(0,0,0,0.6)';
      c.strokeText(s.name, px, py - 10);
      c.fillStyle = s.kind === SettlementKind.City ? '#ffffff' : 'rgba(255,255,255,0.82)';
      c.fillText(s.name, px, py - 10);
    }

    // Enemy compounds.
    for (const k of this.compounds) {
      const px = mx(k.x), py = my(k.z);
      if (px < -8 || py < -8 || px > S + 8 || py > S + 8) continue;
      c.save();
      c.translate(px, py);
      if (k.dead && !k.held) {
        c.strokeStyle = 'rgba(20,20,20,0.85)';
        c.lineWidth = 3;
        c.beginPath();
        c.moveTo(-4, -4); c.lineTo(4, 4); c.moveTo(4, -4); c.lineTo(-4, 4);
        c.stroke();
        c.strokeStyle = 'rgba(235,235,235,0.75)';
        c.lineWidth = 1.5;
        c.stroke();
      } else {
        c.rotate(Math.PI / 4);
        c.fillStyle = k.held ? TEAM_COLORS[0] : k.hot ? '#ff453a' : '#e0443a';
        c.strokeStyle = 'rgba(0,0,0,0.75)';
        c.lineWidth = 1.5;
        c.beginPath();
        c.rect(-4.5, -4.5, 9, 9);
        c.fill();
        c.stroke();
      }
      c.restore();
    }

    // Runways: a pale bar along each.
    c.lineCap = 'round';
    for (const r of this.runways) {
      const dx = Math.sin(r.heading) * r.length / 2, dz = -Math.cos(r.heading) * r.length / 2;
      const ax = mx(r.x - dx), ay = my(r.z - dz), bx = mx(r.x + dx), by = my(r.z + dz);
      if (Math.max(ax, bx) < -8 || Math.min(ax, bx) > S + 8 || Math.max(ay, by) < -8 || Math.min(ay, by) > S + 8) continue;
      c.strokeStyle = 'rgba(0,0,0,0.7)';
      c.lineWidth = 6;
      c.beginPath();
      c.moveTo(ax, ay);
      c.lineTo(bx, by);
      c.stroke();
      c.strokeStyle = '#d8d6ce';
      c.lineWidth = 3;
      c.stroke();
    }
    c.lineCap = 'butt';

    // Supply points for this vehicle: a green tile with a white cross.
    for (const k of this.supplies) {
      const px = mx(k.x), py = my(k.z);
      if (px < -8 || py < -8 || px > S + 8 || py > S + 8) continue;
      c.fillStyle = '#30d158';
      c.strokeStyle = 'rgba(0,0,0,0.75)';
      c.lineWidth = 1.5;
      c.beginPath();
      c.roundRect(px - 5.5, py - 5.5, 11, 11, 3);
      c.fill();
      c.stroke();
      c.fillStyle = '#ffffff';
      c.fillRect(px - 3.5, py - 1, 7, 2);
      c.fillRect(px - 1, py - 3.5, 2, 7);
    }

    // The battlefield's edge, and the objectives.
    if (this.bounds > 0) {
      c.strokeStyle = 'rgba(255,69,58,0.85)';
      c.lineWidth = 2;
      c.setLineDash([6, 4]);
      c.strokeRect(mx(-this.bounds), my(-this.bounds), mx(this.bounds) - mx(-this.bounds), my(this.bounds) - my(-this.bounds));
      c.setLineDash([]);
    }
    for (const o of this.objectives) {
      const px = mx(o.x), py = my(o.z);
      if (px < -10 || py < -10 || px > S + 10 || py > S + 10) continue;
      c.fillStyle = o.color;
      c.strokeStyle = 'rgba(0,0,0,0.75)';
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(px, py, 7, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      c.fillStyle = '#0b0d10';
      c.font = '700 9px -apple-system, system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(o.label, px, py + 0.5);
    }

    // Squads: a head over shoulders, small enough for several at one compound.
    for (const k of this.squads) {
      const px = mx(k.x), py = my(k.z);
      if (px < -5 || py < -5 || px > S + 5 || py > S + 5) continue;
      c.fillStyle = k.color;
      c.strokeStyle = 'rgba(0,0,0,0.8)';
      c.lineWidth = 1.6;
      c.beginPath();
      c.arc(px, py - 2.6, 1.9, 0, Math.PI * 2);
      c.roundRect(px - 3.2, py - 0.2, 6.4, 4.2, [2.4, 2.4, 0.6, 0.6]);
      c.stroke();
      c.fill();
    }

    // A nuclear bomb: everything inside the ring dies. The white ring is the shock on its way out.
    if (this.zero) {
      const Z = this.zero, px = mx(Z.x), py = my(Z.z), r = (m: number) => Math.abs(mx(Z.x + m) - px);
      c.beginPath();
      c.arc(px, py, r(Z.kill), 0, Math.PI * 2);
      c.fillStyle = 'rgba(255,90,74,0.24)';
      c.fill();
      c.strokeStyle = '#ff5a4a';
      c.lineWidth = 2;
      c.stroke();
      if (Z.shock > 0) {
        c.beginPath();
        c.arc(px, py, r(Z.shock), 0, Math.PI * 2);
        c.strokeStyle = '#ffffff';
        c.lineWidth = 2.5;
        c.stroke();
      }
      const ex = Math.max(8, Math.min(S - 8, px)), ey = Math.max(8, Math.min(S - 8, py));
      c.beginPath();
      c.moveTo(ex, ey - 6);
      c.lineTo(ex + 6, ey);
      c.lineTo(ex, ey + 6);
      c.lineTo(ex - 6, ey);
      c.closePath();
      c.fillStyle = '#ff5a4a';
      c.strokeStyle = 'rgba(0,0,0,0.8)';
      c.lineWidth = 1.5;
      c.fill();
      c.stroke();
    }

    // Other pilots: blue arrows (team colours in a match), pinned to the edge when out of range.
    for (const k of this.pilots) {
      const px = Math.max(6, Math.min(S - 6, mx(k.x))), py = Math.max(6, Math.min(S - 6, my(k.z)));
      c.save();
      c.translate(px, py);
      c.rotate(k.heading);
      c.fillStyle = k.dead ? 'rgba(160,170,180,0.8)' : k.color ?? '#64d2ff';
      c.strokeStyle = 'rgba(0,0,0,0.75)';
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(0, -6.5);
      c.lineTo(4.5, 5);
      c.lineTo(0, 2.5);
      c.lineTo(-4.5, 5);
      c.closePath();
      c.stroke();
      c.fill();
      c.restore();
      if (!k.fixes || k.dead) continue;
      // A repair truck: the supply points' green cross beside the arrow.
      c.fillStyle = '#30d158';
      c.strokeStyle = 'rgba(0,0,0,0.75)';
      c.lineWidth = 1.5;
      const ox = px + (px > S - 18 ? -10 : 10), oy = py - (py < 18 ? -8 : 8);
      c.beginPath();
      for (const [x, y] of [[-1.3, -4], [1.3, -4], [1.3, -1.3], [4, -1.3], [4, 1.3], [1.3, 1.3], [1.3, 4], [-1.3, 4], [-1.3, 1.3], [-4, 1.3], [-4, -1.3], [-1.3, -1.3]]) c.lineTo(ox + x, oy + y);
      c.closePath();
      c.stroke();
      c.fill();
    }

    // Drones: four small rotors and a line the way it looks, ours tied to its truck.
    for (const k of this.drones) {
      const px = Math.max(6, Math.min(S - 6, mx(k.x))), py = Math.max(6, Math.min(S - 6, my(k.z)));
      if (k.mine) {
        c.strokeStyle = 'rgba(255,255,255,0.5)';
        c.lineWidth = 1;
        c.setLineDash([2, 3]);
        c.beginPath();
        c.moveTo(mx(selfX), my(selfZ));
        c.lineTo(px, py);
        c.stroke();
        c.setLineDash([]);
      }
      c.save();
      c.translate(px, py);
      c.rotate(k.heading);
      for (const [w, col] of [[3.4, 'rgba(0,0,0,0.75)'], [1.6, k.mine ? '#ffffff' : TEAM_COLORS[0]]] as const) {
        c.strokeStyle = col;
        c.lineWidth = w;
        c.beginPath();
        c.moveTo(-4, -4); c.lineTo(4, 4); c.moveTo(4, -4); c.lineTo(-4, 4); c.moveTo(0, 0); c.lineTo(0, -8);
        for (const [x, y] of [[-4, -4], [4, -4], [4, 4], [-4, 4]]) { c.moveTo(x + 2, y); c.arc(x, y, 2, 0, Math.PI * 2); }
        c.stroke();
      }
      c.restore();
    }

    // A stranded squad: the orange of its smoke, pinned to the edge when out of range.
    if (this.rescue) {
      const px = Math.max(7, Math.min(S - 7, mx(this.rescue.x))), py = Math.max(7, Math.min(S - 7, my(this.rescue.z)));
      c.fillStyle = '#ff8a1f';
      c.strokeStyle = 'rgba(0,0,0,0.75)';
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(px, py, 5.5, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      c.fillStyle = '#231102';
      c.fillRect(px - 1, py - 3.5, 2, 4.5);
      c.fillRect(px - 1, py + 2, 2, 1.6);
    }

    // Last helipad (respawn point).
    if (last) {
      const px = Math.max(6, Math.min(S - 6, mx(last.x))), py = Math.max(6, Math.min(S - 6, my(last.z)));
      c.strokeStyle = '#30d158';
      c.lineWidth = 2;
      c.beginPath();
      c.arc(px, py, 7.5, 0, Math.PI * 2);
      c.stroke();
    }

    // Aircraft (at the centre of the moving map).
    c.save();
    c.translate(mx(selfX), my(selfZ));
    c.rotate(heading);
    c.fillStyle = '#ffffff';
    c.strokeStyle = 'rgba(0,0,0,0.7)';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(0, -9);
    c.lineTo(6.5, 7);
    c.lineTo(0, 3.5);
    c.lineTo(-6.5, 7);
    c.closePath();
    c.stroke();
    c.fill();
    c.restore();

    // North mark and wind arrow.
    c.fillStyle = 'rgba(255,255,255,0.9)';
    c.font = '700 10px -apple-system, system-ui, sans-serif';
    c.fillText('N', S / 2, 9);
    const ws = Math.hypot(wind.x, wind.z);
    if (ws > 0.5) {
      c.save();
      c.translate(S - 18, S - 18);
      c.rotate(Math.atan2(wind.z, wind.x) + Math.PI / 2);
      c.strokeStyle = '#ffffff';
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(0, 8);
      c.lineTo(0, -8);
      c.moveTo(-4, -3);
      c.lineTo(0, -8);
      c.lineTo(4, -3);
      c.stroke();
      c.restore();
    }
  }
}
