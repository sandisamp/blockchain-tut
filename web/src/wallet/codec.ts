// Binary encoding, addresses and signatures. Must match docs/PROTOCOL.md byte for byte.
import * as ed from '@noble/ed25519';
import { sha256, sha512 } from '@noble/hashes/sha2.js';

ed.hashes.sha512 = sha512;

const utf8 = new TextEncoder();
const U64_MAX = (1n << 64n) - 1n;

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export function fromHex(s: string): Uint8Array {
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) throw new Error('invalid hex');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export class Writer {
  private parts: Uint8Array[] = [];
  raw(b: Uint8Array): this { this.parts.push(b); return this; }
  private int(v: bigint, size: number): this {
    if (v < 0n || v >= 1n << BigInt(size * 8)) throw new RangeError(`value out of range for u${size * 8}`);
    const b = new Uint8Array(size);
    for (let i = size - 1; i >= 0; i--) { b[i] = Number(v & 255n); v >>= 8n; }
    return this.raw(b);
  }
  u8(v: number): this { return this.int(BigInt(v), 1); }
  u32(v: number): this { return this.int(BigInt(v), 4); }
  u64(v: number | bigint): this {
    if (typeof v === 'number' && !Number.isSafeInteger(v)) throw new RangeError('unsafe integer');
    return this.int(BigInt(v), 8);
  }
  bytes(b: Uint8Array): this { return this.u32(b.length).raw(b); }
  str(s: string): this { return this.bytes(utf8.encode(s)); }
  done(): Uint8Array { return concat(...this.parts); }
}

export const tagged = (tag: string, ...parts: Uint8Array[]): Uint8Array => sha256(concat(utf8.encode(tag), ...parts));

// ---- identity ----
export const publicKey = (seed: Uint8Array): Uint8Array => ed.getPublicKey(seed);
export const addressBytes = (pubkey: Uint8Array): Uint8Array => tagged('p2pchip/addr/v1', pubkey).slice(0, 20);

export function encodeAddress(addr: Uint8Array): string {
  if (addr.length !== 20) throw new Error('address must be 20 bytes');
  return 'p2p' + toHex(concat(addr, tagged('p2pchip/addrsum/v1', addr).slice(0, 4)));
}

export function decodeAddress(text: string): Uint8Array {
  if (!/^p2p[0-9a-f]{48}$/.test(text)) throw new Error('That is not a p2pCHIP address');
  const raw = fromHex(text.slice(3));
  const addr = raw.slice(0, 20);
  if (encodeAddress(addr) !== text) throw new Error('Address checksum does not match');
  return addr;
}

export const isAddress = (text: string): boolean => { try { decodeAddress(text); return true; } catch { return false; } };
export const addressOf = (seed: Uint8Array): string => encodeAddress(addressBytes(publicKey(seed)));

// ---- recovery key: hex(seed || checksum[4]) ----
const seedSum = (seed: Uint8Array): Uint8Array => tagged('p2pchip/seedsum/v1', seed).slice(0, 4);
export const encodeRecoveryKey = (seed: Uint8Array): string => toHex(concat(seed, seedSum(seed)));

export function decodeRecoveryKey(text: string): Uint8Array {
  const clean = text.replace(/[\s-]/g, '').toLowerCase();
  if (!/^[0-9a-f]*$/.test(clean)) throw new Error('A recovery key only contains 0-9 and a-f');
  if (clean.length !== 72) throw new Error(`A recovery key has 72 characters; this has ${clean.length}`);
  const raw = fromHex(clean);
  const seed = raw.slice(0, 32);
  if (toHex(seedSum(seed)) !== toHex(raw.slice(32))) throw new Error('This recovery key has a typo in it');
  return seed;
}

// ---- transactions ----
export const TxType = { Transfer: 1, SetName: 2, Faucet: 3, CreateTable: 4, JoinTable: 5, LeaveTable: 6, Action: 7, SetSitOut: 8, TopUp: 9, ClaimOwner: 10 } as const;
export type TxTypeId = (typeof TxType)[keyof typeof TxType];
export const ActionKind = { fold: 0, check: 1, call: 2, raise: 3 } as const;
export type ActionName = keyof typeof ActionKind;

export interface CreateTableParams { name: string; smallBlind: bigint; bigBlind: bigint; maxSeats: number; minBuyIn: bigint; maxBuyIn: bigint; turnMs: number; room?: { key: string; salt: string } | null }
export interface Payload { type: TxTypeId; data: Uint8Array }

export const payloads = {
  transfer: (to: string, amount: bigint): Payload => ({ type: TxType.Transfer, data: new Writer().raw(decodeAddress(to)).u64(amount).done() }),
  setName: (name: string): Payload => ({ type: TxType.SetName, data: new Writer().str(name).done() }),
  claimOwner: (proof: Uint8Array): Payload => ({ type: TxType.ClaimOwner, data: proof }),
  faucet: (): Payload => ({ type: TxType.Faucet, data: new Uint8Array() }),
  createTable: (p: CreateTableParams): Payload => {
    const w = new Writer().str(p.name).u64(p.smallBlind).u64(p.bigBlind).u8(p.maxSeats).u64(p.minBuyIn).u64(p.maxBuyIn).u32(p.turnMs).u8(p.room ? 1 : 0);
    if (p.room) w.raw(fromHex(p.room.key)).raw(fromHex(p.room.salt));
    return { type: TxType.CreateTable, data: w.done() };
  },
  joinTable: (id: number, seat: number, buyIn: bigint, proof: Uint8Array | null = null): Payload => {
    const w = new Writer().u64(id).u8(seat).u64(buyIn).u8(proof ? 1 : 0);
    if (proof) w.raw(proof);
    return { type: TxType.JoinTable, data: w.done() };
  },
  leaveTable: (id: number): Payload => ({ type: TxType.LeaveTable, data: new Writer().u64(id).done() }),
  action: (id: number, handNo: number, seq: number, kind: ActionName, amount: bigint): Payload => ({
    type: TxType.Action, data: new Writer().u64(id).u64(handNo).u32(seq).u8(ActionKind[kind]).u64(amount).done(),
  }),
  sitOut: (id: number, out: boolean): Payload => ({ type: TxType.SetSitOut, data: new Writer().u64(id).u8(out ? 1 : 0).done() }),
  topUp: (id: number, amount: bigint): Payload => ({ type: TxType.TopUp, data: new Writer().u64(id).u64(amount).done() }),
};

export interface SignedTx { raw: string; hash: string; nonce: number }

export function signTx(seed: Uint8Array, chainId: string, nonce: number, p: Payload): SignedTx {
  const body = new Writer().str(chainId).raw(publicKey(seed)).u64(nonce).u8(p.type).bytes(p.data).done();
  const raw = concat(body, ed.sign(tagged('p2pchip/tx/v1', body), seed));
  return { raw: toHex(raw), hash: toHex(sha256(raw)), nonce };
}

export function signAuth(seed: Uint8Array, chainId: string, challengeHex: string): { pubkey: string; sig: string } {
  const digest = tagged('p2pchip/auth/v1', new Writer().str(chainId).raw(fromHex(challengeHex)).done());
  return { pubkey: toHex(publicKey(seed)), sig: toHex(ed.sign(digest, seed)) };
}

// ---- private rooms ----
/** Lets one address, and nobody else, sit down at one table. */
export const signRoomJoin = (roomSeed: Uint8Array, chainId: string, tableId: number, address: string): Uint8Array =>
  ed.sign(tagged('p2pchip/roomjoin/v1', new Writer().str(chainId).u64(tableId).raw(decodeAddress(address)).done()), roomSeed);
/** Opens one table to one connection. */
export const signRoomView = (roomSeed: Uint8Array, chainId: string, tableId: number, challengeHex: string): string =>
  toHex(ed.sign(tagged('p2pchip/roomview/v1', new Writer().str(chainId).u64(tableId).raw(fromHex(challengeHex)).done()), roomSeed));

// ---- card commitments ----
export function cardCommitment(tableId: number, handNo: number, index: number, card: number, saltHex: string): string {
  return toHex(tagged('p2pchip/card/v1', new Writer().u64(tableId).u64(handNo).u8(index).u8(card).raw(fromHex(saltHex)).done()));
}

export { U64_MAX };
