// The Go node writes testdata/vectors.json; both sides must produce the same bytes.
import { describe, expect, it } from 'vitest';
import * as c from './codec';
import { ownerClaimSeed, ownerEmailHash, signOwnerClaim } from './owner';

type Fields = Record<string, string | number | boolean>;
interface Vectors {
  chainId: string; keys: { address: string; addressBytes: string; pubkey: string; seed: string }[]; invalidAddresses: string[];
  txs: { name: string; type: number; seed: string; nonce: number; fields: Fields; payload: string; raw: string; txHash: string }[];
  auth: { challenge: string; pubkey: string; seed: string; sig: string };
  roomView: { roomSeed: string; table: number; challenge: string; sig: string };
  cardCommitments: { card: number; commitment: string; hand: number; index: number; salt: string; table: number }[];
}
const v = Object.values(import.meta.glob<Vectors>('../../../testdata/vectors.json', { eager: true, import: 'default' }))[0]!;

const n = (x: unknown): number => Number(x);
const b = (x: unknown): bigint => BigInt(x as string);
const build: Record<string, (f: Fields, seed: string) => c.Payload> = {
  Transfer: (f) => c.payloads.transfer(String(f.to), b(f.amount)),
  SetName: (f) => c.payloads.setName(String(f.name)),
  Faucet: () => c.payloads.faucet(),
  ClaimOwner: (f, seed) => {
    expect(ownerEmailHash(String(f.email))).toBe(f.emailHash);
    return c.payloads.claimOwner(signOwnerClaim(ownerClaimSeed(String(f.email), String(f.code)), v.chainId, c.addressOf(c.fromHex(seed))));
  },
  CreateTable: (f) => c.payloads.createTable({ name: String(f.name), smallBlind: b(f.smallBlind), bigBlind: b(f.bigBlind), maxSeats: n(f.maxSeats), minBuyIn: b(f.minBuyIn), maxBuyIn: b(f.maxBuyIn), turnMs: n(f.turnMs), room: f.roomKey ? { key: String(f.roomKey), salt: String(f.roomSalt) } : null }),
  JoinTable: (f, seed) => c.payloads.joinTable(n(f.table), n(f.seat), b(f.buyIn), f.roomSeed ? c.signRoomJoin(c.fromHex(String(f.roomSeed)), v.chainId, n(f.table), c.addressOf(c.fromHex(seed))) : null),
  LeaveTable: (f) => c.payloads.leaveTable(n(f.tableId ?? f.table)),
  Action: (f) => c.payloads.action(n(f.tableId ?? f.table), n(f.handNo ?? f.hand), n(f.seq), (['fold', 'check', 'call', 'raise'] as const)[n(f.kind)]!, b(f.amount)),
  SetSitOut: (f) => c.payloads.sitOut(n(f.tableId ?? f.table), !!n(f.sitOut ?? f.out ?? f.value)),
  TopUp: (f) => c.payloads.topUp(n(f.tableId ?? f.table), b(f.amount)),
};

describe('vectors shared with the node', () => {
  it.each(v.keys)('address $address', (k) => {
    const seed = c.fromHex(k.seed);
    expect(c.toHex(c.publicKey(seed))).toBe(k.pubkey);
    expect(c.addressOf(seed)).toBe(k.address);
    expect(c.toHex(c.decodeAddress(k.address))).toBe(k.addressBytes);
  });
  it('rejects every invalid address', () => { for (const a of v.invalidAddresses) expect(c.isAddress(a), a).toBe(false); });
  const mine = v.txs.filter((t) => t.type < 32); // 32+ are sent by the dealer only
  it('covers every player transaction', () => expect(new Set(mine.map((t) => t.type))).toEqual(new Set(Object.values(c.TxType))));
  it.each(mine)('$name nonce $nonce', (t) => {
    const p = build[t.name]!(t.fields, t.seed);
    expect(p.type).toBe(t.type);
    expect(c.toHex(p.data)).toBe(t.payload);
    const tx = c.signTx(c.fromHex(t.seed), v.chainId, t.nonce, p);
    expect(tx.raw).toBe(t.raw);
    expect(tx.hash).toBe(t.txHash);
  });
  it('signs the login challenge', () => {
    expect(c.signAuth(c.fromHex(v.auth.seed), v.chainId, v.auth.challenge)).toEqual({ pubkey: v.auth.pubkey, sig: v.auth.sig });
  });
  it('signs to watch a private room', () => {
    const r = v.roomView;
    expect(c.signRoomView(c.fromHex(r.roomSeed), v.chainId, r.table, r.challenge)).toBe(r.sig);
  });
  it('hashes card commitments', () => {
    for (const x of v.cardCommitments) expect(c.cardCommitment(x.table, x.hand, x.index, x.card, x.salt)).toBe(x.commitment);
  });
});
