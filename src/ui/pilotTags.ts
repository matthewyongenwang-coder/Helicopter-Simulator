import { PVP } from '../data/weapons';
import { el } from './menu';

export interface PilotTag {
  name: string;
  x: number;
  y: number;
  z: number;
  dist: number;
  dead: boolean;
  /** How far over `y` the marker hangs, m. */
  up: number;
  /** In a match: on this player's team (blue) or the other (red). */
  friend?: boolean;
}

/** Markers show for pilots within this range (the minimap still shows the rest). */
const RANGE = PVP.markerRange;

const km = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

/** A marker with callsign and distance over every other pilot within 3 km. */
export class PilotTags {
  private tags: { root: HTMLElement; label: HTMLElement; text: string; look: string }[] = [];

  constructor(private root: HTMLElement) {}

  update(list: PilotTag[], project: (x: number, y: number, z: number) => { x: number; y: number; front: boolean }): void {
    while (this.tags.length < list.length) {
      const label = el('span', {});
      const r = el('div', { class: 'marker pilot', 'aria-hidden': 'true' }, el('b', {}), label);
      this.root.append(r);
      this.tags.push({ root: r, label, text: '', look: '' });
    }
    const W = window.innerWidth, H = window.innerHeight;
    this.tags.forEach((t, i) => {
      const p = list[i];
      const s = p && p.dist < RANGE ? project(p.x, p.y + p.up, p.z) : null;
      if (!p || !s || !s.front || s.x < 0 || s.y < 0 || s.x > W || s.y > H) {
        t.root.style.display = 'none';
        return;
      }
      t.root.style.display = '';
      t.root.style.transform = `translate(${s.x}px, ${s.y}px)`;
      // The page is only touched where something changed: with a full match there are dozens of these.
      const look = `marker pilot${p.dead ? ' dead' : ''}${p.friend === undefined ? '' : p.friend ? ' friend' : ' enemy'}`;
      if (look !== t.look) t.root.className = t.look = look;
      // textContent, never innerHTML: callsigns come from other players.
      const text = `${p.name} · ${km(p.dist)}`;
      if (text !== t.text) t.label.textContent = t.text = text;
    });
  }

  hide(): void {
    for (const t of this.tags) t.root.style.display = 'none';
  }
}
