import type { Account, Table, TableSummary } from '../types';

export interface ChainStatus {
  chainId: string; height: number; clockMs: number; timestampMs: number; supply: string; genesisSupply: string; minted: string;
  /** "" until the owner has claimed the game */ owner: string; ownerKey: string; ownerEmailHash: string;
  faucetRemaining: string; proposer: string; dealer: string; peers: unknown; readOnly: boolean; stateRoot?: string; syncError?: string;
}
export interface BlockTx { hash: string; type: number; typeName: string; from: string; fromName: string; summary: string }
export interface BlockInfo { height: number; hash: string; prevHash: string; timestampMs: number; proposer: string; stateRoot: string; txs: BlockTx[] | null }

/** The node answered and said no. */
export class ApiError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
/** No usable answer: offline, timeout, bad gateway. The request may or may not have arrived. */
export class NetworkError extends Error { constructor() { super('The node is not responding'); } }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response; let body: unknown;
  try {
    res = await fetch(path, { ...init, signal: AbortSignal.timeout(8000) });
    if (res.status >= 500) throw new NetworkError();
    body = await res.json().catch(() => { if (res.ok) throw new NetworkError(); return null; });
  } catch { throw new NetworkError(); }
  if (!res.ok) {
    const msg = body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : `HTTP ${res.status}`;
    throw new ApiError(res.status, msg);
  }
  return body as T;
}

export const blankAccount = (address: string): Account => ({ address, name: '', balance: '0', escrow: '0', nonce: 0, nextNonce: 0, faucetReadyAtMs: 0 });
const orNull = async <T>(p: Promise<T>): Promise<T | null> => {
  try { return await p; } catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; }
};

export const api = {
  status: () => request<ChainStatus>('/api/status'),
  account: async (address: string) => (await orNull(request<Account>(`/api/account/${encodeURIComponent(address)}`))) ?? blankAccount(address),
  byName: (name: string) => orNull(request<Account>(`/api/name/${encodeURIComponent(name)}`)),
  tables: async () => (await request<{ tables: TableSummary[] | null }>('/api/tables')).tables ?? [],
  table: (id: number) => orNull(request<Table>(`/api/table/${id}`)),
  submit: (raw: string) => request<{ hash: string }>('/api/tx', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ raw }) }),
  tx: (hash: string) => orNull(request<{ hash: string; height: number; index: number }>(`/api/tx/${hash}`)),
  blocks: async (limit: number, from?: number) => (await request<{ blocks: BlockInfo[] | null }>(`/api/blocks?limit=${limit}${from === undefined ? '' : `&from=${from}`}`)).blocks ?? [],
  players: async () => (await request<{ accounts: Account[] | null }>('/api/players')).accounts ?? [],
  richlist: async () => (await request<{ accounts: Account[] | null }>('/api/richlist')).accounts ?? [],
};
