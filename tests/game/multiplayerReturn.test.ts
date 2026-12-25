import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Game } from '../../src/game/game';
import { FlagState, Match } from '../../src/game/match';
import { Multiplayer } from '../../src/game/multiplayer';
import { NetClient } from '../../src/net/netClient';
import { BuildingDamage, buildingId } from '../../src/game/buildings';
import { ColliderSet } from '../../src/game/colliders';
import { Arena } from '../../src/world/arena';
import { flatNukes } from './nukeStub';

// Remote vehicles are drawn with three.js models; here only their bookkeeping matters.
vi.mock('../../src/render/remoteView', () => ({
  Fleet: { of: () => ({ update() {}, hide() {} }) },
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
  send(_m?: string): void {}
  close(): void {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Multiplayer on a stand-in game (this player is id 1), with the outgoing paths stubbed. */
function harness(mode: 'ctf' | 'koth' = 'ctf', buildings = new BuildingDamage(new ColliderSet())) {
  vi.stubGlobal('WebSocket', FakeSocket);
  const clock = { now: 100000 };
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
  const match = new Match(mode, arena);
  const game = {
    foot: { riding: 0, body: null, stay() {} }, footfall: [], playerRopes: [], squadView: { people: [] },
    nukes: flatNukes().war,
    combat: { recordShots: false, pilots: [] as unknown[], firedRounds: [], extraIncoming: 0, dropRemote() {}, applyRemotePart() {}, applyRemoteCompound() {}, takeEvents: () => [] },
    weather: { revision: 0, skip() {} },
    team: 0 as 0 | 1,
    friend(t: number) {
      return t === this.team;
    },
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
    env: { ground: () => 0, colliders: new ColliderSet() },
    buildings,
  };
  const client = new NetClient('ws://test', 'CTF-AAAA-BBB', 'Host');
  const ws = FakeSocket.last!;
  const mp = new Multiplayer(game as unknown as Game, client);
  for (const k of ['forwardLocalEvents', 'sendHits', 'sendShots', 'sendTracks', 'syncWeather', 'sendPose', 'collide', 'watchOwnAircraft']) {
    vi.spyOn(mp as unknown as Record<string, () => void>, k).mockImplementation(() => {});
  }
  const deliver = (m: object) => ws.onmessage!({ data: JSON.stringify(m) });
  const pose = (from: number, x: number, z: number) => ({ t: 'p', from, a: 'mbt', s: [x, 30, z, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });
  return { clock, match, game, client, mp, deliver, pose, ws };
}

describe('a host returning from a long hidden spell, through Multiplayer.update', () => {
  it('takes up the stand-in’s match after a 450-event backlog: flag still carried, scores kept, carrier where they are now', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    let now = 100000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const match = new Match('ctf', arena);
    const game = {
      foot: { riding: 0, body: null, stay() {} }, footfall: [], playerRopes: [], squadView: { people: [] },
      nukes: flatNukes().war,
      combat: { recordShots: false, pilots: [] as unknown[], firedRounds: [], extraIncoming: 0, dropRemote() {}, applyRemotePart() {}, applyRemoteCompound() {}, takeEvents: () => [] },
      weather: { revision: 0, skip() {} },
      team: 0,
      friend: (t: number) => t === 0,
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
      env: { ground: () => 0, colliders: new ColliderSet() },
      buildings: new BuildingDamage(new ColliderSet()),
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

describe('handoffs and replays', () => {
  it('keeps the match from a host that sent its scores and left while this tab was hidden', () => {
    const { clock, match, mp, deliver, pose } = harness();
    deliver({ t: 'welcome', id: 5, peers: [{ id: 1, name: 'Host' }, { id: 7, name: 'Seven' }], parts: [], cmps: [], ages: [] });
    deliver(pose(1, 0, 0));
    deliver(pose(7, 100, 100));
    clock.now += 16;
    mp.update(1 / 60);
    // Hidden 12 s: the host sends its scores, then leaves; Seven carries on.
    const host = new Match('ctf', arena);
    host.state.scores = [3, 1];
    clock.now += 2000;
    deliver(pose(1, 0, 0));
    deliver({ t: 'ev', from: 1, e: { k: 'match', m: host.pack() } });
    clock.now += 500;
    deliver({ t: 'leave', id: 1 });
    for (let i = 0; i < 38; i++) {
      clock.now += 250;
      deliver(pose(7, 100, 100));
    }
    mp.update(1 / 60);
    expect(match.state.scores).toEqual([3, 1]);
  });

  /** 300 buildings in one loaded cell, all standing, for a receiving game. */
  function town() {
    const n = 300, data = new Float32Array(n * 9);
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const lx = 10 + (i % 20) * 30, lz = 10 + Math.floor(i / 20) * 30;
      data.set([lx, 10, lz, 8, 10, 8, 1, 0, 0], i * 9);
      ids.push(buildingId('0,0', lx, lz));
    }
    const colliders = new ColliderSet();
    colliders.add('0,0', 0, 0, data);
    return { ids, colliders, buildings: new BuildingDamage(colliders) };
  }

  function replayTo(receiver: ReturnType<typeof town>, joinTwice: boolean) {
    // The receiver first, so the host's clock is the one that runs.
    const recv = harness('ctf', receiver.buildings);
    recv.deliver({ t: 'welcome', id: 2, peers: [{ id: 1, name: 'Host' }], parts: [], cmps: [], ages: [] });
    const host = harness();
    const sent: string[] = [];
    host.ws.send = (m: string) => {
      const msg = JSON.parse(m);
      if (msg.t === 'ev' && msg.e.k === 'bld') sent.push(msg.e.id);
    };
    host.deliver({ t: 'welcome', id: 1, peers: [], parts: [], cmps: [], ages: [] });
    (host.mp as unknown as { collapsed: Set<string> }).collapsed = new Set(receiver.ids);
    const pump = () => {
      for (const m of host.client.take()) (host.mp as unknown as { receive(m: object): void }).receive(m);
    };
    pump();
    // The receiver joins; later (optionally) drops and comes back under the same id.
    host.deliver({ t: 'join', id: 2, name: 'Two' });
    const frames = (n: number) => {
      for (let f = 0; f < n; f++) {
        host.clock.now += 1000 / 60;
        host.deliver(host.pose(2, 0, 0));
        pump();
        (host.mp as unknown as { sendCollapses(): void }).sendCollapses();
      }
    };
    frames(60 * 6);
    const rejoinAt = sent.length;
    if (joinTwice) {
      host.deliver({ t: 'leave', id: 2 });
      host.deliver({ t: 'join', id: 2, name: 'Two' });
      pump();
    }
    frames(60 * 12);
    // Everything sent reaches the receiver (the relay passes events on in order).
    // A player who reconnects starts with nothing: only what came after the rejoin counts.
    const reaching = joinTwice ? sent.slice(rejoinAt) : sent;
    for (const id of reaching) (recv.mp as unknown as { receive(m: object): void }).receive({ at: 0, msg: { t: 'ev', from: 1, e: { k: 'bld', id } } });
    return reaching;
  }

  for (const joinTwice of [false, true]) {
    it(`a ${joinTwice ? 'reconnecting' : 'joining'} player gets every one of 300 fallen buildings, colliders and all`, () => {
      const t = town();
      const sent = replayTo(t, joinTwice);
      expect(new Set(sent).size).toBe(300);
      for (const id of t.ids) expect(t.buildings.buildings.get(id)?.down, id).toBe(true);
      // Every collider is down to rubble height.
      for (let i = 0; i < 300; i++) expect(t.colliders.topAt(10 + (i % 20) * 30, 10 + Math.floor(i / 20) * 30, 1000)).toBeLessThan(8);
    });
  }

  it('holes and missing floors go to a player who joins, and new damage to everyone, within the relay\u2019s limits', () => {
    const near = town(), far = town();
    const recv = harness('ctf', far.buildings);
    recv.deliver({ t: 'welcome', id: 2, peers: [{ id: 1, name: 'Host' }], parts: [], cmps: [], ages: [] });
    const host = harness('ctf', near.buildings);
    const sent: { e: object; at: number }[] = [];
    host.ws.send = (m: string) => {
      const msg = JSON.parse(m);
      if (msg.t === 'ev' && msg.e.d) sent.push({ e: msg.e, at: host.clock.now });
    };
    host.deliver({ t: 'welcome', id: 1, peers: [], parts: [], cmps: [], ages: [] });
    const frames = (n: number) => {
      for (let f = 0; f < n; f++) {
        host.clock.now += 1000 / 60;
        host.mp.update(1 / 60);
      }
    };
    // Alone, this player shoots up the whole town: a hole in each building, and the first ten cut short.
    near.ids.forEach((id, i) => {
      const x = 10 + (i % 20) * 30, z = 10 + Math.floor(i / 20) * 30;
      near.buildings.blast(x, 5, z - 9, 60, 6);
      const b = near.buildings.buildings.get(id)!;
      for (let k = 0; i < 10 && k < 90 && b.cut === undefined; k++) near.buildings.blast(x, 5, z - 9, 60, 6);
    });
    frames(30);
    expect(sent.length).toBe(0);
    host.deliver({ t: 'join', id: 2, name: 'Two' });
    host.deliver(host.pose(2, 0, 0));
    frames(120);
    // Then one more hole, live.
    near.buildings.blast(10, 5, 19, 60, 6);
    frames(30);
    for (const m of sent) (recv.mp as unknown as { receive(m: object): void }).receive({ at: 0, msg: { t: 'ev', from: 1, e: m.e } });
    for (const id of near.ids) expect(far.buildings.buildings.get(id)?.hp, id).toBe(near.buildings.buildings.get(id)!.hp);
    expect(near.ids.filter((id) => far.buildings.buildings.get(id)!.cut !== undefined).length).toBe(10);
    const ev = far.buildings.takeEvents();
    expect(ev.filter((e) => e.type === 'damaged' && !e.quiet).length).toBe(1);
    for (const m of sent) expect(sent.filter((o) => o.at >= m.at && o.at < m.at + 1000).length).toBeLessThanOrEqual(80);
  });

  it('damage done while the link was down reaches the others once it is back', () => {
    const near = town(), far = town();
    const recv = harness('ctf', far.buildings);
    recv.deliver({ t: 'welcome', id: 1, peers: [{ id: 2, name: 'Two' }], parts: [], cmps: [], ages: [] });
    const me = harness('ctf', near.buildings);
    const sent: object[] = [];
    me.ws.send = (m: string) => {
      const msg = JSON.parse(m);
      if (msg.t === 'ev' && msg.e.d) sent.push(msg.e);
    };
    me.deliver({ t: 'welcome', id: 2, peers: [{ id: 1, name: 'One' }], parts: [], cmps: [], ages: [] });
    me.mp.update(1 / 60);
    me.client.status = 'connecting';
    near.buildings.blast(10, 5, 1, 60, 6);
    me.clock.now += 200;
    me.mp.update(1 / 60);
    expect(sent.length).toBe(0);
    me.deliver({ t: 'welcome', id: 3, peers: [{ id: 1, name: 'One' }], parts: [], cmps: [], ages: [] });
    me.clock.now += 200;
    me.mp.update(1 / 60);
    for (const e of sent) (recv.mp as unknown as { receive(m: object): void }).receive({ at: 0, msg: { t: 'ev', from: 3, e } });
    expect(far.buildings.buildings.get(near.ids[0])?.hp).toBe(near.buildings.buildings.get(near.ids[0])!.hp);
  });

  it("a newcomer given a departed player's id does not inherit their arrival time", () => {
    const { clock, match, mp, deliver, pose } = harness();
    deliver({ t: 'welcome', id: 1, peers: [{ id: 2, name: 'Old two' }, { id: 3, name: 'Three' }], parts: [], cmps: [], ages: [] });
    deliver(pose(2, 0, 0));
    deliver(pose(3, 50, 50));
    clock.now += 16;
    mp.update(1 / 60);
    // Hidden. Old two is heard from, leaves; a newcomer gets id 2 but sends nothing yet;
    // Three, standing in, sends the match a moment later.
    clock.now += 4000;
    deliver(pose(2, 0, 0));
    clock.now += 100;
    deliver({ t: 'leave', id: 2 });
    clock.now += 100;
    deliver({ t: 'join', id: 2, name: 'New two' });
    const standIn = new Match('ctf', arena);
    standIn.state.scores = [0, 2];
    clock.now += 800;
    deliver(pose(3, 50, 50));
    deliver({ t: 'ev', from: 3, e: { k: 'match', m: standIn.pack() } });
    clock.now += 3000;
    mp.update(1 / 60);
    expect(match.state.scores).toEqual([0, 2]);
  });

  it("a lower-id player whose pose was held back behind a backlog still counts as the stand-in", () => {
    const { clock, match, mp, deliver, pose } = harness();
    deliver({ t: 'welcome', id: 1, peers: [{ id: 2, name: 'Two' }, { id: 3, name: 'Three' }], parts: [], cmps: [], ages: [] });
    deliver(pose(2, 0, 0));
    deliver(pose(3, 50, 50));
    clock.now += 16;
    mp.update(1 / 60);
    // Hidden 20 s. A backlog of 450 events fills the inbox; then Two is heard from (its pose
    // is kept aside, behind the backlog) and half a second later Three sends a match of its
    // own. Two was running then, so Two, not Three, was standing in: Three's is not taken up.
    for (let i = 0; i < 450; i++) {
      clock.now += 30;
      deliver({ t: 'ev', from: 4, e: { k: 'unknown-kind' } });
    }
    deliver(pose(2, 0, 0));
    clock.now += 500;
    const other = new Match('ctf', arena);
    other.state.scores = [0, 5];
    deliver({ t: 'ev', from: 3, e: { k: 'match', m: other.pack() } });
    clock.now += 5000;
    mp.update(1 / 60);
    expect(match.state.scores).toEqual([0, 0]);
  });
});
