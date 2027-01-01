// One transaction at a time leaves this queue, so nonces never race each other.
import { signTx, type Payload, type SignedTx } from '../wallet/codec';
import { ApiError, NetworkError } from './api';

export interface TxTransport {
  nextNonce(): Promise<number>;
  submit(raw: string): Promise<{ hash: string }>;
  find(hash: string): Promise<{ height: number } | null>;
}
export class TxDropped extends Error { constructor() { super('The chain did not include this transaction. Nothing was spent.'); } }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class TxQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private nonce: number | null = null;
  private wakers = new Set<() => void>();
  private seed: Uint8Array;
  private chainId: string;
  private net: TxTransport;
  private confirmMs: number;

  constructor(seed: Uint8Array, chainId: string, net: TxTransport, confirmMs = 20_000) {
    this.seed = seed; this.chainId = chainId; this.net = net; this.confirmMs = confirmMs;
  }

  /** Call when a block arrives: pending confirmations check right away. */
  onBlock(): void { for (const w of this.wakers) w(); }

  /** Resolves once the transaction is in a block. `accepted` fires when the node takes it. */
  async send(p: Payload, accepted?: (tx: SignedTx) => void): Promise<{ hash: string; height: number }> {
    const job = this.tail.then(() => this.submit(p));
    this.tail = job.catch(() => undefined);
    const tx = await job;
    accepted?.(tx);
    return this.confirm(tx);
  }

  private async submit(p: Payload): Promise<SignedTx> {
    for (let attempt = 0; ; attempt++) {
      if (this.nonce === null) this.nonce = await this.net.nextNonce();
      const tx = signTx(this.seed, this.chainId, this.nonce, p);
      try {
        await this.push(tx);
        this.nonce = tx.nonce + 1;
        return tx;
      } catch (e) {
        this.nonce = null; // whatever happened, ask the node before signing again
        if (e instanceof ApiError && /nonce/i.test(e.message) && attempt < 2) continue;
        throw e;
      }
    }
  }

  // The same signed bytes are safe to repeat: a nonce can only be used once.
  private async push(tx: SignedTx): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try { await this.net.submit(tx.raw); return; } catch (e) {
        if (e instanceof ApiError && attempt > 0) {
          // An earlier copy may have arrived although its answer did not.
          if (/already|known|duplicate/i.test(e.message)) return;
          if (/nonce/i.test(e.message) && (await this.net.find(tx.hash))) return;
        }
        if (!(e instanceof NetworkError) || attempt >= 3) throw e;
        await sleep(300 * 2 ** attempt);
      }
    }
  }

  private async confirm(tx: SignedTx): Promise<{ hash: string; height: number }> {
    const end = Date.now() + this.confirmMs;
    for (;;) {
      const found = await this.net.find(tx.hash).catch(() => null);
      if (found) return { hash: tx.hash, height: found.height };
      if (Date.now() > end) { this.nonce = null; throw new TxDropped(); }
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(t); this.wakers.delete(done); resolve(); };
        const t = setTimeout(done, 700);
        this.wakers.add(done);
      });
    }
  }
}
