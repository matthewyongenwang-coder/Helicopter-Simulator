import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Game } from '../../src/game/game';
import { FlagState, Match } from '../../src/game/match';
import { Multiplayer } from '../../src/game/multiplayer';
import { NetClient } from '../../src/net/netClient';
import { Arena } from '../../src/world/arena';

// Remote vehicles are drawn with three.js models; here only their bookkeeping matters.
vi.mock('../../src/render/remoteView', () => ({
  RemoteAircraft: class {
    visible = false;
    aircraftId: string;
    constructor(_engine: unknown, id: string) {
      this.aircraftId = id;
    }
    setAircraft(id: string): void {
      this.aircraftId = id;
    }
    update(): void {}
    dispose(): void {}
  },
}));

const arena = new Arena(0x1234567);

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 1;
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send(): void {}
  close(): void {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a host returning from a long hidden spell, through Multiplayer.update', () => {
  it('takes up the stand-in’s match after a 450-event backlog: flag still carried, scores kept, carrier where they are now', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    let now = 100000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const match = new Match('ctf', arena);
    const game = {
      combat: { recordShots: false, pilots: [] as unknown[], firedRounds: [], extraIncoming: 0, dropRemote() {}, applyRemotePart() {}, applyRemoteCompound() {}, takeEvents: () => [] },
      weather: { revision: 0, skip() {} },
      team: 0,
      mode: 'menu',
      ready: true,
      match,
      injected: [] as unknown[],
      collapsedHere: [] as string[],
      renderPos: { x: 0, y: 0, z: 0 },
      engine: { timeUniform: { value: 0 } },
      effects: { blowUp() {}, trail() {} },
      sky: { daylight: 1 },
      sim: { body: { pos: { x: 0, y: 0, z: 0 }, tel: { radarAlt: 0 }, destroyed: false } },
      env: { ground: () => 0 },
    };
    const client = new NetClient('ws://test', 'CTF-AAAA-BBB', 'Host');
    const mp = new Multiplayer(game as unknown as Game, client);
    // What this test is not about: sending, the sky, collisions, own-aircraft warnings.
    for (const k of ['forwardLocalEvents', 'sendHits', 'sendShots', 'sendTracks', 'syncWeather', 'sendPose', 'collide', 'watchOwnAircraft']) {
      vi.spyOn(mp as unknown as Record<string, () => void>, k).mockImplementation(() => {});
    }
    const deliver = (m: object) => FakeSocket.last!.onmessage!({ data: JSON.stringify(m) });
    const pose = (from: number, x: number, z: number) => ({ t: 'p', from, a: 'mbt', s: [x, 30, z, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });

    // This host (id 1) and two others: 2, who will stand in, and 7, West, who will carry the flag.
    deliver({ t: 'welcome', id: 1, peers: [{ id: 2, name: 'Two' }, { id: 7, name: 'Seven' }], parts: [], cmps: [], ages: [] });
    deliver(pose(2, 500, 500));
    deliver(pose(7, 0, 0));
    now += 16;
    mp.update(1 / 60);

    // The tab goes hidden for 20 s. Meanwhile 2 runs the match: 7 takes the East flag, West
    // has a capture already. Its snapshots arrive, then a backlog of 450 events, then the
    // newest poses (with no room left in the inbox).
    const standIn = new Match('ctf', arena);
    const east = arena.bases[1].flag;
    standIn.state.scores = [1, 0];
    standIn.hostUpdate(0.1, [{ id: 7, team: 0, x: east.x, y: 30, z: east.z, agl: 2, alive: true }]);
    expect(standIn.state.flags[1].state).toBe(FlagState.Carried);
    for (let i = 0; i < 20; i++) {
      now += 500;
      deliver({ t: 'ev', from: 2, e: { k: 'match', m: standIn.pack() } });
    }
    for (let i = 0; i < 450; i++) {
      now += 20;
      deliver({ t: 'ev', from: 3, e: { k: 'unknown-kind' } });
    }
    deliver(pose(2, 500, 500));
    deliver(pose(7, 1200, -300));
    now += 100;
    const timeLeft = standIn.state.timeLeft;

    // Back.
    mp.update(1 / 60);
    const s = match.state;
    expect(s.scores).toEqual([1, 0]);
    expect(s.flags[1].state).toBe(FlagState.Carried);
    expect(s.flags[1].carrier).toBe(7);
    // The flag goes with the carrier where they are now, not where they took it.
    expect(s.flags[1].x).toBeCloseTo(1200, 0);
    expect(s.flags[1].z).toBeCloseTo(-300, 0);
    // Only the time since the stand-in's last snapshot is caught up.
    expect(s.timeLeft).toBeGreaterThan(timeLeft - 12);
    expect(s.timeLeft).toBeLessThanOrEqual(timeLeft);
  });
});
