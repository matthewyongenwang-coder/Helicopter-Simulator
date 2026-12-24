import { DurableObject } from 'cloudflare:workers';
import {
  BIN_POSE, BIN_POSES, burstDistance, ChatAllowance, cleanName, cleanRoom, FAR_GAP, FAR_RANGE, Flag, HELD_STEP, isEvent, isPose, LOBBY_STALE, MAX_MESSAGE, MID_GAP, NEAR_RANGE,
  POSE_BYTES, POSE_ENTRY, PROTOCOL, readPose, ROOM_LIMIT, SHOT_RANGE, SHOT_STRIDE, TICK_RATE, WRECK_MEMORY, writePose, type GameEvent, type LobbyInfo, type PeerInfo, type PoseMsg, type ServerMsg,
} from '../../src/net/protocol';

/**
 * The multiplayer relay. One Durable Object per room; a room is a world seed.
 * Each pilot holds a WebSocket to the room, which stamps their messages with
 * their id and passes them to everyone else. It runs no physics: every pilot
 * flies their own aircraft and the world is the same for all of them because
 * it comes from the seed.
 *
 * What comes in is not passed on at once but gathered, and TICK_RATE times a second
 * each player gets one message with the poses they are due and one with the events.
 * Players near each other get every pose; those far apart get a few a second. So a
 * player's traffic grows with who is around them, not with the size of the room. A
 * change that matters (shot down, back in the menu, another vehicle) never waits.
 *
 * The room remembers which compound parts have been destroyed, so a pilot who
 * joins later sees the same wrecks. A fallen compound is rebuilt after
 * WRECK_MEMORY seconds, so the room forgets it then. When the last pilot leaves,
 * it forgets everything.
 *
 * Rooms with pilots in them tell the single Lobby object who is there (on every
 * join and leave, and once a minute while occupied), and `GET /lobbies` lists
 * them, so the menu can show open rooms to join from anywhere.
 */

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  LOBBY: DurableObjectNamespace<Lobby>;
  /** Optional comma-separated list of sites allowed to connect, e.g. "https://my-game.vercel.app". Unset allows any. */
  ALLOWED_ORIGINS?: string;
}

/** Per pilot, per second: poses beyond this are dropped, events beyond this are dropped, and past FLOOD the pilot is cut off. */
const POSE_RATE = 30;
const EVENT_RATE = 120;
const FLOOD = 400;
/** Most wrecks a room remembers (a compound has a few dozen parts). */
const MAX_PARTS = 5000;
const MAX_CMPS = 500;
/** How often an occupied room re-reports to the lobby, ms. */
const LOBBY_REFRESH = 60_000;
/** Most rooms the lobby list returns. */
const LOBBY_MAX = 50;

const lobbyOf = (env: Env) => env.LOBBY.get(env.LOBBY.idFromName('lobby'));

interface Pilot {
  id: number;
  name: string;
  /** The room's code: a Durable Object does not know the name it was made from. */
  room: string;
  /** Has said hello and been welcomed. */
  ready: boolean;
  /** The protocol their game speaks. */
  v: number;
}

/** A connected player while the room is awake. */
interface Member {
  ws: WebSocket;
  pilot: Pilot;
  /** Their latest pose as it goes out (null: none yet), when it came, and how many have. */
  pose: Uint8Array | null;
  at: number;
  count: number;
  x: number;
  y: number;
  z: number;
  inMenu: boolean;
  /** What others must hear of at once when it changes: vehicle, team, wrecked, in the menu. */
  state: number;
  /** By sender's id: the last pose of theirs sent to this player. */
  seen: Map<number, { count: number; at: number; state: number }>;
  /** Chat has its own, much lower limit. */
  chat: ChatAllowance;
  /** Events waiting to go to this player, and when each came in. */
  events: string[];
  eventsAt: number[];
}

const URGENT = Flag.Destroyed | Flag.InMenu | Flag.TeamEast;
/** Ticks do not land exactly on time: a pose this close to due goes now, ms. */
const SLACK = 15;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/') return new Response('Helicopter Simulator relay\n', { headers: { 'content-type': 'text/plain' } });
    const allowed = env.ALLOWED_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean);
    const origin = req.headers.get('Origin') ?? '';
    const originOk = !allowed?.length || allowed.includes(origin);
    if (url.pathname === '/lobbies') {
      // Read by the game page from another origin, so it needs CORS.
      const headers = {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'access-control-allow-origin': allowed?.length ? origin : '*',
        'access-control-allow-methods': 'GET',
        vary: 'Origin',
      };
      if (!originOk) return new Response('Forbidden', { status: 403 });
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (req.method !== 'GET') return new Response('Method not allowed', { status: 405, headers });
      return new Response(JSON.stringify(await lobbyOf(env).list()), { headers });
    }
    const m = url.pathname.match(/^\/room\/([^/]{1,40})$/);
    if (!m) return new Response('Not found', { status: 404 });
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (!originOk) return new Response('Forbidden', { status: 403 });
    const room = cleanRoom(decodeURIComponent(m[1]));
    if (!room) return new Response('Bad room', { status: 400 });
    // The room object is told its own code (a Durable Object does not know the name it came from).
    const headers = new Headers(req.headers);
    headers.set('X-Room', room);
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(new Request(req, { headers }));
  },
};

export class Room extends DurableObject<Env> {
  private parts = new Set<string>();
  /** Fallen compounds and when they fell (ms). */
  private cmps = new Map<string, number>();
  /** Message counts in the current one-second window, per socket (reset if the room sleeps, which is fine). */
  private rates = new Map<WebSocket, { at: number; poses: number; events: number; all: number }>();

  private members = new Map<WebSocket, Member>();
  private ticking = false;
  private lastTick = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    for (const ws of ctx.getWebSockets()) {
      const p = this.saved(ws);
      if (p) this.enrol(ws, p);
    }
    // The room may have slept (hibernated) with pilots still connected: reload the wrecks.
    ctx.blockConcurrencyWhile(async () => {
      this.parts = new Set((await ctx.storage.get<string[]>('parts')) ?? []);
      const saved = await ctx.storage.get<[string, number][]>('cmps');
      this.cmps = new Map(Array.isArray(saved) ? saved.filter((e) => Array.isArray(e) && typeof e[1] === 'number') : []);
    });
  }

  async fetch(req: Request): Promise<Response> {
    const room = cleanRoom(req.headers.get('X-Room') ?? '');
    const open = this.ctx.getWebSockets();
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    if (open.length >= ROOM_LIMIT) {
      server.send(JSON.stringify({ t: 'full' } satisfies ServerMsg));
      server.close(4001, 'Room full');
      return new Response(null, { status: 101, webSocket: client });
    }
    // Ids only need to be unique among the pilots connected now.
    let id = 1;
    for (const ws of open) id = Math.max(id, (this.members.get(ws)?.pilot.id ?? 0) + 1);
    const pilot: Pilot = { id, name: 'Pilot', room, ready: false, v: 1 };
    server.serializeAttachment(pilot);
    this.enrol(server, pilot);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const now = Date.now();
    let rate = this.rates.get(ws);
    if (!rate || now - rate.at >= 1000) this.rates.set(ws, (rate = { at: now, poses: 0, events: 0, all: 0 }));
    if (++rate.all > FLOOD) {
      ws.close(1008, 'Too many messages');
      return;
    }
    const member = this.members.get(ws);
    if (!member) return;
    const me = member.pilot;
    if (typeof data !== 'string') {
      if (!me.ready || data.byteLength !== 1 + POSE_BYTES) return;
      const d = new DataView(data);
      const pose = d.getUint8(0) === BIN_POSE ? readPose(d, 1) : null;
      if (pose && ++rate.poses <= POSE_RATE) this.takePose(member, pose, new Uint8Array(data, 1, POSE_BYTES));
      return;
    }
    if (data.length > MAX_MESSAGE) return;
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    const t = (msg as { t?: unknown })?.t;

    if (t === 'hi') {
      if (me.ready) return;
      me.name = cleanName((msg as { name?: unknown }).name);
      const v = (msg as { v?: unknown }).v;
      me.v = Number.isInteger(v) ? Math.max(1, Math.min(PROTOCOL, v as number)) : 1;
      me.ready = true;
      ws.serializeAttachment(me);
      const peers: PeerInfo[] = [];
      for (const o of this.members.values()) if (o !== member && o.pilot.ready) peers.push({ id: o.pilot.id, name: o.pilot.name });
      await this.forgetRebuilt();
      const now = Date.now();
      const down = [...this.cmps];
      this.send(ws, { t: 'welcome', id: me.id, peers, parts: [...this.parts], cmps: down.map(([id]) => id), ages: down.map(([, at]) => (now - at) / 1000), v: PROTOCOL });
      this.broadcast(ws, { t: 'join', id: me.id, name: me.name });
      await this.report();
      if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + LOBBY_REFRESH);
      return;
    }
    if (!me.ready) return;

    if (isPose(msg)) {
      if (++rate.poses > POSE_RATE) return;
      const bytes = new Uint8Array(POSE_BYTES);
      writePose(new DataView(bytes.buffer), 0, msg);
      this.takePose(member, msg, bytes);
    } else if (isEvent(msg)) {
      if (++rate.events > EVENT_RATE) return;
      const e: GameEvent = msg.e.k === 'say' ? { k: 'say', s: msg.e.s } : msg.e;
      if (e.k === 'say' && !member.chat.take(now / 1000)) return;
      if (e.k === 'part') {
        const key = `${e.id}:${e.i}`;
        // Already down, or the whole compound is: nothing new to tell anyone.
        if (this.parts.has(key) || this.isDown(e.id)) return;
        if (this.parts.size < MAX_PARTS) {
          this.parts.add(key);
          await this.ctx.storage.put('parts', [...this.parts]);
        }
      } else if (e.k === 'cmp') {
        if (this.isDown(e.id)) return;
        await this.forgetRebuilt();
        if (this.cmps.size < MAX_CMPS) {
          this.cmps.set(e.id, Date.now());
          // The whole compound is down: its parts no longer need remembering, and when it is
          // rebuilt they start fresh.
          for (const k of this.parts) if (k.startsWith(`${e.id}:`)) this.parts.delete(k);
          await this.ctx.storage.put({ parts: [...this.parts], cmps: [...this.cmps] });
        }
      }
      this.takeEvent(member, e);
    }
  }

  // ---- Passing things on ----------------------------------------------------------------

  private takePose(m: Member, msg: PoseMsg, bytes: Uint8Array): void {
    m.pose = bytes;
    m.at = Date.now();
    m.count++;
    [m.x, m.y, m.z] = msg.s;
    m.inMenu = (msg.f & Flag.InMenu) !== 0;
    m.state = (msg.f & URGENT) * 256 + bytes[0];
    // A game from before version 2 gets each pose as it comes, as it always has.
    let text = '';
    for (const o of this.members.values()) {
      if (o === m || !o.pilot.ready || o.pilot.v >= 2) continue;
      // Rebuilt field by field so nothing extra rides along.
      text ||= JSON.stringify({ t: 'p', a: msg.a, s: msg.s.map((v, k) => Math.round(v * (k > 2 && k < 7 ? 1e4 : 100)) / (k > 2 && k < 7 ? 1e4 : 100)), r: Math.round(msg.r * 1000) / 1000, f: msg.f, from: m.pilot.id });
      this.put(o.ws, text);
    }
    this.wake();
  }

  private takeEvent(m: Member, e: GameEvent): void {
    const text = JSON.stringify({ t: 'ev', e, from: m.pilot.id }), now = Date.now();
    // Plain gunfire matters to those it passes near. Shells and bombs (codes from 2) everyone gets.
    const local = e.k === 'shot' && e.b.every((v, i) => i % SHOT_STRIDE !== SHOT_STRIDE - 1 || v < 2);
    for (const o of this.members.values()) {
      if (o === m || !o.pilot.ready) continue;
      if (o.pilot.v < 2) {
        this.put(o.ws, text);
        continue;
      }
      // A hit is between the two of them.
      if (e.k === 'hit' && e.to !== o.pilot.id) continue;
      if (local && e.k === 'shot' && o.pose && (o.inMenu || burstDistance(e.b, o.x, o.y, o.z) > SHOT_RANGE)) continue;
      o.events.push(text);
      o.eventsAt.push(now);
    }
    this.wake();
  }

  /** Send what is waiting at the next tick. With nothing waiting no timer runs, so an idle room can sleep. */
  private wake(): void {
    if (this.ticking) return;
    this.ticking = true;
    setTimeout(() => {
      this.ticking = false;
      this.tick();
    }, Math.max(0, Math.min(1000 / TICK_RATE, this.lastTick + 1000 / TICK_RATE - Date.now())));
  }

  private tick(): void {
    const now = (this.lastTick = Date.now());
    const senders = [...this.members.values()].filter((m) => m.pilot.ready && m.pose);
    const due: Member[] = [];
    let held = false;
    for (const o of this.members.values()) {
      if (!o.pilot.ready || o.pilot.v < 2) continue;
      this.flush(o, now);
      due.length = 0;
      for (const m of senders) {
        if (m === o) continue;
        const id = m.pilot.id, last = o.seen.get(id);
        if (last && last.count === m.count) continue;
        if (last && last.state === m.state) {
          const gap = this.gap(o, m);
          if (gap && now - last.at < gap * 1000 - SLACK) {
            held = true;
            continue;
          }
        }
        if (last) {
          last.count = m.count;
          last.at = now;
          last.state = m.state;
        } else o.seen.set(id, { count: m.count, at: now, state: m.state });
        due.push(m);
      }
      if (!due.length) continue;
      const out = new Uint8Array(1 + due.length * POSE_ENTRY);
      out[0] = BIN_POSES;
      let k = 1;
      for (const m of due) {
        out[k] = m.pilot.id & 255;
        out[k + 1] = m.pilot.id >> 8;
        out[k + 2] = Math.min(255, Math.max(0, Math.round((now - m.at) / HELD_STEP)));
        out.set(m.pose!, k + 3);
        k += POSE_ENTRY;
      }
      this.put(o.ws, out);
    }
    // A pose kept back for a player far off still goes out when its turn comes.
    if (held) this.wake();
  }

  /** Seconds between poses of `m` as sent to `o` (0: all of them). */
  private gap(o: Member, m: Member): number {
    if (m.inMenu) return FAR_GAP;
    if (!o.pose) return 0;
    if (o.inMenu) return MID_GAP;
    const d = Math.hypot(o.x - m.x, o.y - m.y, o.z - m.z);
    return d <= NEAR_RANGE ? 0 : d <= FAR_RANGE ? MID_GAP : FAR_GAP;
  }

  /** Send a player the events waiting for them. */
  private flush(o: Member, now = Date.now()): void {
    if (!o.events.length) return;
    this.put(o.ws, `{"t":"b","d":[${o.eventsAt.map((at) => Math.max(0, now - at)).join()}],"m":[${o.events.join()}]}`);
    o.events.length = o.eventsAt.length = 0;
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    await this.leave(ws);
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.leave(ws);
  }

  private async leave(ws: WebSocket): Promise<void> {
    this.rates.delete(ws);
    const me = this.members.get(ws)?.pilot;
    this.members.delete(ws);
    // Ids are used again: whoever gets this one next starts afresh.
    if (me) for (const o of this.members.values()) o.seen.delete(me.id);
    if (me?.ready) this.broadcast(ws, { t: 'leave', id: me.id });
    const left = this.ctx.getWebSockets().filter((o) => o !== ws && o.readyState === WebSocket.OPEN);
    if (me?.ready) await this.report(ws, me.room);
    if (left.length === 0) {
      // Last one out: the next flight in this world starts fresh.
      this.parts.clear();
      this.cmps.clear();
      await this.ctx.storage.deleteAll();
    }
  }

  /** Keep the lobby's entry for this room fresh while anyone is here. */
  async alarm(): Promise<void> {
    if (await this.report()) await this.ctx.storage.setAlarm(Date.now() + LOBBY_REFRESH);
  }

  /**
   * Tell the lobby who is in this room (nobody: it drops off the list). `leaving` is a socket
   * on its way out, not counted. Returns how many pilots are here.
   */
  private async report(leaving?: WebSocket, room = ''): Promise<number> {
    const names: string[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const p = this.members.get(ws)?.pilot;
      if (!p || ws === leaving || ws.readyState !== WebSocket.OPEN) continue;
      room ||= p.room;
      if (p.ready) names.push(p.name);
    }
    if (!room) return names.length;
    try {
      await lobbyOf(this.env).report(room, names);
    } catch {
      // The list is a convenience: flying together does not depend on it.
    }
    return names.length;
  }

  /** The compound fell less than WRECK_MEMORY seconds ago. */
  private isDown(id: string): boolean {
    const at = this.cmps.get(id);
    return at !== undefined && Date.now() - at < WRECK_MEMORY * 1000;
  }

  /** Drop compounds that have been rebuilt since they fell. */
  private async forgetRebuilt(): Promise<void> {
    const now = Date.now();
    let changed = false;
    for (const [id, at] of this.cmps) {
      if (now - at >= WRECK_MEMORY * 1000) {
        this.cmps.delete(id);
        changed = true;
      }
    }
    if (changed) await this.ctx.storage.put('cmps', [...this.cmps]);
  }

  private enrol(ws: WebSocket, pilot: Pilot): void {
    this.members.set(ws, { ws, pilot, pose: null, at: 0, count: 0, x: 0, y: 0, z: 0, inMenu: false, state: -1, seen: new Map(), chat: new ChatAllowance(), events: [], eventsAt: [] });
  }

  /** What was kept with the socket, for a room that slept. */
  private saved(ws: WebSocket): Pilot | null {
    try {
      const p = ws.deserializeAttachment() as Pilot | null;
      return p ? { ...p, v: p.v ?? 1 } : null;
    } catch {
      return null;
    }
  }

  private put(ws: WebSocket, data: string | Uint8Array): void {
    try {
      ws.send(data);
    } catch {
      // The socket closed under us; its close handler tidies up.
    }
  }

  private send(ws: WebSocket, msg: ServerMsg): void {
    this.put(ws, JSON.stringify(msg));
  }

  /** To everyone else at once, after whatever is already waiting for them. */
  private broadcast(from: WebSocket, msg: ServerMsg): void {
    const text = JSON.stringify(msg);
    for (const o of this.members.values()) {
      if (o.ws === from || !o.pilot.ready) continue;
      this.flush(o);
      this.put(o.ws, text);
    }
  }
}

/**
 * The list of occupied rooms, one object for the whole relay. Each entry is the room's last
 * report; a room that stops reporting (it should not, but a crash could) ages out.
 */
export class Lobby extends DurableObject<Env> {
  async report(room: string, names: string[]): Promise<void> {
    room = cleanRoom(room);
    if (!room) return;
    if (names.length) await this.ctx.storage.put(room, { names: names.slice(0, ROOM_LIMIT).map(cleanName), at: Date.now() });
    else await this.ctx.storage.delete(room);
  }

  async list(): Promise<LobbyInfo[]> {
    const now = Date.now();
    const out: LobbyInfo[] = [];
    const stale: string[] = [];
    for (const [room, v] of await this.ctx.storage.list<{ names: string[]; at: number }>({ limit: 1000 })) {
      if (!v || now - v.at > LOBBY_STALE * 1000) stale.push(room);
      else out.push({ room, pilots: v.names.length, names: v.names });
    }
    for (let i = 0; i < stale.length; i += 128) await this.ctx.storage.delete(stale.slice(i, i + 128));
    out.sort((a, b) => b.pilots - a.pilots || a.room.localeCompare(b.room));
    return out.slice(0, LOBBY_MAX);
  }
}
