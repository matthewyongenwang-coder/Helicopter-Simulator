import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlagState, Match, type MatchPlayer } from '../../src/game/match';
import { running } from '../../src/game/multiplayer';
import { NetClient } from '../../src/net/netClient';
import { Arena } from '../../src/world/arena';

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

  it('a host back from a long hidden spell judges the flag carrier where they are now, not where they were', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const west = arena.bases[0].flag, east = arena.bases[1].flag;
    // The stand-in's match: West player 7 has taken the East flag.
    const standIn = new Match('ctf', arena);
    standIn.hostUpdate(0.1, [{ id: 7, team: 0, x: east.x, y: 30, z: east.z, agl: 2, alive: true }]);
    expect(standIn.state.flags[1].state).toBe(FlagState.Carried);

    // The hidden host's socket meanwhile: 400 old poses of player 7 back at the West flag,
    // the stand-in's snapshot, then 7's current poses out in the middle of the map.
    const c = new NetClient('ws://test', 'CTF-AAAA-BBB', 'Host');
    const deliver = (m: object) => FakeSocket.last!.onmessage!({ data: JSON.stringify(m) });
    deliver({ t: 'welcome', id: 1, peers: [] });
    const pose = (x: number, z: number) => ({ t: 'p', from: 7, a: 'mbt', s: [x, 30, z, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });
    for (let i = 0; i < 400; i++) {
      now += 20;
      deliver(pose(west.x, west.z));
    }
    deliver({ t: 'ev', from: 2, e: { k: 'match', m: standIn.pack() } });
    for (let i = 0; i < 60; i++) {
      now += 20;
      deliver(pose(0, 0));
    }

    // Back: take what arrived, as Multiplayer does.
    const host = new Match('ctf', arena);
    let x = NaN, z = NaN, poseAt = -Infinity;
    for (const { at, msg } of c.take()) {
      if (msg.t === 'ev' && msg.e.k === 'match') host.unpack(msg.e.m);
      if (msg.t === 'p') {
        x = msg.s[0];
        z = msg.s[2];
        poseAt = Math.max(poseAt, at);
      }
    }
    // The newest pose survived the full inbox: the carrier is in the middle, not at home.
    expect([x, z]).toEqual([0, 0]);
    expect(running(poseAt, now / 1000)).toBe(true);
    host.hostUpdate(0.1, [{ id: 7, team: 0, x, y: 30, z, agl: 2, alive: true }]);
    expect(host.state.scores).toEqual([0, 0]);
    expect(host.state.flags[1].state).toBe(FlagState.Carried);
  });

  it('with the inbox full of events, the newest pose still comes through and the carrier keeps the flag', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const east = arena.bases[1].flag;
    const standIn = new Match('ctf', arena);
    standIn.hostUpdate(0.1, [{ id: 7, team: 0, x: east.x, y: 30, z: east.z, agl: 2, alive: true }]);

    const c = new NetClient('ws://test', 'CTF-AAAA-BBB', 'Host');
    const deliver = (m: object) => FakeSocket.last!.onmessage!({ data: JSON.stringify(m) });
    deliver({ t: 'welcome', id: 1, peers: [] });
    deliver({ t: 'ev', from: 2, e: { k: 'match', m: standIn.pack() } });
    // A long hidden spell in a busy match: more than 400 events, and no pose left to evict.
    for (let i = 0; i < 450; i++) {
      now += 10;
      deliver({ t: 'ev', from: 3, e: { k: 'boom', x: 0, y: 0, z: 0, s: 1 } });
    }
    for (let i = 0; i < 30; i++) {
      now += 20;
      deliver({ t: 'p', from: 7, a: 'mbt', s: [100 + i, 30, 50, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });
    }

    const host = new Match('ctf', arena);
    let x = NaN, z = NaN, poseAt = -Infinity;
    for (const { at, msg } of c.take()) {
      if (msg.t === 'ev' && msg.e.k === 'match') host.unpack(msg.e.m);
      if (msg.t === 'p' && msg.from === 7) {
        x = msg.s[0];
        z = msg.s[2];
        poseAt = Math.max(poseAt, at);
      }
    }
    // The newest of player 7's poses, not one from before the backlog (there were none).
    expect([x, z]).toEqual([129, 50]);
    expect(running(poseAt, now / 1000)).toBe(true);
    host.hostUpdate(0.1, [{ id: 7, team: 0, x, y: 30, z, agl: 2, alive: true }]);
    expect(host.state.flags[1].state).toBe(FlagState.Carried);
    expect(host.state.flags[1].x).toBe(129);
  });

  it('a running player whose position is late keeps a carried flag and takes nothing new', () => {
    const west = arena.bases[0].flag, east = arena.bases[1].flag;
    const m = new Match('ctf', arena);
    m.hostUpdate(0.1, [{ id: 7, team: 0, x: east.x, y: 30, z: east.z, agl: 2, alive: true }]);
    expect(m.state.flags[1].state).toBe(FlagState.Carried);
    // Late position, apparently at home: no capture, and the flag is not dropped.
    m.hostUpdate(0.1, [{ id: 7, team: 0, x: west.x, y: 30, z: west.z, agl: 2, alive: true, stale: true }]);
    expect(m.state.scores).toEqual([0, 0]);
    expect(m.state.flags[1].state).toBe(FlagState.Carried);
    // A late East player at the West flag does not take it either.
    m.hostUpdate(0.1, [{ id: 7, team: 0, x: 0, y: 30, z: 0, agl: 2, alive: true }, { id: 8, team: 1, x: west.x, y: 30, z: west.z, agl: 2, alive: true, stale: true }]);
    expect(m.state.flags[0].state).toBe(FlagState.Home);
    // Nor does a late player hold a hill.
    const k = new Match('koth', arena), hill = k.zoneList()[0];
    k.hostUpdate(20, [{ id: 8, team: 1, x: hill.x, y: 30, z: hill.z, agl: 2, alive: true, stale: true }]);
    expect(k.state.scores).toEqual([0, 0]);
  });
});
