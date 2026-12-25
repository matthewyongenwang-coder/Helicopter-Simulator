import type { DronePicture } from '../game/dronePilot';
import { el } from './menu';

/** The snow is drawn this small and stretched over the picture. */
const SNOW_W = 256, SNOW_H = 144;
const CELLS = 5;

/**
 * The drone pilot's goggles. The picture itself is the main instrument: snow and torn lines come
 * into it as the radio link weakens, before any number says so. Over it, only what a pilot acts
 * on: the horizon, the way home, speed and height either side of the aim, battery and link below.
 */
export class DroneOverlay {
  readonly root = el('div', { class: 'drone-overlay', 'aria-hidden': 'true' });
  private snow = el('canvas', { class: 'dx-snow', width: String(SNOW_W), height: String(SNOW_H) }) as HTMLCanvasElement;
  private horizon = el('div', { class: 'dx-horizon' });
  private speed = el('b', {});
  private height = el('b', {});
  private home = el('div', { class: 'dx-home' });
  private arrow = el('i', {});
  private range = el('span', {});
  private battery = el('div', { class: 'dx-cells' });
  private time = el('b', {});
  private low = el('div', { class: 'dx-battery' });
  private link = el('div', { class: 'dx-link' });
  private bars = el('div', { class: 'dx-bars' });
  private percent = el('b', {});
  private gone = el('div', { class: 'dx-gone' }, 'No signal');
  private ctx = this.snow.getContext('2d')!;
  private image = this.ctx.createImageData(SNOW_W, SNOW_H);
  private clock = 0;
  private last = '';
  private readonly still = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(parent: HTMLElement) {
    for (let i = 0; i < CELLS; i++) this.battery.append(el('i', {}));
    for (let i = 0; i < CELLS; i++) this.bars.append(el('i', {}));
    this.home.append(this.arrow, this.range);
    this.low.append(this.battery, this.time);
    this.link.append(this.bars, this.percent);
    this.horizon.append(el('i', {}), el('i', {}));
    this.root.append(
      el('div', { class: 'dx-lens' }), this.snow, this.horizon, el('div', { class: 'dx-aim' }), this.home,
      el('div', { class: 'dx-read dx-speed' }, this.speed, el('span', {}, 'km/h')), el('div', { class: 'dx-read dx-height' }, this.height, el('span', {}, 'm up')),
      el('div', { class: 'dx-foot' }, this.low, this.link), this.gone,
    );
    parent.append(this.root);
  }

  update(p: DronePicture | null, dt: number, fovY: number): void {
    this.root.classList.toggle('on', !!p);
    if (!p) return;
    this.drawSnow(p, dt);
    // The horizon where it really is in the picture, tipping with the airframe.
    const y = (Math.tan(p.pitch) / Math.tan(fovY / 2)) * 50;
    this.horizon.style.transform = `rotate(${p.roll.toFixed(4)}rad) translateY(${Math.max(-60, Math.min(60, y)).toFixed(2)}vh)`;
    this.arrow.style.transform = `rotate(${p.home.toFixed(3)}rad)`;
    this.gone.classList.toggle('on', p.ending > 0);
    const cells = Math.ceil((p.battery / p.charge) * CELLS), bars = Math.ceil(p.signal * CELLS), secs = Math.ceil(p.battery);
    const text = `${Math.round(p.speed * 3.6)}|${Math.round(p.height)}|${Math.round(p.range / 10)}|${secs}|${cells}|${bars}|${Math.round(p.signal * 100)}`;
    if (text === this.last) return;
    this.last = text;
    this.speed.textContent = String(Math.round(p.speed * 3.6));
    this.height.textContent = String(Math.round(p.height));
    this.range.textContent = p.range < 1000 ? `${Math.round(p.range / 10) * 10} m to truck` : `${(p.range / 1000).toFixed(1)} km to truck`;
    this.time.textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    this.percent.textContent = `${Math.round(p.signal * 100)}%`;
    [...this.battery.children].forEach((c, i) => c.classList.toggle('full', i < cells));
    [...this.bars.children].forEach((c, i) => c.classList.toggle('full', i < bars));
    this.low.classList.toggle('low', secs <= 15);
    this.link.classList.toggle('low', p.signal < 0.35);
  }

  /** Snow over the whole picture, thicker in drifting bands, as the link goes. */
  private drawSnow(p: DronePicture, dt: number): void {
    const loss = Math.max(1 - p.signal, p.ending > 0 ? 0.75 + 0.25 * p.ending : 0);
    this.snow.style.opacity = Math.min(0.88, Math.pow(loss, 1.2)).toFixed(3);
    this.clock += dt;
    if (this.clock < (this.still.matches ? 0.5 : 0.045)) return;
    this.clock = 0;
    const d = this.image.data, t = performance.now() / 1000;
    for (let y = 0; y < SNOW_H; y++) {
      const band = Math.sin(y * 0.09 - t * 5) + Math.sin(y * 0.031 + t * 3.1), torn = band > 1.35 - loss;
      for (let x = 0; x < SNOW_W; x++) {
        const k = (y * SNOW_W + x) * 4, r = Math.random(), lit = r < 0.12 + loss * 0.55;
        const v = torn ? 90 + r * 150 : r * 420;
        d[k] = d[k + 1] = v;
        d[k + 2] = v * 1.04;
        d[k + 3] = lit || torn ? 235 : 60 * loss;
      }
    }
    this.ctx.putImageData(this.image, 0, 0);
  }
}
