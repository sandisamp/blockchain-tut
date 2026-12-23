import { describe, expect, it } from 'vitest';
import { payloads } from '../wallet/codec';
import { ApiError, NetworkError } from './api';
import { chainNow, syncClock } from './clock';
import { TxDropped, TxQueue, type TxTransport } from './txqueue';

const seed = new Uint8Array(32).fill(7);
// nonce sits after str(chainId) || pubkey[32]
const nonceOf = (raw: string, chain = 'c') => Number(BigInt('0x' + raw.slice((4 + chain.length + 32) * 2, (4 + chain.length + 40) * 2)));

function node(over: Partial<TxTransport> = {}) {
  const seen: number[] = [];
  const net: TxTransport = {
    nextNonce: async () => 5,
    submit: async (raw) => { seen.push(nonceOf(raw)); return { hash: '' }; },
    find: async () => ({ height: 1 }),
    ...over,
  };
  return { net, seen };
}

describe('TxQueue', () => {
  it('gives parallel sends consecutive nonces', async () => {
    const { net, seen } = node();
    const q = new TxQueue(seed, 'c', net);
    await Promise.all([q.send(payloads.faucet()), q.send(payloads.setName('abc')), q.send(payloads.faucet())]);
    expect(seen).toEqual([5, 6, 7]);
  });
  it('refreshes after a nonce mismatch', async () => {
    let chain = 5; const seen: number[] = [];
    const { net } = node({ nextNonce: async () => chain, submit: async (raw) => { const n = nonceOf(raw); seen.push(n); if (n === 5) { chain = 9; throw new ApiError(400, 'bad nonce'); } return { hash: '' }; } });
    await new TxQueue(seed, 'c', net).send(payloads.faucet());
    expect(seen).toEqual([5, 9]);
  });
  it('repeats the same bytes after a lost answer', async () => {
    const raws: string[] = [];
    const { net } = node({ submit: async (raw) => { raws.push(raw); if (raws.length === 1) throw new NetworkError(); throw new ApiError(400, 'nonce too low'); } });
    await new TxQueue(seed, 'c', net).send(payloads.faucet());
    expect(raws).toHaveLength(2);
    expect(raws[0]).toBe(raws[1]);
  });
  it('a rejected transaction does not block the next one', async () => {
    let first = true;
    const { net, seen } = node();
    const submit = net.submit;
    net.submit = async (raw) => { if (first) { first = false; throw new ApiError(400, 'insufficient balance'); } return submit(raw); };
    const q = new TxQueue(seed, 'c', net);
    await expect(q.send(payloads.faucet())).rejects.toThrow('insufficient');
    await q.send(payloads.faucet());
    expect(seen).toEqual([5]);
  });
  it('reports a dropped transaction', async () => {
    const { net } = node({ find: async () => null });
    await expect(new TxQueue(seed, 'c', net, 10).send(payloads.faucet())).rejects.toBeInstanceOf(TxDropped);
  });
});

it('chain clock runs between messages but never more than 5 s ahead', () => {
  syncClock(1000, 50);
  expect(chainNow(250)).toBe(1200);
  expect(chainNow(99_999)).toBe(6000);
});
