import { afterEach, describe, expect, it, vi } from 'vitest';
import { NetClient } from '../../src/net/netClient';

/** A socket that is always open. */
class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  readyState = 1;
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send(): void {}
  close(): void {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The most events in any window of one second starting at `offset` ms past each whole second. */
function worstWindow(times: number[], offset: number): number {
  const per = new Map<number, number>();
  for (const t of times) {
    const w = Math.floor((t - offset) / 1000);
    per.set(w, (per.get(w) ?? 0) + 1);
  }
  return Math.max(0, ...per.values());
}

describe('net client event budget', () => {
  it('paces a large replay so no relay window, however it is aligned, goes past the limit', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const c = new NetClient('ws://test', 'TDM-AAAA-BBB', 'Tester');
    c.status = 'online';
    const sent: number[] = [];
    const send = (id: string) => {
      c.send({ t: 'ev', e: { k: 'bld', id } });
      sent.push(now);
    };
    // The game's own events, a steady 20 a second, count against the same budget.
    const queue = Array.from({ length: 500 }, (_, i) => `c|${i}|0`);
    for (let frame = 0; frame < 60 * 15 && queue.length; frame++) {
      now = 1000 + frame * (1000 / 60);
      if (frame % 3 === 0) send('own');
      for (const id of queue.splice(0, c.spareEvents)) send(id);
    }
    expect(queue.length).toBe(0);
    // Whatever second boundaries the relay keeps, every window stays inside its 120: the
    // replay holds to 80 counting the game's own events, which still go out on top.
    for (let offset = 0; offset < 1000; offset += 25) expect(worstWindow(sent, offset)).toBeLessThanOrEqual(120);
  });

  it('a replay waits rather than drops when the budget is spent', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    let now = 5000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const c = new NetClient('ws://test', 'TDM-AAAA-BBB', 'Tester');
    c.status = 'online';
    for (let i = 0; i < 80; i++) c.send({ t: 'ev', e: { k: 'cmp', id: 'x' } });
    expect(c.spareEvents).toBe(0);
    now += 999;
    expect(c.spareEvents).toBe(0);
    now += 2;
    expect(c.spareEvents).toBe(80);
  });

  it('still knows a player is running after a full inbox drops their poses', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const c = new NetClient('ws://test', 'TDM-AAAA-BBB', 'Tester');
    const ws = FakeSocket.last!;
    const deliver = (m: object) => ws.onmessage!({ data: JSON.stringify(m) });
    deliver({ t: 'welcome', id: 9, peers: [] });
    // A hidden tab: frames stop, poses pile up past what the inbox keeps.
    const pose = (from: number) => ({ t: 'p', from, a: 'mbt', s: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0], r: 0, f: 0 });
    for (let i = 0; i < 450; i++) {
      now += 50;
      deliver(pose(2));
    }
    const inbox = c.take();
    expect(inbox.length).toBeLessThan(410);
    // The last pose was dropped from the inbox, but its arrival still counts.
    expect(c.heardFrom(2)).toBeCloseTo(now / 1000, 6);
    expect(c.heardFrom(3)).toBe(-Infinity);
  });

  it('holds the replay while the socket is still buffering, so a stall cannot release a burst', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const c = new NetClient('ws://test', 'TDM-AAAA-BBB', 'Tester');
    c.status = 'online';
    const ws = FakeSocket.last!;
    // A stalled link: sends pile up in the socket; when it clears they all arrive at once.
    let stalled = true;
    const buffered: number[] = [];
    const arrived: number[] = [];
    ws.send = () => {
      if (stalled) {
        buffered.push(now);
        ws.bufferedAmount = buffered.length * 60;
      } else arrived.push(now);
    };
    const queue = Array.from({ length: 400 }, (_, i) => `c|${i}|0`);
    for (let frame = 0; frame < 60 * 12 && queue.length; frame++) {
      now = 1000 + frame * (1000 / 60);
      if (frame === 60 * 3) {
        // The stall clears: everything buffered lands in one relay window.
        stalled = false;
        arrived.push(...buffered.map(() => now));
        buffered.length = 0;
        ws.bufferedAmount = 0;
      }
      for (const id of queue.splice(0, c.spareEvents)) c.send({ t: 'ev', e: { k: 'bld', id } });
    }
    expect(queue.length).toBe(0);
    for (let offset = 0; offset < 1000; offset += 25) expect(worstWindow(arrived, offset)).toBeLessThanOrEqual(120);
  });

  it('a frame gap with another event sent first does not forget a backed-up batch', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const c = new NetClient('ws://test', 'TDM-AAAA-BBB', 'Tester');
    c.status = 'online';
    const ws = FakeSocket.last!;
    let stalled = true;
    const buffered: number[] = [];
    const arrived: number[] = [];
    ws.send = () => {
      if (stalled) {
        buffered.push(now);
        ws.bufferedAmount = buffered.length * 60;
      } else arrived.push(now);
    };
    const queue = Array.from({ length: 300 }, (_, i) => `c|${i}|0`);
    // A replay batch goes into the stalled socket.
    for (const id of queue.splice(0, c.spareEvents)) c.send({ t: 'ev', e: { k: 'bld', id } });
    expect(buffered.length).toBe(80);
    // Frames stop for 1.5 s. The first thing after is one of the game's own events, sent
    // before the replay budget is read.
    now += 1500;
    c.send({ t: 'ev', e: { k: 'cmp', id: 'own' } });
    // The link clears: the 81 buffered events land together.
    stalled = false;
    arrived.push(...buffered.map(() => now));
    buffered.length = 0;
    ws.bufferedAmount = 0;
    // The replay carries on, frame by frame.
    for (let frame = 0; frame < 60 * 10 && queue.length; frame++) {
      now += 1000 / 60;
      for (const id of queue.splice(0, c.spareEvents)) c.send({ t: 'ev', e: { k: 'bld', id } });
    }
    expect(queue.length).toBe(0);
    for (let offset = 0; offset < 1000; offset += 25) expect(worstWindow(arrived, offset)).toBeLessThanOrEqual(120);
  });
});
