import { describe, expect, it } from 'vitest';
import { DEFAULT_BINDINGS, type Action } from '../../src/data/controls';
import { GUIDE } from '../../src/data/guide';

const ACTIONS = Object.keys(DEFAULT_BINDINGS) as Action[];

describe('the controls guide', () => {
  it('explains every key, and lets it be changed', () => {
    const shown = new Set(GUIDE.flatMap((p) => p.groups.flatMap((g) => g.rows.filter((r) => !r.osprey).flatMap((r) => r.keys))));
    expect(ACTIONS.filter((a) => !shown.has(a))).toEqual([]);
  });

  it.each(GUIDE.map((p) => [p.tab, p] as const))('%s: names real keys, and the picture says what the list says', (_, p) => {
    const listed = new Set(p.groups.flatMap((g) => g.rows.flatMap((r) => r.keys)));
    for (const s of p.steps) for (const [, a] of s.matchAll(/\{(\w+)\}/g)) if (a !== 'click' && a !== 'right') expect(ACTIONS).toContain(a);
    for (const [a, label] of Object.entries(p.keys)) {
      expect(listed, `${p.tab} draws ${a}`).toContain(a);
      expect(label.length, label).toBeLessThanOrEqual(10);
    }
    if (p.pad) for (const r of p.groups.flatMap((g) => g.rows)) if (!r.osprey) for (const a of r.keys) expect(Object.keys(p.keys), `${p.tab} leaves out ${a}`).toContain(a);
  });

  it('says how to get out wherever you can be inside something', () => {
    for (const p of GUIDE) expect(p.groups.some((g) => g.rows.some((r) => r.keys.includes('getInOut'))), p.tab).toBe(true);
  });
});
