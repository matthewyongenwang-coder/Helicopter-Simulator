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

  it('is asked for once, and a saved choice of the Osprey counts only after it', () => {
    const s = loadSettings();
    expect(s.admin).toBe(false);
    s.aircraft = OSPREY_ID;
    saveSettings(s);
    expect(loadSettings().aircraft).not.toBe(OSPREY_ID);
    s.admin = true;
    saveSettings(s);
    expect(loadSettings()).toMatchObject({ admin: true, aircraft: OSPREY_ID });
  });
});
