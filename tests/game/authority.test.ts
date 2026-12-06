import { describe, expect, it } from 'vitest';
import { Match, type MatchPlayer } from '../../src/game/match';
import { running } from '../../src/game/multiplayer';
import { Arena } from '../../src/world/arena';

const arena = new Arena(0x1234567);

describe('match authority while a tab is hidden', () => {
  it('a player not heard from for three seconds no longer counts as running', () => {
    expect(running(100, 101)).toBe(true);
    expect(running(100, 102.9)).toBe(true);
    expect(running(100, 103.1)).toBe(false);
    expect(running(-Infinity, 0)).toBe(false);
  });

  it("the stand-in leaves a hidden player's last position out, so it holds no hill", () => {
    const m = new Match('koth', arena);
    const hill = m.zoneList()[0];
    const now = 50;
    // The old host (West) went hidden on the hill 10 s ago; an East player is running elsewhere.
    const seen = new Map([[1, 40], [2, 49.9]]);
    const all: MatchPlayer[] = [
      { id: 1, team: 0, x: hill.x, y: 30, z: hill.z, agl: 2, alive: true },
      { id: 2, team: 1, x: hill.x + 2000, y: 30, z: hill.z, agl: 2, alive: true },
    ];
    m.hostUpdate(20, all.filter((p) => running(seen.get(p.id)!, now)));
    expect(m.state.scores).toEqual([0, 0]);
  });
});
