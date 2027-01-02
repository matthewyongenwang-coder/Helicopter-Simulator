import { ACTION_LABELS, DEFAULT_BINDINGS, type Action } from '../data/controls';
import { GUIDE, MARKS, MODES, type GuideId, type GuidePage, type GuideRow } from '../data/guide';
import { TOUCH_GUIDE } from '../data/touch';
import { TOUCH } from '../game/device';
import { keyLabel } from '../game/settings';
import { soldier } from './combatHud';
import { el } from './menu';

/** The picture of the keyboard: rows of KeyboardEvent.code and width, 15 widths to a row. */
const BOARD: [string, number][][] = [
  [['Escape', 1], ...'1234567890'.split('').map((d): [string, number] => [`Digit${d}`, 1]), ['Minus', 1], ['Equal', 1], ['Backspace', 2]],
  [['Tab', 1.5], ...letters('QWERTYUIOP'), ['BracketLeft', 1], ['BracketRight', 1], ['Backslash', 1.5]],
  [['CapsLock', 1.8], ...letters('ASDFGHJKL'), ['Semicolon', 1], ['Quote', 1], ['Enter', 2.2]],
  [['ShiftLeft', 2.4], ...letters('ZXCVBNM'), ['Comma', 1], ['Period', 1], ['Slash', 1], ['ShiftRight', 2.6]],
  [['ControlLeft', 1.4], ['AltLeft', 1.4], ['', 1.4], ['Space', 6.6], ['', 1.4], ['AltRight', 1.4], ['ControlRight', 1.4]],
];

function letters(row: string): [string, number][] {
  return row.split('').map((c) => [`Key${c}`, 1]);
}

export interface ControlsHost {
  bindings(): Record<Action, string[]>;
  setBindings(b: Record<Action, string[]>): void;
  /** Route the next key press to a callback instead of the game; null to stop. */
  capture(fn: ((code: string) => void) | null): void;
  onOpenChange(open: boolean): void;
  /** What the player is right now, to open the page about it; null before they have started. */
  playing(): GuideId | null;
  /** The Osprey has been unlocked: show its keys too. */
  osprey(): boolean;
}

export interface SettingsSheetHost {
  /** A fresh settings panel (world, picture and sound, keys). */
  build(): HTMLElement;
  onOpenChange(open: boolean): void;
}

/**
 * Settings opened from the title screen: a sheet of its own over the title, like
 * Controls, instead of jumping into the singleplayer deploy menu.
 */
export class SettingsOverlay {
  isOpen = false;
  private scrim: HTMLElement;
  private body = el('div', { class: 'scroll settings-sheet' });

  constructor(root: HTMLElement, private host: SettingsSheetHost) {
    const sheet = el('div', { class: 'sheet glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' },
      el('h2', {}, 'Settings'),
      el('p', { class: 'lede' }, 'World, picture and sound. Changes are saved as you make them.'),
      this.body,
      el('div', { class: 'foot' },
        el('span', { class: 'tip' }, 'Graphics and seed changes reload the world.'),
        el('button', { class: 'btn primary', onclick: () => this.close() }, 'Done'),
      ),
    );
    this.scrim = el('div', { class: 'scrim' }, sheet);
    this.scrim.addEventListener('pointerdown', (e) => {
      if (e.target === this.scrim) this.close();
    });
    // Below any Controls sheet opened from it ("Edit keys").
    root.prepend(this.scrim);
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.body.replaceChildren(this.host.build());
    this.scrim.classList.add('open');
    this.host.onOpenChange(true);
    (this.scrim.querySelector('.btn.primary') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.scrim.classList.remove('open');
    this.host.onOpenChange(false);
  }
}

/**
 * The controls sheet: a page for each thing a player can be. Each opens with what to do first,
 * then the keyboard with the keys that matter lit and named, then every key in plain words.
 * Click a key to change it; it is taken away from any other action that used it.
 */
export class ControlsOverlay {
  isOpen = false;
  private scrim: HTMLElement;
  private tabs = el('div', { class: 'guide-tabs', role: 'tablist', 'aria-label': 'What you are playing' });
  private body = el('div', { class: 'scroll guide', role: 'tabpanel' });
  private listening: Action | null = null;
  private page: GuidePage = GUIDE[0];

  constructor(root: HTMLElement, private host: ControlsHost) {
    const sheet = el('div', { class: 'sheet glass guide-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Controls' },
      el('div', { class: 'guide-head' }, el('h2', {}, 'Controls'), this.tabs),
      this.body,
      el('div', { class: 'foot' },
        ...(TOUCH ? [] : [
          el('span', { class: 'tip' }, 'Click any key button to change it.'),
          el('button', { class: 'btn', onclick: () => this.reset() }, 'Reset to defaults'),
        ]),
        el('button', { class: 'btn primary', onclick: () => this.close() }, 'Done'),
      ),
    );
    this.tabs.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      this.show(GUIDE[(GUIDE.indexOf(this.page) + step + GUIDE.length) % GUIDE.length].id);
      (this.tabs.querySelector('[aria-selected="true"]') as HTMLElement).focus();
    });
    // Point at a key or at its line, and both light up.
    this.body.addEventListener('pointerover', (e) => {
      const of = (e.target as HTMLElement).closest<HTMLElement>('[data-a]')?.dataset.a?.split(' ') ?? [];
      for (const n of this.body.querySelectorAll<HTMLElement>('.key[data-a], .bind[data-a]')) n.classList.toggle('lit', n.dataset.a!.split(' ').some((a) => of.includes(a)));
    });
    this.scrim = el('div', { class: 'scrim' }, sheet);
    this.scrim.addEventListener('pointerdown', (e) => {
      if (e.target === this.scrim) this.close();
    });
    root.append(this.scrim);
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.show(this.host.playing() ?? 'start');
    this.scrim.classList.add('open');
    this.host.onOpenChange(true);
  }

  close(): void {
    if (!this.isOpen) return;
    this.stopListening();
    this.isOpen = false;
    this.scrim.classList.remove('open');
    // Its marks look like the ones on the screen: none are left lying about once it is closed.
    this.body.replaceChildren();
    this.host.onOpenChange(false);
  }

  show(id: GuideId): void {
    this.stopListening();
    this.page = GUIDE.find((p) => p.id === id)!;
    this.render();
    this.body.scrollTop = 0;
  }

  private reset(): void {
    this.stopListening();
    this.host.setBindings(structuredClone(DEFAULT_BINDINGS));
    this.render();
  }

  private stopListening(): void {
    this.listening = null;
    this.host.capture(null);
  }

  private listen(action: Action): void {
    this.listening = action;
    this.render();
    this.host.capture((code) => {
      this.host.capture(null);
      this.listening = null;
      if (code !== 'Escape') {
        const b = structuredClone(this.host.bindings());
        for (const a of Object.keys(b) as Action[]) b[a] = b[a].filter((c) => c !== code);
        b[action] = [code];
        this.host.setBindings(b);
      }
      this.render();
    });
  }

  /** A sentence with its keys drawn in: `{action}`, `{click}`, `{right}`, and `**what matters**`. */
  private words(text: string): (Node | string)[] {
    const b = this.host.bindings();
    return text.split(/(\{\w+\}|\*\*[^*]+\*\*)/).filter(Boolean).map((t) => {
      if (t.startsWith('**')) return el('b', {}, t.slice(2, -2));
      if (!t.startsWith('{')) return t;
      const a = t.slice(1, -1);
      return el('kbd', {}, a === 'click' ? 'Click' : a === 'right' ? 'Right click' : b[a as Action][0] ? keyLabel(b[a as Action][0]) : 'no key');
    });
  }

  private keyButton(a: Action, row: GuideRow): HTMLElement {
    const listening = this.listening === a, codes = this.host.bindings()[a];
    // Both Shift keys are one to a reader.
    const keys = codes.length ? [...new Set(codes.map((c) => keyLabel(c).replace(/^R (?=Shift|Ctrl|Alt)/, '')))].join(' / ') : 'None';
    return el('button', {
      class: listening ? 'listening' : '',
      'aria-label': `${row.name}, ${ACTION_LABELS[a]}: ${keys}. Click to change.`,
      onclick: () => {
        if (listening) {
          this.stopListening();
          this.render();
        } else this.listen(a);
      },
    }, listening ? 'Press a key' : keys);
  }

  private rows(): HTMLElement[] {
    const osprey = this.host.osprey();
    return this.page.groups.map((g) => el('section', {},
      el('h3', { class: 'label' }, g.title),
      ...g.rows.filter((r) => osprey || !r.osprey).map((r) => el('div', { class: 'bind', 'data-a': r.keys.join(' ') },
        el('div', { class: 'what' }, el('span', { class: 'name' }, r.name), r.text ? el('span', { class: 'why' }, r.text) : null),
        el('div', { class: 'keys' },
          r.mouse ? el('span', { class: 'mouse' }, r.mouse === 'click' ? 'Click or' : 'Right click or') : null,
          ...r.keys.map((a) => this.keyButton(a, r))),
      )),
    ));
  }

  /** The keyboard, with this page's keys lit and named, and what the trackpad does beside it. */
  private board(pad: [string, string, string]): HTMLElement {
    const b = this.host.bindings(), named = this.page.keys, on = new Map<string, Action[]>();
    for (const a of Object.keys(named) as Action[]) for (const c of b[a]) on.set(c, [...(on.get(c) ?? []), a]);
    return el('div', { class: 'board', 'aria-hidden': 'true' },
      el('div', { class: 'keyboard' }, ...BOARD.map((row) => el('div', { class: 'krow' }, ...row.map(([code, w]) => {
        const as = on.get(code);
        const k = as
          ? el('span', { class: 'key on', 'data-a': as.join(' ') }, el('b', {}, keyLabel(code).replace(/^R (?=Shift)/, '')), el('i', {}, named[as[0]]!))
          : el('span', { class: 'key' }, el('b', {}, code ? keyLabel(code).replace(/^R (?=Shift|Alt|Ctrl)/, '').replace('CapsLock', 'Caps') : ''));
        k.style.flexGrow = String(w);
        return k;
      })))),
      el('div', { class: 'pad' },
        el('div', { class: 'surface' }, el('b', {}, 'Move'), el('i', {}, pad[0])),
        el('div', { class: 'buttons' }, el('span', {}, el('b', {}, 'Click'), el('i', {}, pad[1])), el('span', {}, el('b', {}, 'Right click'), el('i', {}, pad[2]))),
        el('p', {}, 'On a trackpad, right click is a click with two fingers.'),
      ),
    );
  }

  /** The marks on the screen, and how matches are won. */
  private goals(): HTMLElement[] {
    return [
      el('section', {}, el('h3', { class: 'label' }, 'What the marks mean'), ...MARKS.map((m) => el('div', { class: 'legend' }, mark(m.icon), el('div', { class: 'what' }, el('span', { class: 'name' }, m.name), el('span', { class: 'why' }, m.text))))),
      el('section', {}, el('h3', { class: 'label' }, 'Multiplayer: how to win'), ...MODES.map(([name, text]) => el('div', { class: 'legend plain' }, el('div', { class: 'what' }, el('span', { class: 'name' }, name), el('span', { class: 'why' }, text))))),
    ];
  }

  private render(): void {
    const p = this.page;
    this.tabs.replaceChildren(...GUIDE.map((g) => el('button', { role: 'tab', 'aria-selected': String(g === p), tabindex: g === p ? 0 : -1, onclick: () => this.show(g.id) }, g.tab)));
    this.body.setAttribute('aria-label', p.tab);
    if (TOUCH) {
      // No keys to show or change: what each thumb does, and the marks on the screen.
      this.body.replaceChildren(el('div', { class: 'binds' },
        el('section', {}, ...TOUCH_GUIDE[p.id].map(([name, text]) => el('div', { class: 'legend plain' }, el('div', { class: 'what' }, el('span', { class: 'name' }, name), el('span', { class: 'why' }, text))))),
        ...(p.pad ? [] : this.goals())));
      return;
    }
    this.body.replaceChildren(
      el('ol', { class: 'first' }, ...p.steps.map((s) => el('li', {}, el('p', {}, ...this.words(s))))),
      ...(p.pad ? [this.board(p.pad)] : []),
      el('div', { class: 'binds' }, ...(p.pad ? [] : this.goals()), ...this.rows()),
    );
  }
}

/** A mark as it looks in the game. */
function mark(icon: (typeof MARKS)[number]['icon']): HTMLElement {
  if (icon === 'base') return el('span', { class: 'marker' }, el('b', {}));
  if (icon === 'supply') return el('span', { class: 'marker supply' }, el('b', {}));
  if (icon === 'rescue') return el('span', { class: 'marker rescue' }, el('b', {}, soldier()));
  return el('span', { class: `marker squad${icon === 'foe' ? ' foe' : ''}` }, soldier());
}
