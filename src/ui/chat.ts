import { CHAT_MAX, cleanChat } from '../net/protocol';
import { el } from './menu';

type Point = { x: number; y: number; z: number };

/** Who is speaking, which sets the colour of the name: blue your side, red the other, gold you. */
export type ChatKind = 'me' | 'player' | 'friend' | 'enemy' | 'squad' | 'note';

export interface ChatLine {
  kind: ChatKind;
  name?: string;
  text: string;
  /** Where the speaker is, for the bubble over their head: null while they cannot be seen. Left out: no bubble. */
  at?: () => Point | null;
  /** One bubble at a time over each speaker. */
  who?: string;
}

/** Seconds a line stays once the chat is closed, and a bubble over a head. */
const LINGER = 10;
const BUBBLE = 6;
/** Lines kept to scroll back through, and bubbles at once. */
const KEEP = 80;
const BUBBLES = 6;

interface Bubble {
  root: HTMLElement;
  who: string;
  at: () => Point | null;
  left: number;
}

/**
 * The chat: lines at the left that fade by themselves, a box to type in under them, and a
 * bubble over whoever spoke. Soldiers use it too. Text from other players only ever goes in
 * as textContent, never as HTML.
 */
export class Chat {
  private readonly root: HTMLElement;
  private readonly log: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly bubbles: Bubble[] = [];
  /** A key still down from before the box opened must not type into it. */
  private fresh = false;
  isOpen = false;

  constructor(private ui: HTMLElement, private o: { send: (text: string) => void; onOpenChange: (open: boolean) => void }) {
    this.log = el('div', { class: 'chat-log', role: 'log', 'aria-label': 'Chat' });
    this.input = el('input', { class: 'chat-input', type: 'text', maxlength: CHAT_MAX, 'aria-label': 'Message to everyone', placeholder: 'Message everyone', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'send', tabindex: -1 }) as HTMLInputElement;
    this.root = el('div', { class: 'chat' }, this.log, el('div', { class: 'chat-entry' }, this.input, el('kbd', {}, 'Return')));
    ui.append(this.root);
    this.input.addEventListener('keydown', (e) => {
      if (e.repeat && !this.fresh) {
        e.preventDefault();
        return;
      }
      this.fresh = true;
      // Return while an input method is still composing picks a word; it does not send.
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        const text = cleanChat(this.input.value);
        this.input.value = '';
        this.close();
        if (text) this.o.send(text);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      } else if (e.key === 'Tab') e.preventDefault();
    });
    // Clicking away puts the box down; what was typed is still there next time.
    this.input.addEventListener('blur', () => this.close());
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.fresh = false;
    this.root.classList.add('on');
    this.log.scrollTop = this.log.scrollHeight;
    this.o.onOpenChange(true);
    this.input.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.classList.remove('on');
    this.log.scrollTop = this.log.scrollHeight;
    this.input.blur();
    this.o.onOpenChange(false);
  }

  add(l: ChatLine): void {
    const line = el('p', { class: `chat-line ${l.kind}` });
    if (l.name) line.append(el('b', {}, l.name), ' ');
    line.append(el('span', {}, l.text));
    // Someone reading back through old lines is not pulled down to the new one.
    const low = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 24;
    this.log.append(line);
    while (this.log.childElementCount > KEEP) this.log.firstElementChild!.remove();
    if (low || !this.isOpen) this.log.scrollTop = this.log.scrollHeight;
    setTimeout(() => line.classList.add('old'), LINGER * 1000);
    if (l.at) this.bubble(l.who ?? l.name ?? '', l);
  }

  private bubble(who: string, l: ChatLine): void {
    const old = this.bubbles.findIndex((b) => b.who === who);
    if (old >= 0) this.drop(old);
    if (this.bubbles.length >= BUBBLES) this.drop(0);
    // The log already says it to a screen reader.
    const root = el('div', { class: `chat-bubble ${l.kind}`, 'aria-hidden': 'true' }, el('span', {}, l.text));
    root.style.display = 'none';
    this.ui.append(root);
    this.bubbles.push({ root, who, at: l.at!, left: BUBBLE });
  }

  private drop(i: number): void {
    this.bubbles.splice(i, 1)[0].root.remove();
  }

  /** Keep the bubbles over their speakers. */
  update(dt: number, project: (x: number, y: number, z: number) => { x: number; y: number; front: boolean }): void {
    for (let i = this.bubbles.length - 1; i >= 0; i--) {
      const b = this.bubbles[i];
      if ((b.left -= dt) <= 0) {
        this.drop(i);
        continue;
      }
      const p = b.at(), s = p && project(p.x, p.y, p.z);
      const seen = !!s && s.front && s.x > 0 && s.y > 0 && s.x < window.innerWidth && s.y < window.innerHeight;
      b.root.style.display = seen ? '' : 'none';
      if (seen) b.root.style.transform = `translate(${s.x}px, ${s.y}px)`;
      b.root.classList.toggle('going', b.left < 0.3);
    }
  }
}
