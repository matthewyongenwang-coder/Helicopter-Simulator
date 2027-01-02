import type { Action } from '../data/controls';
import { flies, touchButtons, touchLayout, type Rect, type TouchButton, type TouchLayout, type TouchScene } from '../data/touch';
import { noTouch } from '../sim/touchInput';
import { Fingers, STICK, type Part } from './fingers';
import { el } from './menu';

/** What the touch controls show, each frame. */
export interface TouchFrame {
  /** In play with nothing open over it. Otherwise they go, and every finger lets go. */
  on: boolean;
  scene: TouchScene;
  /** Tilt steers now: the joystick makes way for a button that says "this is level". */
  tilt: { roll: number; pitch: number } | null;
  /** Numbers on the buttons, and buttons that are lit. */
  notes: Partial<Record<Action, string>>;
  lit: ReadonlySet<Action>;
  /** What can be done right now, over the read-out. */
  prompts: TouchButton[];
  readout: [label: string, value: string, warn?: boolean][];
  /** Under the right stick. */
  leverText: string;
}

export interface TouchHost {
  press(a: Action): void;
  look(dx: number, dy: number): void;
  /** Straight from the tap, so that the keyboard may come up. */
  chat(): void;
  level(): void;
  onLayout(l: TouchLayout): void;
}

/** Dragging the view: a finger has less room than a mouse. */
const LOOK = 1.5;
/** Seconds the view stays where it was dragged once the finger has gone, in an aircraft. */
const LINGER = 1.5;
/** Buttons a finger can go on aiming from. */
const AIMS: ReadonlySet<Action> = new Set<Action>(['fireGun', 'fireMissile', 'yawLeft']);

const place = (n: HTMLElement, r: Rect): void => {
  n.style.transform = `translate(${r.x}px, ${r.y}px)`;
  n.style.width = `${r.w}px`;
  n.style.height = `${r.h}px`;
};

/** The controls on the screen of a phone or tablet: a joystick for each thumb, a few big buttons, and the rest behind one more. */
export class TouchControls {
  private readonly fingers = new Fingers();
  readonly input = { ...noTouch(), held: this.fingers.held };
  private readonly pad = el('div', { id: 'touch', 'aria-label': 'Touch controls' });
  private readonly zone = el('div', { class: 't-zone' });
  private readonly stick = el('div', { class: 't-stick' }, el('i', {}));
  private readonly lever = el('div', { class: 't-stick t-lever' }, el('b', { class: 'n' }), el('b', { class: 's' }), el('b', { class: 'w' }), el('b', { class: 'e' }), el('i', {}), el('span', {}));
  private readonly levelBtn = el('div', { class: 't-btn t-level' }, el('span', {}, 'Level'));
  private readonly map = el('div', { class: 't-map', 'aria-label': 'Zoom the map' });
  private readonly pause = el('div', { class: 't-btn t-corner', role: 'button', 'aria-label': 'Pause' }, el('span', { class: 't-bars' }));
  private readonly moreBtn = el('div', { class: 't-btn t-corner', role: 'button', 'aria-label': 'More controls' }, el('span', { class: 't-dots' }));
  private readonly tray = el('div', { class: 't-tray glass', hidden: true });
  private readonly main = el('div', { class: 't-main' });
  private readonly prompt = el('div', { class: 't-prompt' });
  private readonly read = el('div', { class: 't-read' });
  private buttons: { action: Action; root: HTMLElement; note: HTMLElement }[] = [];
  private layout: TouchLayout | null = null;
  private key = '';
  private lastPrompts = '';
  private lastRead = '';
  private size = '';
  private shown = false;
  private linger = 0;

  constructor(before: HTMLElement, private host: TouchHost) {
    this.pad.append(this.zone, this.map, this.stick, this.lever, this.levelBtn, this.main, this.read, this.prompt, this.pause, this.moreBtn, this.tray);
    before.before(this.pad);
    this.pad.style.display = 'none';
    this.take(this.pad, () => 'look');
    this.take(this.zone, () => 'stick');
    this.take(this.lever, () => 'lever');
    this.tap(this.map, 'toggleMap');
    this.tap(this.pause, 'pause');
    this.levelBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      host.level();
    });
    this.moreBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.tray.hidden = !this.tray.hidden;
    });
    // The system takes fingers away without a word when the app goes to the back or the screen turns.
    for (const t of ['blur', 'pagehide', 'orientationchange']) window.addEventListener(t, () => this.release());
    document.addEventListener('visibilitychange', () => this.release());
  }

  /** Every control let go. */
  release(): void {
    this.fingers.clear();
    this.linger = 0;
    for (const n of this.pad.querySelectorAll('.down')) n.classList.remove('down');
    this.input.pitch = this.input.roll = this.input.yaw = this.input.collective = 0;
  }

  /** The view is being dragged, or was a moment ago. */
  get looking(): boolean {
    return this.linger > 0;
  }

  /** Fingers that come down on `n` work `part` until they lift, wherever they go. */
  private take(n: HTMLElement, part: () => Part): void {
    n.addEventListener('pointerdown', (e) => {
      if (e.target !== n && n === this.pad) return;
      e.stopPropagation();
      e.preventDefault();
      if (!this.tray.hidden && !this.tray.contains(n)) {
        this.tray.hidden = true;
        if (n === this.pad) return;
      }
      const p = part(), r = this.layout?.lever;
      const centre = p === 'lever' && r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : undefined;
      if (!this.fingers.down(e.pointerId, p, e.clientX, e.clientY, centre)) return;
      n.classList.add('down');
      if (typeof p === 'object') this.host.press(p.press);
      try {
        n.setPointerCapture(e.pointerId);
      } catch {
        // Already gone: the lift arrives all the same.
      }
    });
    n.addEventListener('pointermove', (e) => {
      const d = this.fingers.move(e.pointerId, e.clientX, e.clientY);
      if (d) this.host.look(d.dx * LOOK, d.dy * LOOK);
    });
    const off = (e: PointerEvent) => {
      this.fingers.up(e.pointerId);
      n.classList.remove('down');
    };
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) n.addEventListener(t, off);
  }

  /** A control that does one thing once. */
  private tap(n: HTMLElement, a: Action): void {
    n.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.host.press(a);
    });
  }

  private button(b: TouchButton, cls: string): { action: Action; root: HTMLElement; note: HTMLElement } {
    const note = el('small', { class: 'num' }), root = el('div', { class: `t-btn ${cls}`, role: 'button', 'aria-label': b.label }, el('span', {}, b.label), note);
    this.take(root, () => ({ press: b.action, aims: AIMS.has(b.action) }));
    return { action: b.action, root, note };
  }

  private build(s: TouchScene): void {
    const { main, more } = touchButtons(s);
    this.release();
    this.buttons = main.map((b, i) => this.button(b, i === 0 ? 'big' : ''));
    this.main.replaceChildren(...this.buttons.map((b) => b.root));
    const extra = more.map((b) => {
      if (b.action !== 'chat') return this.button(b, 't-item');
      const root = el('div', { class: 't-btn t-item', role: 'button' }, el('span', {}, b.label));
      // A tap ends as a click, and only from that will an iPhone bring its keyboard up.
      root.addEventListener('pointerdown', (e) => e.stopPropagation());
      root.addEventListener('click', () => {
        this.tray.hidden = true;
        this.host.chat();
      });
      return { action: b.action, root, note: el('small', {}) };
    });
    this.tray.replaceChildren(...extra.map((b) => b.root));
    this.tray.hidden = true;
    this.buttons.push(...extra);
  }

  private arrange(s: TouchScene): void {
    const c = getComputedStyle(this.pad), px = (v: string) => parseFloat(v) || 0;
    const l = (this.layout = touchLayout(window.innerWidth, window.innerHeight, { top: px(c.paddingTop), right: px(c.paddingRight), bottom: px(c.paddingBottom), left: px(c.paddingLeft) }, flies(s)));
    place(this.zone, l.stickZone);
    place(this.map, l.map);
    place(this.pause, l.pause);
    place(this.moreBtn, l.more);
    place(this.read, l.readout);
    place(this.prompt, l.prompt);
    place(this.levelBtn, { x: l.stick.x, y: l.stick.y + l.stick.h - 72, w: 72, h: 72 });
    this.lever.style.display = l.lever ? '' : 'none';
    if (l.lever) place(this.lever, l.lever);
    l.slots.forEach((r, i) => this.main.children[i] && place(this.main.children[i] as HTMLElement, r));
    this.tray.style.top = `${l.pause.y + l.pause.h + 8}px`;
    this.tray.style.right = `${window.innerWidth - l.pause.x - l.pause.w}px`;
    this.tray.style.maxHeight = `${window.innerHeight - l.pause.y - l.pause.h - 24}px`;
    this.host.onLayout(l);
  }

  update(f: TouchFrame, dt: number): void {
    if (f.on !== this.shown) {
      this.shown = f.on;
      this.pad.style.display = f.on ? '' : 'none';
      this.tray.hidden = true;
      this.release();
    }
    if (!f.on) return;
    const s = f.scene, air = flies(s);
    const { main, more } = touchButtons(s), key = [...main, { action: '|' }, ...more].map((b) => b.action).join() + s.kind + s.drone;
    const size = `${window.innerWidth}x${window.innerHeight}|${air}`;
    if (key !== this.key) this.build(s);
    if (key !== this.key || size !== this.size) {
      this.key = key;
      this.size = size;
      this.arrange(s);
    }

    // The sticks.
    const I = this.input, F = this.fingers;
    if (f.tilt && F.stick) F.up(F.stick.id);
    const a = f.tilt ? { x: f.tilt.roll, y: f.tilt.pitch } : F.axes(), v = F.leverAxes();
    I.pitch = a.y;
    I.roll = a.x;
    I.yaw = air ? v.x : 0;
    // On foot the joystick pushed right up runs, as the key held does.
    I.collective = air ? v.y : s.kind === 'foot' && a.y > 0.9 ? -1 : 0;
    this.linger = F.looking ? LINGER : this.linger - dt;
    this.drawStick(this.stick, F.stick, this.layout!.stick);
    if (this.layout!.lever) this.drawStick(this.lever, F.lever, this.layout!.lever);
    this.stick.style.display = f.tilt ? 'none' : '';
    this.zone.style.display = f.tilt ? 'none' : '';
    this.levelBtn.style.display = f.tilt ? '' : 'none';
    const words = this.lever.lastElementChild!;
    if (words.textContent !== f.leverText) words.textContent = f.leverText;

    for (const b of this.buttons) {
      const n = f.notes[b.action] ?? '';
      if (b.note.textContent !== n) b.note.textContent = n;
      b.root.classList.toggle('lit', f.lit.has(b.action));
      b.root.classList.toggle('none', n === '0');
    }
    const prompts = f.prompts.map((p) => `${p.action}:${p.label}`).join('|');
    if (prompts !== this.lastPrompts) {
      this.lastPrompts = prompts;
      for (const p of this.prompt.children) if (p.classList.contains('down')) this.release();
      this.prompt.replaceChildren(...f.prompts.map((p) => this.button(p, 't-wide').root));
    }
    const read = JSON.stringify(f.readout);
    if (read !== this.lastRead) {
      this.lastRead = read;
      this.read.replaceChildren(...f.readout.map(([label, value, warn]) => el('div', { class: warn ? 'warn' : '' }, el('b', { class: 'num' }, value), el('span', {}, label))));
    }
  }

  /** A ring rests in its corner and comes to the thumb; its knob follows the thumb to the rim. */
  private drawStick(n: HTMLElement, g: { cx: number; cy: number; x: number; y: number } | null, rest: Rect): void {
    const cx = g?.cx ?? rest.x + rest.w / 2, cy = g?.cy ?? rest.y + rest.h / 2;
    place(n, { x: cx - rest.w / 2, y: cy - rest.h / 2, w: rest.w, h: rest.h });
    let dx = g ? g.x - g.cx : 0, dy = g ? g.y - g.cy : 0;
    const far = Math.hypot(dx, dy);
    if (far > STICK.reach) {
      dx *= STICK.reach / far;
      dy *= STICK.reach / far;
    }
    (n.querySelector('i') as HTMLElement).style.transform = `translate(${dx}px, ${dy}px)`;
    n.classList.toggle('held', !!g);
  }
}
