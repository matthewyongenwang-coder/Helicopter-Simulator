import type { HandArm } from '../data/arms';
import type { Hands } from '../game/hands';
import { el } from './menu';

export interface FootHudFrame {
  hands: Hands;
  health: number;
  stamina: number;
  /** 0 standing, 1 on one knee. */
  kneel: number;
  aim: number;
  /** Half the angle rounds stray by, and the view's vertical field, radians. */
  spread: number;
  fov: number;
  /** What is under the sights, m (0: nothing in reach). */
  range: number;
  onTarget: boolean;
  /** The missile's seeker: 0 searching to 1 locked. */
  lock: number;
  locked: boolean;
  swimming: boolean;
  /** What the get-in key does here. */
  prompt: string | null;
  keys: Record<string, string>;
  alive: boolean;
  /** Fresh magazines are to be had here. */
  resting: boolean;
}

const NS = 'http://www.w3.org/2000/svg';
const s = (tag: string, a: Record<string, string | number>): SVGElement => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(a)) n.setAttribute(k, String(v));
  return n;
};

/** A curved magazine, seen from the side, with the rounds still in it standing in the window. */
function magazine(rounds: number, full: number): SVGElement {
  const v = s('svg', { viewBox: '0 0 34 62', width: 34, height: 62, class: 'mag' });
  v.append(s('path', { d: 'M7 2h20l1 18c.4 13 2 25 5 37l-20 3.5C9 48 7.4 34 7 20z', class: 'mag-body' }));
  const rows = 15, left = (rounds / full) * rows;
  for (let i = 0; i < rows; i++) {
    // From the bottom: the spring pushes what is left up to the lips.
    const t = i / (rows - 1), y = 6 + t * 49, x = 10 + t * t * 4.6, on = i < left;
    v.append(s('path', { d: `M${x.toFixed(1)} ${y.toFixed(1)}h11.5l2.6 .9-2.6 .9H${x.toFixed(1)}z`, class: on ? 'round' : 'round gone', transform: `rotate(${(-t * 9).toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})` }));
  }
  return v;
}

/** A launcher tube with its round in it, or empty. */
function tube(loaded: boolean, seeker: boolean): SVGElement {
  const v = s('svg', { viewBox: '0 0 84 30', width: 84, height: 30, class: 'mag' });
  v.append(s('path', { d: seeker ? 'M4 9h74v9H4zM26 18h22l-3 6h-5l-1 5h-5l1-5h-7z' : 'M8 8h60l8-3v16l-8-3H8zM24 18h5l-1 8h-5zM42 18h5l-1 8h-5z', class: 'mag-body' }));
  if (loaded) v.append(s('path', { d: seeker ? 'M9 11.4h52l6 2-6 2H9z' : 'M14 10.6h34l10 2.4-10 2.4H14z', class: 'round' }));
  return v;
}

/** The soldier's own display: an aiming mark that opens with the spread, what is loaded, health and breath. */
export class FootHud {
  private readonly cross = el('div', { class: 'foot-cross' });
  private readonly arms = ['n', 'e', 's', 'w'].map((d) => el('i', { class: d }));
  private readonly tubeSight = el('div', { class: 'tube-sight' });
  private readonly rangeText = el('span', { class: 'num' });
  private readonly gun = el('div', { class: 'foot-gun hud-panel' });
  private readonly count = el('b', { class: 'num' });
  private readonly spare = el('span', { class: 'num' });
  private readonly picture = el('div', { class: 'foot-mag' });
  private readonly name = el('div', { class: 'foot-name' });
  private readonly racks = el('div', { class: 'foot-racks' });
  private readonly state = el('div', { class: 'foot-state' });
  private readonly body = el('div', { class: 'foot-body hud-panel' });
  private readonly man: SVGElement;
  private readonly life = el('b', { class: 'num' });
  private readonly lifeBar = el('i', {});
  private readonly breath = el('i', {});
  private readonly prompt = el('div', { class: 'foot-prompt' });
  private lastGun = '';
  private lastPrompt = '';
  private lastPose = -1;
  private seen = false;
  private along = false;

  constructor(private readonly root: HTMLElement) {
    this.cross.append(...this.arms, el('i', { class: 'c' }));
    this.tubeSight.append(el('i', { class: 'l' }), el('i', { class: 'r' }), el('i', { class: 'p' }), this.rangeText);
    this.gun.append(el('div', { class: 'foot-load' }, el('div', { class: 'foot-count' }, this.count, this.spare), this.picture), this.name, this.state, this.racks);
    this.man = s('svg', { viewBox: '0 0 30 48', width: 30, height: 48, class: 'foot-man' });
    this.body.append(this.man, el('div', { class: 'foot-bars' }, el('div', { class: 'foot-life' }, this.life, el('span', {}, 'Health')), el('div', { class: 'foot-bar life' }, this.lifeBar), el('div', { class: 'foot-bar breath' }, this.breath)));
    root.append(this.cross, this.tubeSight, this.gun, this.body, this.prompt);
    this.show(false);
  }

  /** `riding`: along in someone else's vehicle, with nothing to aim. */
  show(on: boolean, riding = false): void {
    if (on !== this.seen) this.root.classList.toggle('on-foot', (this.seen = on));
    if (riding !== this.along) this.root.classList.toggle('riding', (this.along = riding));
  }

  update(f: FootHudFrame): void {
    const H = f.hands, a = H.arm, i = H.i;
    // The gap between the marks is where nine rounds in ten land.
    const px = Math.min(120, (Math.tan(f.spread * 1.7) / Math.tan(f.fov / 2)) * (window.innerHeight / 2));
    const rifle = a.look === 'rifle', cross = f.alive && !f.swimming && f.aim < 0.6 && !(H.reloading > 0) && H.drawing <= 0.1;
    this.cross.classList.toggle('on', cross);
    this.cross.classList.toggle('hot', f.onTarget);
    const gap = Math.max(4, px);
    [[0, -1], [1, 0], [0, 1], [-1, 0]].forEach(([x, y], k) => (this.arms[k].style.transform = `translate(${(x * gap).toFixed(1)}px, ${(y * gap).toFixed(1)}px)`));
    const tubeOn = f.alive && !rifle && f.aim >= 0.6;
    this.tubeSight.className = `tube-sight${tubeOn ? ' on' : ''}${a.look === 'seeker' ? ' seeker' : ''}${f.locked ? ' locked' : ''}${f.onTarget ? ' hot' : ''}`;
    if (tubeOn) {
      this.tubeSight.style.setProperty('--lock', f.lock.toFixed(2));
      const t = a.look === 'seeker' ? (f.locked ? 'Locked · fire' : f.lock > 0.02 ? 'Locking' : 'Point at an aircraft') : f.range > 0 ? `${Math.round(f.range)} m` : '';
      if (this.rangeText.textContent !== t) this.rangeText.textContent = t;
    }

    const mag = H.mags[i], spare = H.spares[i], reload = H.reloading > 0 ? Math.round((1 - H.reloading / a.reload) * 20) : -1;
    const key = `${i}|${mag}|${spare}|${reload}|${H.mags.join()}|${H.spares.join()}|${f.resting && !H.full}|${f.keys.respawn}`;
    if (key !== this.lastGun) {
      this.lastGun = key;
      this.count.textContent = String(mag);
      this.spare.textContent = String(spare);
      this.gun.classList.toggle('low', mag <= a.mag * 0.2);
      this.picture.replaceChildren(rifle ? magazine(mag, a.mag) : tube(mag > 0, a.look === 'seeker'));
      this.name.textContent = a.name;
      const empty = mag === 0 && spare === 0, say = reload >= 0 ? 'Reloading' : f.resting && !H.full ? 'Restocking' : empty ? 'Empty' : mag <= a.mag * 0.2 && spare > 0 && rifle ? `${f.keys.respawn} to reload` : '';
      this.state.textContent = say;
      this.state.style.setProperty('--p', reload >= 0 ? String(reload / 20) : '0');
      this.state.classList.toggle('busy', reload >= 0);
      this.racks.replaceChildren(...H.arms.map((w: HandArm, k) => el('div', { class: `rack${k === i ? ' held' : ''}${H.mags[k] + H.spares[k] ? '' : ' out'}` },
        el('kbd', {}, f.keys[['formHeli', 'formJet', 'formGround'][k]] ?? f.keys.switchAmmo), el('span', {}, w.short), el('b', { class: 'num' }, String(H.mags[k] + H.spares[k])))));
    }

    const hp = Math.max(0, Math.round(f.health * 100));
    if (this.life.textContent !== String(hp)) this.life.textContent = String(hp);
    this.body.classList.toggle('hurt', hp < 40);
    this.lifeBar.style.transform = `scaleX(${Math.max(0, f.health).toFixed(3)})`;
    this.breath.style.transform = `scaleX(${f.stamina.toFixed(3)})`;
    this.breath.parentElement!.classList.toggle('full', f.stamina > 0.995);
    const pose = f.swimming ? 2 : f.kneel > 0.5 ? 1 : 0;
    if (pose !== this.lastPose) {
      this.lastPose = pose;
      const d = pose === 1
        ? '<circle cx="14" cy="15" r="4.2"/><path d="M14 20c-4 1-5 5-5 11l3 1 7 1v12h4M12 32l-2 6 1 7H4M13 24l8 3 7-2" />'
        : pose === 2
          ? '<circle cx="23" cy="20" r="4.2"/><path d="M19 24 6 30l-4 5M17 25l-4-8-7-1M2 41c4-3 7-3 10 0s6 3 9 0 5-3 8-1"/>'
          : '<circle cx="15" cy="6" r="4.2"/><path d="M15 11v17M15 28l-5 18M15 28l5 18M15 14l-5 8 8 3M15 14l6 6 6-3"/>';
      this.man.innerHTML = d;
    }
    const p = f.alive ? (f.prompt ?? '') : '';
    if (p !== this.lastPrompt) {
      this.lastPrompt = p;
      if (p) this.prompt.replaceChildren(el('kbd', {}, f.keys.getInOut), el('span', {}, p));
      this.prompt.classList.toggle('on', !!p);
    }
  }
}
