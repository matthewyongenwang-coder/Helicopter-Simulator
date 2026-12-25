import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuildingDamage } from '../../src/game/buildings';
import { ColliderSet } from '../../src/game/colliders';
import type { Game } from '../../src/game/game';
import { FlagState, Match } from '../../src/game/match';
import { Multiplayer } from '../../src/game/multiplayer';
import { NetClient, type Incoming } from '../../src/net/netClient';
import { Arena } from '../../src/world/arena';
import { flatNukes } from './nukeStub';

const arena = new Arena(0x1234567);

/** A socket that is always open; the test hands it messages. */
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

/** Just enough of a game for Multiplayer to run a CTF match: this player (id 1) is in the hangar. */
function fakeGame() {
  const match = new Match('ctf', arena);
  return {
    foot: { riding: 0, body: null, stay() {} }, footfall: [], playerRopes: [], squadView: { people: [] },
    nukes: flatNukes().war, combat: { recordShots: false, pilots: [] as unknown[], firedRounds: [], dropRemote() {}, applyRemotePart() {}, applyRemoteCompound() {} },
    weather: { revision: 0 },
    team: 0,
    mode: 'menu',
    match,
    sim: { body: { pos: { x: 0, y: 0, z: 0 }, tel: { radarAlt: 0 }, destroyed: false } },
    env: { ground: () => 0 },
    buildings: new BuildingDamage(new ColliderSet()),
  };
}

type Internals = { receive(m: Incoming): void; runMatch(dt: number): void; peers: Map<number, { shown: boolean; destroyed: boolean; poseAt: number; x: number; z: number }> };

function setup() {
  vi.stubGlobal('WebSocket', FakeSocket);
  let now = 100000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const game = fakeGame();
  const client = new NetClient('ws://test', 'CTF-AAAA-BBB', 'Host');
  const mp = new Multiplayer(game as unknown as Game, client);
  const deliver = (m: object) => FakeSocket.last!.onmessage!({ data: JSON.stringify(m) });
  const pump = () => {
    for (const m of client.take()) (mp as unknown as Internals).receive(m);
  };
  return { game, client, mp, deliver, pump, internals: mp as unknown as Internals, advance: (ms: number) => (now += ms), now: () => now };
}

describe('multiplayer match authority', () => {
  it('a pose kept aside behind an event backlog does not bring back a player who then left', () => {
    const { deliver, pump, internals, advance } = setup();
    deliver({ t: 'welcome', id: 1, peers: [{ id: 7, name: 'Seven' }], parts: [], cmps: [], ages: [] });
    for (let i = 0; i < 450; i++) {
      advance(5);
      deliver({ t: 'ev', from: 3, e: { k: 'unknown-kind' } });
    }
    // Seven's last pose has no room and is kept aside; then Seven leaves.
    deliver({ t: 'p', from: 7, a: 'mbt', s: [10, 30, 10, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });
    deliver({ t: 'leave', id: 7 });
    pump();
    expect(internals.peers.has(7)).toBe(false);
  });

  it('a pose that trails its leave is ignored, but the id can join again', () => {
    const { deliver, pump, internals } = setup();
    deliver({ t: 'welcome', id: 1, peers: [{ id: 7, name: 'Seven' }], parts: [], cmps: [], ages: [] });
    deliver({ t: 'leave', id: 7 });
    deliver({ t: 'p', from: 7, a: 'mbt', s: [10, 30, 10, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });
    pump();
    expect(internals.peers.has(7)).toBe(false);
    deliver({ t: 'join', id: 7, name: 'New seven' });
    deliver({ t: 'p', from: 7, a: 'mbt', s: [10, 30, 10, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });
    pump();
    expect(internals.peers.has(7)).toBe(true);
  });

  it('a running carrier whose pose is stale keeps the flag, whether last seen in the hangar or wrecked', () => {
    for (const last of ['hangar', 'wrecked'] as const) {
      const { game, deliver, pump, internals, advance } = setup();
      deliver({ t: 'welcome', id: 1, peers: [{ id: 7, name: 'Seven' }], parts: [], cmps: [], ages: [] });
      // Seven (West) holds the East flag.
      const east = arena.bases[1].flag;
      game.match.hostUpdate(0.1, [{ id: 7, team: 0, x: east.x, y: 30, z: east.z, agl: 2, alive: true }]);
      expect(game.match.state.flags[1].state).toBe(FlagState.Carried);
      deliver({ t: 'p', from: 7, a: 'mbt', s: [east.x, 30, east.z, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });
      pump();
      const peer = internals.peers.get(7)!;
      // Their last pose drawn: in the hangar (not shown), or wrecked. Then nothing new for 5 s,
      // though they are still heard from (other messages arrive).
      peer.shown = last === 'wrecked';
      peer.destroyed = last === 'wrecked';
      advance(5000);
      deliver({ t: 'ev', from: 7, e: { k: 'unknown-kind' } });
      pump();
      internals.runMatch(0.1);
      expect(game.match.state.flags[1].state, last).toBe(FlagState.Carried);
    }
  });

  it('a player fresh in the hangar is out of the match: a carried flag drops', () => {
    const { game, deliver, pump, internals } = setup();
    deliver({ t: 'welcome', id: 1, peers: [{ id: 7, name: 'Seven' }], parts: [], cmps: [], ages: [] });
    const east = arena.bases[1].flag;
    game.match.hostUpdate(0.1, [{ id: 7, team: 0, x: east.x, y: 30, z: east.z, agl: 2, alive: true }]);
    deliver({ t: 'p', from: 7, a: 'mbt', s: [east.x, 30, east.z, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });
    pump();
    internals.peers.get(7)!.shown = false;
    internals.runMatch(0.1);
    expect(game.match.state.flags[1].state).toBe(FlagState.Dropped);
  });
});
