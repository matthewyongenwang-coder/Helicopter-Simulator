import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isAdminPassword } from '../../src/data/admin';
import { OSPREY_ID } from '../../src/data/osprey';
import { loadSettings, saveSettings } from '../../src/game/settings';

const box = new Map<string, string>();
beforeEach(() => {
  box.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v) });
});

describe('admin password', () => {
  it('takes the right one only, capitals and all', () => {
    expect(isAdminPassword('Claudeontop')).toBe(true);
    expect(isAdminPassword(' Claudeontop ')).toBe(true);
    for (const p of ['', 'claudeontop', 'CLAUDEONTOP', 'Claudeonto', 'admin']) expect(isAdminPassword(p)).toBe(false);
  });

  it('is asked for on every load: neither the unlock nor the Osprey is brought back', () => {
    const s = loadSettings();
    expect(s.admin).toBe(false);
    Object.assign(s, { admin: true, aircraft: OSPREY_ID, volume: 0.3 });
    saveSettings(s);
    expect(s.admin).toBe(true);
    expect([...box.values()].join()).not.toContain('admin');
    expect(loadSettings()).toMatchObject({ admin: false, aircraft: 'medium', volume: 0.3 });
  });

  it('ignores an unlock saved by an older version', () => {
    saveSettings(loadSettings());
    const [key] = box.keys();
    box.set(key, JSON.stringify({ admin: true, aircraft: OSPREY_ID }));
    expect(loadSettings()).toMatchObject({ admin: false, aircraft: 'medium' });
  });
});
