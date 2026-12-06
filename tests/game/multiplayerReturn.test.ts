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

/** Multiplayer on a stand-in game (this player is id 1), with the outgoing paths stubbed. */
function harness(mode: 'ctf' | 'koth' = 'ctf') {
  vi.stubGlobal('WebSocket', FakeSocket);
  const clock = { now: 100000 };
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
  const match = new Match(mode, arena);
  const game = {
    combat: { recordShots: false, pilots: [] as unknown[], firedRounds: [], extraIncoming: 0, dropRemote() {}, applyRemotePart() {}, applyRemoteCompound() {}, takeEvents: () => [] },
    weather: { revision: 0, skip() {} },
    team: 0 as 0 | 1,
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
  for (const k of ['forwardLocalEvents', 'sendHits', 'sendShots', 'sendTracks', 'syncWeather', 'sendPose', 'collide', 'watchOwnAircraft']) {
    vi.spyOn(mp as unknown as Record<string, () => void>, k).mockImplementation(() => {});
  }
  const deliver = (m: object) => FakeSocket.last!.onmessage!({ data: JSON.stringify(m) });
  const pose = (from: number, x: number, z: number) => ({ t: 'p', from, a: 'mbt', s: [x, 30, z, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });
  return { clock, match, game, client, mp, deliver, pose };
}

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

describe('more returns', () => {
  it('takes up a stand-in that went quiet before this host came back', () => {
    const { clock, match, mp, deliver, pose } = harness();
    deliver({ t: 'welcome', id: 1, peers: [{ id: 2, name: 'Two' }, { id: 7, name: 'Seven' }], parts: [], cmps: [], ages: [] });
    deliver(pose(2, 500, 500));
    deliver(pose(7, 0, 0));
    clock.now += 16;
    mp.update(1 / 60);
    // Hidden 30 s. Two stands in and sends a snapshot, then itself goes quiet for 10 s.
    const standIn = new Match('ctf', arena);
    standIn.state.scores = [2, 1];
    clock.now += 15000;
    deliver(pose(2, 500, 500));
    deliver({ t: 'ev', from: 2, e: { k: 'match', m: standIn.pack() } });
    clock.now += 10000;
    for (let i = 0; i < 20; i++) {
      clock.now += 250;
      deliver(pose(7, 0, 0));
    }
    mp.update(1 / 60);
    expect(match.state.scores).toEqual([2, 1]);
  });

  it('a round that ran out while hidden takes no points this frame', () => {
    const { clock, match, game, mp, deliver, pose } = harness('koth');
    deliver({ t: 'welcome', id: 1, peers: [{ id: 2, name: 'Two' }], parts: [], cmps: [], ages: [] });
    deliver(pose(2, 5000, 5000));
    clock.now += 16;
    mp.update(1 / 60);
    // Tied, one second left; this host sits on the hill.
    match.state.scores = [10, 10];
    match.state.timeLeft = 1;
    const hill = match.zoneList()[0];
    game.mode = 'fly';
    game.sim.body.pos = { x: hill.x, y: 0, z: hill.z };
    // Five seconds without frames, Two still running.
    for (let i = 0; i < 20; i++) {
      clock.now += 250;
      deliver(pose(2, 5000, 5000));
    }
    mp.update(1 / 60);
    expect(match.state.ended).toBe(true);
    expect(match.state.scores).toEqual([10, 10]);
    expect(match.state.winner).toBe(-1);
  });

  it('a pose kept aside does not outlive its connection', () => {
    const { client, deliver, pose } = harness();
    deliver({ t: 'welcome', id: 1, peers: [{ id: 7, name: 'Seven' }], parts: [], cmps: [], ages: [] });
    for (let i = 0; i < 450; i++) deliver({ t: 'ev', from: 3, e: { k: 'unknown-kind' } });
    deliver(pose(7, 1, 1));
    // The link drops and comes back; the new room has nobody else in it.
    FakeSocket.last!.onclose!();
    const inbox = client.take();
    expect(inbox.some((m) => m.msg.t === 'p')).toBe(false);
  });
});
