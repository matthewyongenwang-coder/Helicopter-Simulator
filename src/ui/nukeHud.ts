import { NUKE, shockTime } from '../data/nuke';
import type { NukeEvent, NukeWar } from '../game/nuke';
import { el } from './menu';

export interface NukeHudFrame {
  war: NukeWar;
  events: NukeEvent[];
  /** This player. */
  x: number; z: number;
  alive: boolean;
  /** How white the flash turns the screen, where the picture itself does not show it (0 up; 3 is all of it). */
  white: number;
  /** Players here cannot hurt each other: somebody else's bomb does this one no harm. */
  spared: (b: { mine: boolean }) => boolean;
  /** Who a bomb belongs to: the name to show, and whether they are on this player's side. */
  owner: (by: number, mine: boolean) => { name: string; friend: boolean };
  /** Something to say in the middle of the screen. */
  say: (text: string, kind: 'ok' | 'info' | 'warn') => void;
  project: (x: number, y: number, z: number) => { x: number; y: number; front: boolean };
}

/** The ruler runs from ground zero to here, m: a little past where the shock can still throw an aircraft about. */
const SPAN = 32000;
const at = (d: number) => `${(Math.min(1, d / SPAN) * 100).toFixed(2)}%`;
const km = (d: number) => `${(d / 1000).toFixed(d < 20000 ? 1 : 0)} km`;

/**
 * The nuclear warning, for everyone in the game. One instrument, a ruler laid out from ground zero:
 * how far the blast kills, where you stand on it, and once the bomb has burst the shock coming down
 * it toward you. Over it, the one number that matters: seconds until it bursts, then seconds until
 * the shock is here. In the world, a mark on the bomb and one on the ground under it.
 */
export class NukeHud {
  private root = el('section', { class: 'nuke-card', role: 'status', 'aria-label': 'Nuclear warning' });
  private who = el('span', { class: 'nk-who' });
  private count = el('b', { class: 'nk-count num' });
  private unit = el('span', { class: 'nk-unit' });
  private you = el('i', { class: 'nk-you' });
  private front = el('i', { class: 'nk-front' });
  private order = el('p', { class: 'nk-order', 'aria-live': 'polite' });
  private far = el('span', { class: 'nk-far num' });
  private flash = el('div', { class: 'nk-flash', 'aria-hidden': 'true' });
  private marks = [this.mark('bomb'), this.mark('zero')];
  private lastOrder = '';
  private lastCount = '';

  constructor(parent: HTMLElement, stack: HTMLElement) {
    const track = el('div', { class: 'nk-track', 'aria-hidden': 'true' }, el('i', { class: 'nk-kill' }), el('i', { class: 'nk-reach' }), this.front, this.you);
    track.style.setProperty('--kill', at(NUKE.kill));
    track.style.setProperty('--reach', at(NUKE.reach));
    const edge = el('span', { class: 'nk-edge num' }, km(NUKE.kill));
    edge.style.left = at(NUKE.kill);
    this.root.append(
      el('div', { class: 'nk-head' }, el('div', { class: 'nk-name' }, el('strong', {}, 'Nuclear bomb'), this.who), el('div', { class: 'nk-clock' }, this.count, this.unit)),
      track,
      el('div', { class: 'nk-scale', 'aria-hidden': 'true' }, el('span', {}, 'Ground zero'), edge, this.far),
      this.order,
    );
    this.root.style.display = 'none';
    stack.prepend(this.root);
    // Under everything else on the screen: a card must stay readable with the bomb behind it.
    parent.prepend(this.flash, ...this.marks.map((m) => m.root));
    this.flash.style.display = 'none';
  }

  private mark(kind: 'bomb' | 'zero') {
    const label = el('b', { class: 'num' }), root = el('div', { class: `nk-mark ${kind}`, 'aria-hidden': 'true' }, el('i', {}), label);
    root.style.display = 'none';
    return { root, label };
  }

  hide(): void {
    this.flash.style.display = 'none';
    this.stow();
  }

  private stow(): void {
    this.root.style.display = 'none';
    for (const m of this.marks) m.root.style.display = 'none';
  }

  update(f: NukeHudFrame): void {
    const W = f.war, white = 1 - Math.exp(-f.white);
    this.flash.style.display = white > 0.004 ? '' : 'none';
    this.flash.style.opacity = white.toFixed(3);
    for (const e of f.events) {
      if (e.type === 'defused') {
        const o = f.owner(e.bomb.by, e.bomb.mine);
        f.say(o.friend ? 'Our nuclear bomb was shot down' : 'Nuclear bomb shot down', o.friend ? 'warn' : 'ok');
      }
    }
    const b = W.bomb, q = W.blasts.at(-1);
    const d = b ? Math.hypot(b.at.x - f.x, b.at.z - f.z) : q ? Math.hypot(q.x - f.x, q.z - f.z) : 0;
    // After the burst, until the shock has gone by (or died away short of this far out).
    const coming = !b && !!q && !q.old && q.shock < Math.min(d, NUKE.reach) && f.alive;
    if (!b && !coming) return this.stow();
    const o = b ? f.owner(b.by, b.mine) : f.owner(q!.by, q!.mine);
    this.root.style.display = '';
    this.root.classList.toggle('friend', o.friend);
    this.root.classList.toggle('burst', !b);
    const spared = f.spared(b ?? q!), inside = d < NUKE.kill && !spared, left = b ? b.left : Math.max(0, shockTime(d) - q!.t);
    this.root.classList.toggle('deadly', inside);
    this.who.textContent = b ? `${NUKE.name} · ${NUKE.yieldMt} Mt · ${o.name}` : 'Burst · shock wave coming';
    const secs = String(Math.max(0, Math.ceil(left)));
    if (secs !== this.lastCount) this.count.textContent = this.lastCount = secs;
    this.unit.textContent = b ? 's to burst' : 's to shock';
    this.you.style.left = at(d);
    this.front.style.width = b ? '0%' : at(q!.shock);
    this.far.textContent = `You ${km(d)}`;

    const gap = km(NUKE.kill - d);
    let order: string;
    if (spared) order = 'Co-op: it cannot hurt you, but everything round you goes';
    else if (!b) order = inside ? `Keep going: ${gap} to safety` : d < NUKE.reach ? 'Hold on: it will throw you about' : 'Far enough out';
    else if (!inside) order = o.friend ? 'Clear of the blast' : 'Clear of the blast. Shoot it down to save your side';
    else if (o.friend) order = `Get ${gap} further out`;
    else order = `Shoot it down, or get ${gap} further out`;
    if (order !== this.lastOrder) this.order.textContent = this.lastOrder = order;

    this.place(this.marks[0], b ? f.project(b.fall.x, b.fall.y, b.fall.z) : null, b ? `${secs} s` : '', !!b && !o.friend);
    this.place(this.marks[1], b ? f.project(b.at.x, b.at.y, b.at.z) : null, 'Ground zero', false);
  }

  private place(m: { root: HTMLElement; label: HTMLElement }, p: { x: number; y: number; front: boolean } | null, text: string, hot: boolean): void {
    if (!p || !p.front || p.x < -60 || p.y < -60 || p.x > window.innerWidth + 60 || p.y > window.innerHeight + 60) {
      m.root.style.display = 'none';
      return;
    }
    m.root.style.display = '';
    m.root.style.transform = `translate(${p.x}px, ${p.y}px)`;
    m.root.classList.toggle('hot', hot);
    if (m.label.textContent !== text) m.label.textContent = text;
  }
}
