import { afterEach, describe, expect, it, vi } from 'vitest';
import { NetClient } from '../../src/net/netClient';

/** A socket that is always open. */
class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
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
});
