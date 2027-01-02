import type { Combat } from '../game/combat';
import { TOUCH } from '../game/device';
import { el } from './menu';
import type { Minimap } from './minimap';

export interface FireMapHost {
  /** The map renderer (its own instance: a fixed, large view). */
  map: Minimap;
  combat: Combat;
  /** The launcher vehicle: position and heading (rad, clockwise from north). */
  self(): { x: number; z: number; heading: number };
  /** The launcher is laid on the target (rounds may leave). */
  laid(): boolean;
  /** The battlefield's half side (m) in a match, or 0 in the open world. */
  bounds: number;
  /** Copy the moving map's markers (compounds, supply points, other players, objectives). */
  markers(map: Minimap): void;
  onOpenChange(open: boolean): void;
}

const SALVOS = [1, 2, 3, 6];
const PICK = TOUCH ? 'Tap the map to pick a target.' : 'Click the map to pick a target.';

/**
 * The fire map for rocket artillery: the whole battlefield (or everything in
 * reach, in the open world) from above. Click to pick a target; the range rings
 * show where each round can and cannot go. Fire from the panel, or with the
 * fire button (rockets) and the missile button (the heavy missile). The truck
 * keeps driving and the launcher swings onto the bearing on its own.
 */
export class FireMap {
  isOpen = false;
  private scrim: HTMLElement;
  private wrap = el('div', { class: 'fm-map' });
  private overlay = document.createElement('canvas');
  private octx = this.overlay.getContext('2d')!;
  private dpr = Math.min(2, window.devicePixelRatio || 1);
  private size = 600;
  private salvo = 6;
  private zoom = 1;
  private center: { x: number; z: number } | null = null;
  private hover: { x: number; z: number } | null = null;
  private readonly targetLine = el('div', { class: 'fm-big num' }, '—');
  private readonly targetSub = el('div', { class: 'fm-sub' }, PICK);
  private readonly status = el('div', { class: 'fm-status' });
  private readonly rocketCount = el('span', { class: 'num' });
  private readonly heavyCount = el('span', { class: 'num' });
  private readonly fireRockets: HTMLButtonElement;
  private readonly fireHeavy: HTMLButtonElement;
  private readonly salvoSeg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Rockets per salvo' });
  private readonly inFlight = el('div', { class: 'fm-sub' });

  constructor(root: HTMLElement, private host: FireMapHost) {
    this.overlay.className = 'fm-overlay';
    this.wrap.append(host.map.canvas, this.overlay);
    this.fireRockets = el('button', { class: 'btn primary wide', onclick: () => this.fire('rocket') }, 'Fire rockets');
    this.fireHeavy = el('button', { class: 'btn wide', onclick: () => this.fire('heavy') }, 'Fire heavy missile');
    for (const n of SALVOS) {
      this.salvoSeg.append(el('button', { 'aria-pressed': String(n === this.salvo), onclick: () => this.setSalvo(n) }, String(n)));
    }
    const panel = el('aside', { class: 'fm-panel glass' },
      el('h2', {}, 'Fire mission'),
      el('div', { class: 'panel-title' }, 'Target'),
      this.targetLine,
      this.targetSub,
      this.status,
      el('div', { class: 'panel-title' }, 'Guided rockets'),
      el('div', { class: 'fm-row' }, el('span', {}, 'Left'), this.rocketCount),
      el('div', { class: 'fm-row' }, el('span', {}, 'Per salvo'), this.salvoSeg),
      this.fireRockets,
      el('div', { class: 'panel-title' }, 'Heavy missile'),
      el('div', { class: 'fm-row' }, el('span', {}, 'Left'), this.heavyCount),
      this.fireHeavy,
      el('div', { class: 'panel-title' }, 'In flight'),
      this.inFlight,
      el('div', { class: 'fm-foot' },
        el('span', { class: 'tip' }, TOUCH ? 'Pinch the map to zoom' : 'Scroll to zoom · F rockets · G heavy · Esc close'),
        el('button', { class: 'btn', onclick: () => this.close() }, 'Close'),
      ),
    );
    this.scrim = el('div', { class: 'fm-scrim', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Fire mission map' }, this.wrap, panel);
    this.overlay.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.pointerType === 'touch') {
        this.touches.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
        if (this.touches.size > 1) this.pinched = true;
        return;
      }
      const w = this.pick(e);
      this.host.combat.setArtyTarget(w.x, w.z);
      this.render();
    });
    this.overlay.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') this.pinch(e);
      else this.hover = this.pick(e);
    });
    for (const t of ['pointerup', 'pointercancel'] as const) this.overlay.addEventListener(t, (e) => {
      if (!this.touches.delete(e.pointerId)) return;
      // One finger down and up again picks the target; two were only moving the map.
      if (t === 'pointerup' && !this.pinched) {
        const w = this.pick(e);
        this.host.combat.setArtyTarget(w.x, w.z);
        this.render();
      }
      if (!this.touches.size) this.pinched = false;
    });
    this.overlay.addEventListener('pointerleave', () => (this.hover = null));
    this.overlay.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomTo(this.zoom * (e.deltaY < 0 ? 1.25 : 0.8), this.pick(e), e);
    }, { passive: false });
    window.addEventListener('resize', () => this.isOpen && this.layout());
    root.append(this.scrim);
  }

  /** Zoom, with the point `at` of the world under this point of the screen. */
  private zoomTo(zoom: number, at: { x: number; z: number }, e: { clientX: number; clientY: number }): void {
    this.zoom = Math.max(1, Math.min(6, zoom));
    const r = this.baseView().radius / this.zoom;
    const rect = this.overlay.getBoundingClientRect();
    const fx = (e.clientX - rect.left) / rect.width - 0.5, fz = (e.clientY - rect.top) / rect.height - 0.5;
    this.center = this.zoom === 1 ? null : { x: at.x - fx * 2 * r, z: at.z - fz * 2 * r };
  }

  /** Fingers on the map, and whether there has been more than one since the first came down. */
  private readonly touches = new Map<number, { clientX: number; clientY: number }>();
  private pinched = false;

  /** Two fingers: the map stays under them as they part, close and move. */
  private pinch(e: PointerEvent): void {
    const mine = this.touches.get(e.pointerId);
    if (!mine) return;
    const other = [...this.touches].find(([id]) => id !== e.pointerId)?.[1];
    if (!other) return;
    const mid = (a: typeof mine) => ({ clientX: (a.clientX + other.clientX) / 2, clientY: (a.clientY + other.clientY) / 2 });
    const wide = (a: typeof mine) => Math.max(20, Math.hypot(a.clientX - other.clientX, a.clientY - other.clientY));
    const at = this.pick(mid(mine)), was = wide(mine), now = { clientX: e.clientX, clientY: e.clientY };
    this.touches.set(e.pointerId, now);
    this.zoomTo((this.zoom * wide(now)) / was, at, mid(now));
    this.render();
  }

  private pick(e: { clientX: number; clientY: number }): { x: number; z: number } {
    const rect = this.overlay.getBoundingClientRect();
    return this.host.map.toWorld(((e.clientX - rect.left) / rect.width) * this.size, ((e.clientY - rect.top) / rect.height) * this.size);
  }

  /** The whole battlefield in a match; everything in reach (and a little more) in the open world. */
  private baseView(): { x: number; z: number; radius: number } {
    const max = this.host.combat.loadout.artillery?.rocket.maxRange ?? 9000;
    if (this.host.bounds > 0) return { x: 0, z: 0, radius: this.host.bounds * 1.06 };
    const s = this.host.self();
    return { x: s.x, z: s.z, radius: max * 1.08 };
  }

  private setSalvo(n: number): void {
    this.salvo = n;
    for (const b of this.salvoSeg.children) b.setAttribute('aria-pressed', String(b.textContent === String(n)));
  }

  /** Fire at the picked point. */
  fire(kind: 'rocket' | 'heavy'): void {
    this.host.combat.fireArty(kind, kind === 'rocket' ? this.salvo : 1);
    this.render();
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.zoom = 1;
    this.center = null;
    this.touches.clear();
    this.pinched = false;
    this.scrim.classList.add('open');
    this.layout();
    this.host.onOpenChange(true);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.scrim.classList.remove('open');
    this.host.onOpenChange(false);
  }

  private layout(): void {
    const W = window.innerWidth, H = window.innerHeight;
    const size = TOUCH
      // A phone held upright has the map on top and the panel under it.
      ? Math.max(220, Math.floor(W < H ? Math.min(W - 32, H * 0.48) : Math.min(H - 32, W - 380)))
      : Math.max(280, Math.floor(Math.min(H - 48, W - 400)));
    this.size = size;
    this.host.map.resize(size);
    this.overlay.width = this.overlay.height = Math.round(size * this.dpr);
    this.overlay.style.width = this.overlay.style.height = `${size}px`;
    this.wrap.style.width = this.wrap.style.height = `${size}px`;
  }

  /** Redraw: call every frame while open. */
  render(): void {
    if (!this.isOpen) return;
    const H = this.host, C = H.combat, A = C.loadout.artillery;
    const base = this.baseView();
    const r = base.radius / this.zoom;
    const c = this.center ?? base;
    H.map.view = { x: c.x, z: c.z, radius: r };
    H.map.bounds = H.bounds;
    H.markers(H.map);
    const s = H.self();
    H.map.draw(s.x, s.z, s.heading, null, { x: 0, z: 0 });
    if (!A) return;

    const g = this.octx, S = this.size, M = H.map;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, S, S);
    const px = (m: number) => m * M.last.scale;
    const me = M.toMap(s.x, s.z);

    // Kilometre grid, labelled along the edges.
    g.strokeStyle = 'rgba(255,255,255,0.12)';
    g.lineWidth = 1;
    g.font = '600 10px -apple-system, system-ui, sans-serif';
    g.fillStyle = 'rgba(255,255,255,0.55)';
    const step = r > 6000 ? 1000 : 500;
    const x0 = Math.ceil((c.x - r) / step) * step, z0 = Math.ceil((c.z - r) / step) * step;
    for (let x = x0; x <= c.x + r; x += step) {
      const p = M.toMap(x, c.z).x;
      g.beginPath(); g.moveTo(p, 0); g.lineTo(p, S); g.stroke();
      if (x % 1000 === 0) g.fillText(`${x / 1000}`, p + 3, 12);
    }
    for (let z = z0; z <= c.z + r; z += step) {
      const p = M.toMap(c.x, z).y;
      g.beginPath(); g.moveTo(0, p); g.lineTo(S, p); g.stroke();
      if (z % 1000 === 0) g.fillText(`${-z / 1000}`, 3, p - 3);
    }

    // Spawn areas: no fire, hatched in red.
    for (const [zx0, zz0, zx1, zz1] of C.noFireZones) {
      const a = M.toMap(zx0, zz0), b = M.toMap(zx1, zz1);
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      g.fillStyle = 'rgba(255,69,58,0.16)';
      g.fillRect(x, y, w, h);
      g.strokeStyle = 'rgba(255,99,88,0.7)';
      g.lineWidth = 1;
      g.strokeRect(x, y, w, h);
      if (w > 40) {
        g.fillStyle = 'rgba(255,140,130,0.9)';
        g.fillText('NO FIRE', x + 3, y + 11);
      }
    }

    // Range: the dead zone around the launcher shaded, and a ring for each limit.
    g.fillStyle = 'rgba(255,69,58,0.14)';
    g.beginPath(); g.arc(me.x, me.y, px(A.rocket.minRange), 0, Math.PI * 2); g.fill();
    g.setLineDash([6, 5]);
    g.lineWidth = 1.5;
    g.strokeStyle = 'rgba(255,99,88,0.9)';
    g.beginPath(); g.arc(me.x, me.y, px(A.rocket.minRange), 0, Math.PI * 2); g.stroke();
    g.strokeStyle = 'rgba(255,159,10,0.85)';
    g.beginPath(); g.arc(me.x, me.y, px(A.heavy.minRange), 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.lineWidth = 2;
    g.beginPath(); g.arc(me.x, me.y, px(A.rocket.maxRange), 0, Math.PI * 2); g.stroke();
    g.textAlign = 'center';
    const label = (txt: string, rad: number, col: string) => {
      g.fillStyle = col;
      g.fillText(txt, me.x, me.y - px(rad) - 4);
    };
    label(`${(A.rocket.minRange / 1000).toFixed(0)} km min · rockets`, A.rocket.minRange, 'rgba(255,120,110,0.95)');
    label(`${(A.heavy.minRange / 1000).toFixed(0)} km min · heavy`, A.heavy.minRange, 'rgba(255,179,64,0.95)');
    label(`${(A.rocket.maxRange / 1000).toFixed(0)} km max`, A.rocket.maxRange, 'rgba(255,255,255,0.9)');
    g.textAlign = 'left';

    // Recent impacts, fading.
    for (const sp of C.artySplashes) {
      const age = C.time - sp.t;
      if (age > 30) continue;
      const p = M.toMap(sp.x, sp.z), k = 1 - age / 30;
      g.fillStyle = `rgba(255,140,40,${0.55 * k})`;
      g.beginPath(); g.arc(p.x, p.y, Math.max(3, px(sp.heavy ? 60 : 28)), 0, Math.PI * 2); g.fill();
    }

    // Rounds in flight: a dot and a short tail.
    let flying = 0, firstEta = Infinity;
    for (const m of C.missiles) {
      if (!m.arty || !m.alive || m.remote) continue;
      flying++;
      const p = M.toMap(m.x, m.z);
      g.strokeStyle = 'rgba(255,255,255,0.6)';
      g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x - m.dx * 10, p.y - m.dz * 10); g.stroke();
      g.fillStyle = '#ffd60a';
      g.beginPath(); g.arc(p.x, p.y, 3, 0, Math.PI * 2); g.fill();
      if (m.target.kind === 'point') firstEta = Math.min(firstEta, Math.hypot(m.target.x - m.x, m.target.z - m.z) / Math.max(150, m.speed * 0.8));
    }

    // Hover: the distance from the launcher.
    if (this.hover) {
      const p = M.toMap(this.hover.x, this.hover.z);
      const d = Math.hypot(this.hover.x - s.x, this.hover.z - s.z);
      g.font = '600 11px -apple-system, system-ui, sans-serif';
      g.fillStyle = 'rgba(0,0,0,0.6)';
      g.fillRect(p.x + 10, p.y + 8, 56, 18);
      g.fillStyle = '#fff';
      g.fillText(`${(d / 1000).toFixed(2)} km`, p.x + 14, p.y + 21);
    }

    // The target: a crosshair, the line of fire to it, and the rockets' spread.
    const t = C.artyTarget;
    const q = C.artyQueue;
    if (t) {
      const p = M.toMap(t.x, t.z);
      const ok = C.artyCheck('rocket', t.x, t.z).ok || C.artyCheck('heavy', t.x, t.z).ok;
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.setLineDash([3, 5]);
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(me.x, me.y); g.lineTo(p.x, p.y); g.stroke();
      g.setLineDash([]);
      g.strokeStyle = ok ? '#30d158' : '#ff453a';
      g.lineWidth = 2;
      g.beginPath(); g.arc(p.x, p.y, 10, 0, Math.PI * 2); g.stroke();
      g.beginPath();
      g.moveTo(p.x - 16, p.y); g.lineTo(p.x - 5, p.y); g.moveTo(p.x + 5, p.y); g.lineTo(p.x + 16, p.y);
      g.moveTo(p.x, p.y - 16); g.lineTo(p.x, p.y - 5); g.moveTo(p.x, p.y + 5); g.lineTo(p.x, p.y + 16);
      g.stroke();
      g.strokeStyle = 'rgba(48,209,88,0.5)';
      g.beginPath(); g.arc(p.x, p.y, Math.max(4, px(A.rocket.spread * 2)), 0, Math.PI * 2); g.stroke();
    }

    // Panel.
    this.rocketCount.textContent = `${C.rocketsLeft} / ${A.rocket.count}`;
    this.heavyCount.textContent = `${C.heavyLeft} / ${A.heavy.count}`;
    if (t) {
      const d = Math.hypot(t.x - s.x, t.z - s.z);
      const brg = ((Math.atan2(t.x - s.x, -(t.z - s.z)) * 180) / Math.PI + 360) % 360;
      this.targetLine.textContent = `${(d / 1000).toFixed(2)} km · ${Math.round(brg).toString().padStart(3, '0')}°`;
      const rk = C.artyCheck('rocket', t.x, t.z), hv = C.artyCheck('heavy', t.x, t.z);
      this.targetSub.textContent = `Rockets: ${rk.why}${rk.ok ? ` · ~${Math.round(C.artyFlightTime('rocket', d))} s` : ''}\nHeavy: ${hv.why}${hv.ok ? ` · ~${Math.round(C.artyFlightTime('heavy', d))} s` : ''}`;
      this.fireRockets.disabled = !rk.ok || !!q;
      this.fireHeavy.disabled = !hv.ok || !!q;
    } else {
      this.targetLine.textContent = '—';
      this.targetSub.textContent = PICK;
      this.fireRockets.disabled = this.fireHeavy.disabled = true;
    }
    let st = 'Launcher stowed', state = '';
    if ((q || t) && H.laid() && C.artyMasked) {
      st = 'Line of fire blocked: move into the open, clear of buildings and hills';
      state = 'blocked';
    } else if (q) {
      st = H.laid() ? `Firing · ${q.n} to go` : 'Laying the launcher on the bearing…';
      state = H.laid() ? 'firing' : 'laying';
    } else if (t) {
      st = H.laid() ? 'Laid on target · ready' : 'Laying the launcher…';
      state = H.laid() ? 'ready' : 'laying';
    }
    this.status.textContent = st;
    this.status.dataset.state = state;
    this.inFlight.textContent = flying ? `${flying} round${flying === 1 ? '' : 's'} · first impact in ~${Math.max(0, Math.round(firstEta))} s` : 'Nothing in the air';
  }
}
