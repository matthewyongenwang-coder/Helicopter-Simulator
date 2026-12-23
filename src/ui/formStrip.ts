import { FORM_NAMES, OSPREY_FORMS, type OspreyForm } from '../data/osprey';
import { el } from './menu';

/** The Osprey from above in each shape, nose up, 34 × 30. */
const HULL = '<path class="solid" d="M17 2.5c1.7 1.6 2.3 3.6 2.3 6V22l-1 5.5h-2.6l-1-5.5V8.5c0-2.4.6-4.4 2.3-6z"/>';
const SHAPES: Record<OspreyForm, string> = {
  heli: `${HULL}<path d="M7 13h20M12.5 27h9"/><circle cx="7" cy="12.5" r="5.6"/><circle cx="27" cy="12.5" r="5.6"/>`,
  jet: `${HULL}<path d="M15 11 5 18.5v3M19 11l10 7.5v3M15.5 24l-5 4M18.5 24l5 4"/><path d="M5 15.5v6M29 15.5v6" stroke-width="2.6"/>`,
  ground: `${HULL}<path d="M14.5 10 12 24M19.5 10 22 24"/><path d="M9 5.5v5M9 13v5M9 20.5v5M25 5.5v5M25 13v5M25 20.5v5" stroke-width="3.2"/>`,
};
const KEYS: Record<OspreyForm, string> = { heli: 'formHeli', jet: 'formJet', ground: 'formGround' };

export interface FormState {
  /** The shape it is heading for, the one that flies or drives now, and how far the parts have got (0–1). */
  form: OspreyForm;
  body: OspreyForm;
  progress: number;
}

/** Which shape the Osprey is in: its three outlines with their keys. The one it is changing to fills as the parts arrive. */
export class FormStrip {
  readonly root = el('div', { class: 'hud-forms hud-panel', role: 'status' });
  private cells = new Map<OspreyForm, { node: HTMLElement; key: HTMLElement; fill: HTMLElement }>();
  private last = '';

  constructor() {
    for (const f of Object.keys(OSPREY_FORMS) as OspreyForm[]) {
      const art = el('span', { class: 'form-art', 'aria-hidden': 'true' });
      art.innerHTML = `<svg viewBox="0 0 34 30" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${SHAPES[f]}</svg>`;
      const key = el('kbd', {}), fill = el('i', {});
      const node = el('div', { class: 'form' }, art, el('span', { class: 'form-bar', 'aria-hidden': 'true' }, fill), el('span', { class: 'form-name' }, key, FORM_NAMES[f]));
      this.cells.set(f, { node, key, fill });
      this.root.append(node);
    }
    this.root.style.display = 'none';
  }

  update(s: FormState | null, keys: Record<string, string>): void {
    const say = s && (s.progress < 0.97 || s.form !== s.body ? `Changing to ${FORM_NAMES[s.form]}` : FORM_NAMES[s.form]);
    const now = `${say}|${s?.form}|${keys.formHeli}${keys.formJet}${keys.formGround}`;
    if (now !== this.last) {
      this.last = now;
      this.root.style.display = s ? '' : 'none';
      if (say) this.root.setAttribute('aria-label', say);
      for (const [f, c] of this.cells) {
        c.node.classList.toggle('on', f === s?.form);
        c.key.textContent = keys[KEYS[f]];
      }
    }
    for (const [f, c] of this.cells) c.fill.style.transform = `scaleX(${s && f === s.form ? s.progress.toFixed(3) : 0})`;
  }
}
