import type { Account, Table } from '../types';
import type { RoomRecord, RoomSummary } from '../ui/roomLog';
import { signAuth, signRoomView } from '../wallet/codec';

export interface BlockMsg { t: 'block'; height: number; hash: string; txCount: number; timestampMs: number; clockMs: number }
export interface HoleMsg { t: 'hole'; table: number; handNo: number; seat: number; cards: [number, number]; salts: [string, string]; indexes: [number, number] }
export interface HistoryMsg { t: 'history'; table: number; denied?: boolean; from: number; total: number; lines: RoomRecord[] }
export type ServerMsg =
  | { t: 'hello'; chainId: string; challenge: string } | BlockMsg | { t: 'table'; table: Table } | { t: 'account'; account: Account }
  | { t: 'rooms'; rooms: RoomSummary[] } | HistoryMsg
  | HoleMsg | { t: 'locked'; table: number } | { t: 'authed'; address: string } | { t: 'error'; error: string };

export type ConnState = 'connecting' | 'open' | 'lost';
export interface SocketHandlers { message(m: ServerMsg): void; state(s: ConnState): void }

// The chain makes a block at least every 5 s, so silence longer than this means the link is dead.
const STALE_MS = 13_000;

export class NodeSocket {
  private ws: WebSocket | null = null;
  private url: string;
  private on: SocketHandlers;
  private seed: Uint8Array | null = null;
  private address: string | null = null;
  private table: number | null = null;
  private room: Uint8Array | null = null;
  private hello: { chainId: string; challenge: string } | null = null;
  private authSent = false;
  private attempts = 0;
  private lastSeen = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private beat: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(url: string, on: SocketHandlers) { this.url = url; this.on = on; }

  start(): void {
    this.closed = false;
    this.beat ??= setInterval(() => { if (this.ws?.readyState === WebSocket.OPEN && Date.now() - this.lastSeen > STALE_MS) this.drop(); }, 1000);
    window.addEventListener('online', this.kick);
    document.addEventListener('visibilitychange', this.kick);
    this.open();
  }
  stop(): void {
    this.closed = true;
    clearTimeout(this.retry); clearInterval(this.beat); this.beat = undefined;
    window.removeEventListener('online', this.kick);
    document.removeEventListener('visibilitychange', this.kick);
    const ws = this.ws; this.ws = null; ws?.close();
  }

  identify(seed: Uint8Array | null, address: string | null): void {
    const had = this.seed !== null;
    this.seed = seed; this.address = address;
    // A connection stays authorised for its lifetime, so locking needs a fresh one.
    if (!seed && had) { this.drop(); return; }
    this.introduce();
  }
  /** roomSeed opens a private table; it stays here and only signs this connection's challenge. */
  subscribe(table: number | null, roomSeed: Uint8Array | null = null): void {
    if (this.table === table) return;
    this.table = table; this.room = roomSeed;
    if (table === null) this.send({ t: 'unsub' }); else this.sub();
  }
  askRooms(): void { this.send({ t: 'rooms' }); }
  askHistory(table: number, roomSeed: Uint8Array | null, part: { after?: number; before?: number }): void {
    if (this.hello) this.send({ t: 'history', table, ...part, ...(roomSeed ? { room: signRoomView(roomSeed, this.hello.chainId, table, this.hello.challenge) } : {}) });
  }
  private sub(): void {
    if (this.table === null || !this.hello) return;
    this.send({ t: 'sub', table: this.table, ...(this.room ? { room: signRoomView(this.room, this.hello.chainId, this.table, this.hello.challenge) } : {}) });
  }

  private kick = (): void => {
    if (this.closed || document.visibilityState === 'hidden') return;
    if (!this.ws) { clearTimeout(this.retry); this.attempts = 0; this.open(); }
  };

  private send(m: object): void { if (this.hello && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }

  private introduce(): void {
    if (!this.hello) return;
    if (this.address) this.send({ t: 'watch', address: this.address });
    if (this.seed && !this.authSent) {
      this.authSent = true;
      this.send({ t: 'auth', ...signAuth(this.seed, this.hello.chainId, this.hello.challenge) });
    }
  }

  private open(): void {
    if (this.closed || this.ws) return;
    if (this.attempts === 0) this.on.state('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws; this.hello = null; this.authSent = false; this.lastSeen = Date.now();
    const giveUp = setTimeout(() => { if (ws === this.ws && !this.hello) this.drop(); }, 8000);
    ws.onmessage = (ev) => {
      if (ws !== this.ws || typeof ev.data !== 'string') return;
      this.lastSeen = Date.now();
      let m: ServerMsg;
      try { m = JSON.parse(ev.data) as ServerMsg; } catch { return; }
      if (m.t === 'hello') {
        clearTimeout(giveUp);
        this.hello = m; this.attempts = 0;
        this.on.state('open');
        this.on.message(m);
        this.introduce();
        this.sub();
        return;
      }
      this.on.message(m);
    };
    ws.onclose = () => { clearTimeout(giveUp); if (ws === this.ws) this.drop(); };
  }

  private drop(): void {
    const ws = this.ws; this.ws = null; this.hello = null;
    if (ws) { ws.onclose = null; ws.onmessage = null; ws.close(); }
    if (this.closed) return;
    this.on.state('lost');
    const wait = Math.min(10_000, 400 * 2 ** this.attempts++) * (0.7 + Math.random() * 0.6);
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.open(), wait);
  }
}
