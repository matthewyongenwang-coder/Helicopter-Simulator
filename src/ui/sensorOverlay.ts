import { el } from './menu';

/** What the gunship's sensor overlay shows this frame. */
export interface SensorFrame {
  /** Picture (IR WHT, IR BHT, TV) and field of view, degrees. */
  mode: string;
  fov: number;
  gun: string;
  rounds: number;
  /** Slant range to what is under the crosshair, m (0: nothing), and the round's flight time, s. */
  range: number;
  tof: number;
  bears: boolean;
  /** Orbit: off, joining, or on the circle; locked closes the brackets round the crosshair. */
  orbit: 'off' | 'inbound' | 'orbit';
  keys: { zoom: string; mode: string; gun: string; lock: string };
}

/**
 * The gunship sensor's symbology over its picture: corner brackets that close round the
 * crosshair when the area is locked, the picture and field of view top left, the gun and its
 * rounds top right, the orbit's state at the top, slant range and time of flight bottom left,
 * and whether the gun bears bottom centre. Text only changes when its value does.
 */
export class SensorOverlay {
  readonly root = el('div', { class: 'sensor-overlay', 'aria-hidden': 'true' });
  private cross = el('div', { class: 'sx-cross' });
  private box = el('div', { class: 'sx-box' });
  private tl = el('div', { class: 'sx-text sx-tl' });
  private tr = el('div', { class: 'sx-text sx-tr' });
  private top = el('div', { class: 'sx-text sx-top' });
  private bl = el('div', { class: 'sx-text sx-bl' });
  private arc = el('div', { class: 'sx-arc' });
  private br = el('div', { class: 'sx-text sx-br' });
  private last = '';

  constructor(parent: HTMLElement) {
    for (let i = 0; i < 4; i++) this.box.append(el('i', {}));
    this.root.append(this.cross, this.box, this.tl, this.tr, this.top, this.bl, this.arc, this.br);
    parent.append(this.root);
  }

  set visible(on: boolean) {
    this.root.classList.toggle('on', on);
  }

  update(f: SensorFrame): void {
    const fovName = f.fov > 30 ? 'WFOV' : f.fov > 10 ? 'MFOV' : 'NFOV';
    const key = `${f.mode}|${f.fov}|${f.gun}|${f.rounds}|${Math.round(f.range / 10)}|${f.tof.toFixed(1)}|${f.bears}|${f.orbit}`;
    if (key === this.last) return;
    this.last = key;
    this.tl.textContent = `${f.mode}  ${fovName} ${f.fov}°`;
    this.tr.textContent = `${f.gun}  ${f.rounds}`;
    this.top.textContent = f.orbit === 'orbit' ? 'TRACK · ORBIT' : f.orbit === 'inbound' ? 'TRACK · JOINING ORBIT' : `SLEW · ${f.keys.lock} TO LOCK AREA`;
    this.bl.textContent = f.range > 0 ? `SLR ${(f.range / 1000).toFixed(2)} KM\nTOF ${f.tof.toFixed(1)} S` : 'SLR ----';
    this.arc.textContent = f.bears ? 'IN ARC' : 'NO ARC';
    this.arc.classList.toggle('out', !f.bears);
    this.br.textContent = `${f.keys.zoom} ZOOM   ${f.keys.mode} IR/TV   ${f.keys.gun} GUN`;
    this.box.classList.toggle('locked', f.orbit !== 'off');
  }
}
