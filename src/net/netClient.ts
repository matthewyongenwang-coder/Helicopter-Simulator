import { decodePoses, encodePoseBytes, PROTOCOL, type BatchMsg, type ClientMsg, type ServerMsg } from './protocol';

export type NetStatus = 'connecting' | 'online' | 'offline' | 'full';

/** A message from the relay, or `lost` when the connection drops (everyone else is gone until it comes back). */
export type NetMessage = ServerMsg | { t: 'lost' };

export interface Incoming {
  /** When it reached the relay, by this game's clock (receive time less how long the relay held it), seconds. */
  at: number;
  msg: NetMessage;
}

/**
 * One WebSocket to the relay's room. It reconnects on its own with a growing
 * delay. Messages are queued as they arrive and drained once a frame, so all
 * game state changes happen inside the frame loop.
 */
export class NetClient {
  status: NetStatus = 'connecting';
  /** Our id in the room, once welcomed. */
  id = 0;
  /** The protocol the relay speaks (see protocol.ts). */
  private relayV = 1;
  private ws: WebSocket | null = null;
  private inbox: Incoming[] = [];
  private retry = 1;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(readonly url: string, readonly room: string, readonly name: string) {
    this.open();
  }

  private open(): void {
    this.status = 'connecting';
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${this.url.replace(/\/$/, '')}/room/${encodeURIComponent(this.room)}`);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'hi', name: this.name, v: PROTOCOL } satisfies ClientMsg));
    };
    ws.onmessage = (e) => {
      const at = performance.now() / 1000;
      if (typeof e.data !== 'string') {
        for (const { from, held, msg } of decodePoses(e.data)) this.accept({ ...msg, from }, at - held);
        return;
      }
      let msg: ServerMsg | BatchMsg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.t !== 'b') this.accept(msg, at);
      else if (Array.isArray(msg.m)) msg.m.forEach((m, k) => {
        const held = Number(msg.d?.[k]);
        if (m && typeof m === 'object') this.accept(m, at - (held > 0 && held < 2000 ? held / 1000 : 0));
      });
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.newest.clear();
      const wasOnline = this.status === 'online';
      if (wasOnline) this.inbox.push({ at: performance.now() / 1000, msg: { t: 'lost' } });
      if (this.closed) {
        if (this.status !== 'full') this.status = 'offline';
        return;
      }
      this.scheduleRetry();
    };
    // A failed connection also closes; the close handler retries.
    ws.onerror = () => {};
  }

  /** One message, whichever way it came. */
  private accept(msg: ServerMsg, at: number): void {
    if (msg.t === 'welcome') {
      // A new connection: poses kept aside from the old one are no longer anyone's.
      this.newest.clear();
      this.arrivals.clear();
      this.status = 'online';
      this.id = msg.id;
      this.relayV = Number(msg.v) || 1;
      this.retry = 1;
    } else if (msg.t === 'full') {
      this.status = 'full';
      this.closed = true;
    }
    // Who is still running, kept apart from the inbox so a dropped pose still counts.
    if ('from' in msg && typeof msg.from === 'number') {
      this.heard.set(msg.from, at);
      this.logArrival(msg.from, at);
    }
    // An id that leaves, or arrives anew (the relay reuses ids), has no history to carry over.
    if (msg.t === 'leave' || msg.t === 'join') this.arrivals.delete(msg.id);
    // Gone: a pose of theirs kept aside must not follow the news and bring them back.
    if (msg.t === 'leave') this.newest.delete(msg.id);
    // A hidden tab stops drawing frames but keeps receiving: poses must not pile up, but the
    // newest are the ones that matter (where everyone is now), so the oldest pose makes room.
    // Events (wrecks, scores) are always kept.
    if (msg.t === 'p' && this.inbox.length > 400) {
      const old = this.inbox.findIndex((m) => m.msg.t === 'p');
      if (old >= 0) this.inbox.splice(old, 1);
      else {
        // All events, nothing to make room: keep each player's newest pose aside, to come
        // after the backlog, so nobody is left at an old position.
        this.newest.set(msg.from, { at, msg });
        return;
      }
    }
    this.inbox.push({ at, msg });
  }

  private scheduleRetry(): void {
    this.status = 'connecting';
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.closed) this.open();
    }, this.retry * 1000);
    this.retry = Math.min(15, this.retry * 2);
  }

  /** Send if connected; dropped otherwise (poses are replaced by the next one anyway). */
  send(msg: ClientMsg): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || this.status !== 'online') return;
    // On a slow link, skip rather than queue stale poses.
    if (msg.t === 'p' && ws.bufferedAmount > 32768) return;
    if (msg.t === 'ev') {
      this.settleSent();
      this.evSent.push(performance.now());
    }
    ws.send(msg.t === 'p' && this.relayV >= 2 ? encodePoseBytes(msg) : JSON.stringify(msg));
  }

  /** When each event of the last second went out (ms, performance clock). */
  private evSent: number[] = [];

  /**
   * Events that can go out now, for traffic that can wait (a replay). The relay counts 120 a
   * second in windows of its own, so this keeps every rolling second of sends, whatever the
   * game's own events, at 80 or fewer: no window of the relay's can then hold more.
   */
  get spareEvents(): number {
    this.settleSent();
    return this.backedUp ? 0 : Math.max(0, 80 - this.evSent.length);
  }

  /** The socket was found holding unsent data: its events have not left yet. */
  private backedUp = false;

  /**
   * Bring the record of sent events up to date, the socket checked first. Anything still
   * waiting in it has not left, would go out together with what is sent next, and could reach
   * the relay as one burst: while it waits nothing is forgotten, and once it drains what it
   * held counts from then. Only after that do events older than a second drop off.
   */
  private settleSent(): void {
    if (this.ws && this.ws.bufferedAmount > 0) {
      this.backedUp = true;
      return;
    }
    if (this.backedUp) {
      this.backedUp = false;
      this.evSent.fill(performance.now());
    }
    const cut = performance.now() - 1000;
    let k = 0;
    while (k < this.evSent.length && this.evSent[k] <= cut) k++;
    if (k) this.evSent.splice(0, k);
  }

  /**
   * When messages from each player arrived, in arrival order whatever the inbox later does
   * with them (a pose kept aside behind a backlog still counts at its own time). Arrivals
   * under half a second apart share an entry, which keeps the log small through a long
   * hidden spell: about two entries a second per player, the oldest dropped past an hour.
   */
  private arrivals = new Map<number, number[]>();

  private logArrival(id: number, at: number): void {
    let a = this.arrivals.get(id);
    if (!a) this.arrivals.set(id, (a = []));
    if (a.length && at - a[a.length - 1] < 0.5) a[a.length - 1] = at;
    else {
      a.push(at);
      if (a.length > 7200) a.splice(0, a.length - 7200);
    }
  }

  /** The last time something from this player arrived at or before `at` (-Infinity: none). */
  heardBy(id: number, at: number): number {
    const a = this.arrivals.get(id);
    if (!a || !a.length || a[0] > at) return -Infinity;
    let lo = 0, hi = a.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (a[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return a[lo];
  }

  /** When each player was last heard from (seconds, performance clock). */
  private heard = new Map<number, number>();

  /** When this player's last message arrived, even one dropped from a full inbox (-Infinity: never). */
  heardFrom(id: number): number {
    return this.heard.get(id) ?? -Infinity;
  }

  /** Everything received since the last call. */
  take(): Incoming[] {
    const out = this.inbox;
    this.inbox = [];
    for (const m of this.newest.values()) out.push(m);
    this.newest.clear();
    return out;
  }

  /** Each player's newest pose, when a backlog of events left no room for it in the inbox. */
  private newest = new Map<number, Incoming>();

  close(): void {
    this.closed = true;
    this.status = 'offline';
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, 'Bye');
  }
}
