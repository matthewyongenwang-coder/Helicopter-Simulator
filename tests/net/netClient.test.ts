import { afterEach, describe, expect, it, vi } from 'vitest';
import { NetClient } from '../../src/net/netClient';

/** A socket that is always open and keeps what it is sent. */
class FakeSocket {
  static OPEN = 1;
  static sent: string[] = [];
  readyState = 1;
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send(s: string): void {
    FakeSocket.sent.push(s);
  }
  close(): void {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('net client event budget', () => {
  it('leaves room under the relay limit each second, and refills the next', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const c = new NetClient('ws://test', 'TDM-AAAA-BBB', 'Tester');
    c.status = 'online';
    const spare = c.spareEvents;
    expect(spare).toBeGreaterThan(0);
    expect(spare).toBeLessThan(120);
    // Other game events count against the same window.
    for (let i = 0; i < 30; i++) c.send({ t: 'ev', e: { k: 'cmp', id: 'x' } });
    expect(c.spareEvents).toBe(spare - 30);
    // A replay of 500 collapses, drained only as the budget allows: never more than 120 a second.
    const queue = Array.from({ length: 500 }, (_, i) => `c|${i}|0`);
    const perSecond = new Map<number, number>();
    for (let frame = 0; frame < 60 * 12 && queue.length; frame++) {
      now = 1000 + frame * (1000 / 60);
      for (const id of queue.splice(0, c.spareEvents)) {
        c.send({ t: 'ev', e: { k: 'bld', id } });
        const s = Math.floor(frame / 60);
        perSecond.set(s, (perSecond.get(s) ?? 0) + 1);
      }
    }
    expect(queue.length).toBe(0);
    for (const n of perSecond.values()) expect(n + 30).toBeLessThanOrEqual(120);
  });
});
