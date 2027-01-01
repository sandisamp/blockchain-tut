// The controller: turns user intent into transactions and server messages into state.
import type { Table, TableSummary } from '../types';
import { api, ApiError, blankAccount, NetworkError } from '../net/api';
import { syncClock } from '../net/clock';
import { NodeSocket, type HoleMsg, type ServerMsg } from '../net/socket';
import { TxDropped, TxQueue } from '../net/txqueue';
import { addressOf, cardCommitment, payloads, signRoomJoin, type ActionName, type CreateTableParams, type Payload } from '../wallet/codec';
import { opensOwner, ownerClaimSeed, ownerEmailHash, signOwnerClaim } from '../wallet/owner';
import * as vaults from '../wallet/vault';
import { forgetRooms, makeRoom, openRoom, readInvite, roomSeed } from '../wallet/room';
import { isCard } from './cards';
import { big, chips, clampBig, clean } from './format';
import { advanceLog } from './handLog';
import type { RoomPage, RoomSummary } from './roomLog';
import { actionKey, get, inLiveHand, mySeatAt, set, toast } from './store';

let seed: Uint8Array | null = null;
let queue: TxQueue | null = null;
let chainId = '';
let ownerClaim: Uint8Array | null = null; // claim key of an owner who is just signing up
let socket: NodeSocket;
let boardBusyUntil = 0;
let revealTimer: ReturnType<typeof setTimeout> | undefined;

// ---- errors ----
const FRIENDLY: [RegExp, string][] = [
  [/room password/i, 'That room password is not right.'],
  [/insufficient|not enough|balance/i, 'Not enough p2pCHIP for that.'],
  [/name.*(taken|exists|in use|used)|(taken|exists).*name/i, 'That name is already taken.'],
  [/seat.*(taken|occupied)|occupied/i, 'Someone just took that seat.'],
  [/table.*full|no free seat/i, 'That table is full.'],
  [/already.*(seated|joined|table)/i, 'You already have a seat there.'],
  [/not.*(your turn|this seat)|acts now|stale|wrong (seq|hand)|seq/i, 'The hand moved on before that arrived.'],
  [/nonce/i, 'Another transaction from this account got there first. Try again.'],
];
export function explain(e: unknown): string {
  if (e instanceof NetworkError || e instanceof TxDropped || !(e instanceof ApiError)) return e instanceof Error ? e.message : 'Something went wrong.';
  const known = FRIENDLY.find(([re]) => re.test(e.message));
  if (known) return known[1];
  const msg = clean(e.message, 160).replace(/^(\w+: )+/, '');
  return msg.charAt(0).toUpperCase() + msg.slice(1);
}

async function send(p: Payload): Promise<void> {
  if (!queue) throw new Error('Still connecting to the chain. Try again in a moment.');
  await queue.send(p);
}
/** Sends, reports failure as a toast, and says whether it landed. */
async function attempt(p: Payload, ok?: string): Promise<boolean> {
  try { await send(p); if (ok) toast(ok, 'good'); return true; } catch (e) { toast(explain(e), 'bad'); return false; }
}

// ---- refreshers ----
const throttle = (fn: () => Promise<void>, ms: number) => {
  let last = 0, timer: ReturnType<typeof setTimeout> | undefined;
  return (now = false) => {
    clearTimeout(timer);
    const wait = now ? 0 : Math.max(0, last + ms - Date.now());
    timer = setTimeout(() => { last = Date.now(); fn().catch(() => undefined); }, wait);
  };
};
export const refreshTables = throttle(async () => {
  const tables = await api.tables();
  set({ tables });
  void acceptInvite();
  // The list does not say who sits where, so look only when this account has chips in play.
  const s = get();
  const me = s.vault?.address;
  if (s.session !== 'open' || !me || big(s.account?.escrow) === 0n) { set({ mySeats: [] }); return; }
  const mine = await Promise.all(tables.filter((t) => t.seated > 0).slice(0, 40).map((t) => api.table(t.id).catch(() => null)));
  set({ mySeats: mine.filter((t): t is Table => !!mySeatAt(t, me)).map((t) => t.id) });
}, 2000);
export const refreshStatus = throttle(async () => { const status = await api.status(); syncClock(status.clockMs);
  const opened = get().status?.owner === '' && !!status.owner; // starting chips have just become available
  set({ status });
  if (opened && !get().settingUp) void joinChain();
}, 2000);
export const refreshBlocks = throttle(async () => {
  const fresh = await api.blocks(get().blocks.length ? 20 : 60);
  set((s) => {
    const low = fresh.at(-1)?.height ?? 0;
    const older = s.blocks.filter((b) => b.height < low);
    // Stay contiguous: after a gap, start over from what the node just sent.
    return { blocks: (older[0] && older[0].height !== low - 1 ? fresh : [...fresh, ...older]).slice(0, 240) };
  });
}, 900);

// ---- server messages ----
function onTable(t: Table): void {
  const s = get();
  if (t.id !== s.tableId || !Array.isArray(t.seats)) return;
  syncClock(t.clockMs);
  const prev = s.table;
  const h = t.hand;
  const sameHand = !!h && prev?.hand?.handNo === h.handNo;
  const me = mySeatAt(t, s.vault?.address);
  const now = performance.now();

  if (h) {
    if (!sameHand) boardBusyUntil = 0;
    const fresh = prev ? h.board.length - (sameHand ? prev.hand!.board.length : 0) : 0;
    if (fresh > 0) boardBusyUntil = Math.max(now, boardBusyUntil) + 350 + fresh * 420;
    if (h.phase === 'complete' && s.revealed !== h.handNo) {
      const wait = prev ? Math.max(0, boardBusyUntil - now) + (Object.keys(h.shown).length ? 1100 : 350) : 0;
      clearTimeout(revealTimer);
      revealTimer = setTimeout(() => { if (get().tableId === t.id) set({ revealed: h.handNo }); }, Math.min(wait, 4000));
    }
  }
  const gone = !me && s.leaving;
  const had = me ? null : mySeatAt(prev, s.vault?.address);
  set({
    table: t, log: advanceLog(s.log, prev, t), joining: s.joining && !me,
    ...(sameHand ? {} : { pre: null, revealed: -1 }),
  });
  if (gone) {
    const stack = big(mySeatAt(prev, s.vault?.address)?.stack);
    exitTable();
    toast(stack > 0n ? `${chips(stack)} p2pCHIP is back in your wallet.` : 'You left the table.', 'good');
    return;
  }
  if (had) { // stood up, ran out of chips, or was away: the seat is open again and I am a spectator
    const stack = big(had.stack);
    set((x) => ({ hole: null, pre: null, dialog: x.dialog?.kind === 'topup' || x.dialog?.kind === 'leave' ? null : x.dialog }));
    toast(stack > 0n ? `You gave up your seat. ${chips(stack)} p2pCHIP is back in your wallet.` : 'You ran out of chips, so your seat is open. You can keep watching.', stack > 0n ? 'good' : 'info');
  }
  runPreAction(t, me?.seat);
}

function runPreAction(t: Table, seat: number | undefined): void {
  const { pre } = get();
  const legal = t.hand?.legal;
  if (!pre || seat === undefined || !legal || t.hand?.toAct !== seat || t.hand.phase !== 'betting') return;
  set({ pre: null });
  const key = actionKey(t);
  const kind: ActionName = legal.canCheck ? 'check' : pre === 'callAny' ? 'call' : 'fold';
  // A short beat, so the table sees the turn arrive.
  setTimeout(() => { const cur = get().table; if (cur && actionKey(cur) === key) void act(kind); }, 450);
}

function onMessage(m: ServerMsg): void {
  switch (m.t) {
    case 'hello':
      if (chainId && m.chainId !== chainId) { queue = null; set({ account: null, blocks: [], tables: null, log: [] }); }
      chainId = m.chainId;
      set({ authed: false });
      if (seed && !queue) void joinChain();
      refreshStatus(true); refreshTables(true);
      break;
    case 'block':
      syncClock(m.clockMs);
      queue?.onBlock();
      if (get().drawer === 'explorer') { refreshBlocks(); refreshStatus(); }
      if (get().tableId === null) { refreshTables(); refreshStatus(); }
      break;
    case 'table': onTable(m.table); break;
    case 'account': {
      const { vault, account } = get();
      if (vault && m.account.address === vault.address) {
        set({ account: m.account });
        if (m.account.escrow !== account?.escrow) refreshTables();
        if (m.account.name && m.account.name !== vault.name) updateVault({ name: clean(m.account.name, 16) });
      }
      break;
    }
    case 'hole': if (Array.isArray(m.cards) && m.cards.length === 2 && m.cards.every(isCard) && m.table === get().tableId) set({ hole: m }); break;
    case 'locked': {
      const t = get().tables?.find((x) => x.id === m.table);
      if (get().tableId !== m.table) break;
      exitTable();
      if (t) set({ dialog: { kind: 'room', table: t, then: 'watch', seat: -1 } });
      break;
    }
    case 'rooms': case 'history': answers.shift()?.(m); break;
    case 'authed': set({ authed: true }); break;
    case 'error':
      if (get().tableId !== null && !get().table) exitTable();
      toast(explain(new ApiError(400, String(m.error))), 'bad'); break;
  }
}

// ---- private game histories ----
// Questions go out one at a time, so the next answer always belongs to the oldest question.
let answers: ((m: ServerMsg) => void)[] = [];
let asking: Promise<unknown> = Promise.resolve();
function ask(send: () => void): Promise<ServerMsg> {
  const job = asking.then(() => new Promise<ServerMsg>((resolve, reject) => {
    const t = setTimeout(() => { answers = []; reject(new NetworkError()); }, 8000);
    answers = [(m) => { clearTimeout(t); resolve(m); }];
    send();
  }));
  asking = job.catch(() => undefined);
  return job;
}
export async function roomList(): Promise<RoomSummary[]> {
  const m = await ask(() => socket.askRooms());
  if (m.t !== 'rooms') throw new NetworkError();
  return m.rooms;
}
/** Part of one private game's history, or null when this account may not read it. */
export async function roomHistory(id: number, part: { after?: number; before?: number }): Promise<RoomPage | null> {
  const room = get().tables?.find((t) => t.id === id)?.room ?? (get().table?.id === id ? get().table!.room : null);
  const m = await ask(() => socket.askHistory(id, roomSeed(room), part));
  if (m.t !== 'history' || m.table !== id) throw new NetworkError();
  return m.denied ? null : { from: m.from, total: m.total, lines: m.lines };
}

export function startNetwork(): void {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  socket = new NodeSocket(url, { message: onMessage, state: (conn) => set((s) => ({ conn, everConnected: s.everConnected || conn === 'open' })) });
  socket.start();
}

// ---- wallet and session ----
export function restoreSession(): void {
  const vault = vaults.loadVault();
  if (!vault) return;
  const kept = vaults.seedFromTab(vault);
  set({ vault, session: 'locked' });
  if (kept) openSession(kept, vault);
}
function updateVault(p: Partial<vaults.Vault>): void {
  const v = get().vault;
  if (!v) return;
  const vault = { ...v, ...p };
  vaults.saveVault(vault); set({ vault });
}
function openSession(s: Uint8Array, vault: vaults.Vault): void {
  seed = s; queue = null;
  set({ vault, session: 'open', account: null });
  socket.identify(seed, vault.address);
  if (chainId) void joinChain();
}

/** Makes this account usable on the connected chain: nonce queue, starting chips, name. */
async function joinChain(): Promise<void> {
  const vault = get().vault;
  if (!seed || !vault || !chainId) return;
  const q = new TxQueue(seed, chainId, { nextNonce: async () => (await api.account(vault.address)).nextNonce, submit: api.submit, find: api.tx });
  queue = q;
  try {
    const account = await api.account(vault.address);
    if (queue !== q) return;
    set({ account });
    refreshTables(true);
    const jobs: Promise<unknown>[] = [];
    const status = await api.status();
    set({ status });
    if (ownerClaim && !status.owner) {
      set({ settingUp: 'Setting up the game with you as its owner' });
      jobs.push(q.send(payloads.claimOwner(signOwnerClaim(ownerClaim, chainId, vault.address))).then(() => toast('You own this game now. The players\u2019 starting chips come from your wallet.', 'good')));
    } else if (!status.owner) {
      toast('The owner has not opened the game yet. Your starting chips arrive when they do.');
    } else if (status.owner !== vault.address && big(account.balance) + big(account.escrow) === 0n) {
      set({ settingUp: 'Collecting your first 10,000 p2pCHIP' });
      jobs.push(q.send(payloads.faucet()));
    }
    // Names need chips, which nobody has before there is an owner.
    if (!account.name && vault.name && (status.owner || ownerClaim)) {
      jobs.push(q.send(payloads.setName(vault.name)).catch((e: unknown) => { toast(`${explain(e)} Pick a player name in your account.`, 'bad'); }));
    } else if (account.name) updateVault({ name: clean(account.name, 16) });
    await Promise.all(jobs);
    if (jobs.length) { set({ account: await api.account(vault.address) }); refreshStatus(true); }
    ownerClaim = null;
  } catch (e) { toast(explain(e), 'bad'); } finally { set({ settingUp: null }); }
}

export const validName = (n: string): boolean => /^[a-zA-Z0-9_]{3,16}$/.test(n);

export async function createAccount(name: string, password: string, stay: boolean, owner: { email: string; code: string } | null = null): Promise<void> {
  if (!validName(name)) throw new Error('Use 3 to 16 letters, digits or underscores.');
  const taken = await api.byName(name).catch(() => null);
  if (taken?.address) throw new Error('That name is already taken.');
  const claim = owner && await checkOwner(owner.email, owner.code);
  const s = vaults.newSeed();
  ownerClaim = claim;
  await adopt(s, name, password, stay, false);
}
/** True for the owner's email. The page itself only knows a hash of it. */
export const isOwnerEmail = (email: string): boolean => !!email.trim() && ownerEmailHash(email) === get().status?.ownerEmailHash;
async function checkOwner(email: string, code: string): Promise<Uint8Array> {
  const status = await api.status();
  if (status.owner) throw new Error('The owner account already exists. Use its recovery key instead.');
  const claim = ownerClaimSeed(email, code);
  if (!opensOwner(claim, status.ownerKey)) throw new Error('That email and setup code do not match.');
  return claim;
}
/** Makes the open account the owner, for someone who signed up first. */
export async function claimOwner(email: string, code: string): Promise<void> {
  const claim = await checkOwner(email, code);
  try { await send(payloads.claimOwner(signOwnerClaim(claim, chainId, myAddress()))); } catch (e) { throw new Error(explain(e)); }
  refreshStatus(true);
  toast('You own this game now.', 'good');
}
export const importAccount = (s: Uint8Array, password: string, stay: boolean): Promise<void> => adopt(s, '', password, stay, true);
async function adopt(s: Uint8Array, name: string, password: string, stay: boolean, backedUp: boolean): Promise<void> {
  const vault = await vaults.sealVault(s, password, name, backedUp);
  vaults.saveVault(vault);
  if (stay) vaults.rememberInTab(s);
  openSession(s, vault);
}
export async function unlock(password: string, stay: boolean): Promise<void> {
  const vault = get().vault!;
  const s = await vaults.openVault(vault, password);
  if (stay) vaults.rememberInTab(s);
  openSession(s, vault);
}
export function lock(): void {
  ownerClaim = null; vaults.forgetTab(); forgetRooms(); seed?.fill(0); seed = null; queue = null;
  exitTable();
  socket.identify(null, null);
  set({ session: 'locked', account: null, drawer: null, dialog: null, authed: false, mySeats: [], hole: null });
}
export function forgetAccount(): void { lock(); vaults.removeVault(); set({ session: 'none', vault: null }); }
export const revealSeed = (password: string): Promise<Uint8Array> => vaults.openVault(get().vault!, password);
export const markBackedUp = (): void => updateVault({ backedUp: true });
export const myAddress = (): string => (seed ? addressOf(seed) : '');

// ---- wallet transactions ----
export const claimFaucet = (): Promise<boolean> => attempt(payloads.faucet(), '10,000 p2pCHIP added to your wallet.');
export async function rename(name: string): Promise<void> { try { await send(payloads.setName(name)); } catch (e) { throw new Error(explain(e)); } toast(`You are now ${name}.`, 'good'); }
export async function transfer(to: string, amount: bigint): Promise<void> { try { await send(payloads.transfer(to, amount)); } catch (e) { throw new Error(explain(e)); } }

// ---- tables ----
/** A private table I hold no password for. Seated players get in without one. */
const needsPassword = (t: TableSummary | undefined): t is TableSummary => !!t?.room && !roomSeed(t.room);
export function openBuyIn(table: TableSummary, seat: number): void {
  set({ dialog: needsPassword(table) ? { kind: 'room', table, then: 'join', seat } : { kind: 'buyin', table, seat } });
}
export async function unlockRoom(table: TableSummary, password: string, then: 'watch' | 'join', seat: number): Promise<void> {
  if (!table.room || !(await openRoom(table.room, password))) throw new Error('That room password is not right.');
  set({ dialog: null });
  if (then === 'join') openBuyIn(table, seat); else enterTable(table.id);
}

let invite: ReturnType<typeof readInvite> = null;
/** Picks up an invitation link and removes the password from the address bar. */
export function captureInvite(): void {
  const found = readInvite(location.hash);
  if (!found) return;
  invite = found;
  history.replaceState(null, '', location.pathname + location.search);
  void acceptInvite();
}
async function acceptInvite(): Promise<void> {
  const { session, tables } = get();
  if (!invite || session !== 'open' || !tables) return;
  const { table: id, password } = invite;
  const t = tables.find((x) => x.id === id);
  invite = null;
  if (!t) { toast('That room is no longer open.', 'bad'); return; }
  exitTable();
  if (!t.room) { enterTable(id); return; }
  try { await unlockRoom(t, password, 'watch', -1); } catch { set({ dialog: { kind: 'room', table: t, then: 'watch', seat: -1 } }); }
}

export function enterTable(id: number): void {
  if (get().tableId === id) return;
  const t = get().tables?.find((x) => x.id === id);
  if (needsPassword(t) && !get().mySeats.includes(id)) { set({ dialog: { kind: 'room', table: t, then: 'watch', seat: -1 } }); return; }
  clearTimeout(revealTimer); boardBusyUntil = 0;
  set({ tableId: id, table: null, hole: null, drawer: null, dialog: null, pre: null, sent: null, leaving: false, joining: false, revealed: -1 });
  socket.subscribe(id, roomSeed(t?.room));
}
export function exitTable(): void {
  if (get().tableId === null) return;
  clearTimeout(revealTimer);
  socket.subscribe(null);
  set({ tableId: null, table: null, hole: null, pre: null, sent: null, leaving: false, joining: false, dialog: null });
  refreshTables(true);
}
export async function createTable(p: CreateTableParams, password: string | null): Promise<void> {
  const before = new Set((get().tables ?? []).map((t) => t.id));
  const room = password === null ? null : await makeRoom(password);
  try { await send(payloads.createTable({ ...p, room })); } catch (e) { throw new Error(explain(e)); }
  const me = get().vault?.address;
  const tables = await api.tables();
  set({ tables, dialog: null });
  const mine = tables.filter((t) => t.creator === me && !before.has(t.id)).sort((a, b) => b.id - a.id)[0];
  toast(room ? 'Your private room is open.' : 'Your table is open.', 'good');
  if (!mine) return;
  enterTable(mine.id);
  if (room) set({ dialog: { kind: 'invite' } });
}
export const defaultBuyIn = (t: TableSummary, balance: bigint): bigint => clampBig(big(t.bigBlind) * 100n, big(t.minBuyIn), clampBig(balance, big(t.minBuyIn), big(t.maxBuyIn)));
export async function join(tableId: number, seat: number, buyIn: bigint): Promise<void> {
  if (get().joining) return;
  const room = roomSeed(get().tables?.find((t) => t.id === tableId)?.room ?? (get().table?.id === tableId ? get().table!.room : null));
  enterTable(tableId);
  set({ joining: true, dialog: null });
  if (!(await attempt(payloads.joinTable(tableId, seat < 0 ? 255 : seat, buyIn, room && signRoomJoin(room, chainId, tableId, myAddress()))))) set({ joining: false });
}
export function bestTable(tables: TableSummary[], balance: bigint): TableSummary | null {
  const open = tables.filter((t) => !t.room && t.seated < t.maxSeats && big(t.minBuyIn) <= balance);
  // Company first, then the biggest game this balance can comfortably sit in.
  const fits = open.filter((t) => big(t.minBuyIn) * 4n <= balance);
  const by = (a: TableSummary, b: TableSummary) => Math.min(b.seated, 1) - Math.min(a.seated, 1) || Number(big(b.bigBlind) - big(a.bigBlind)) || b.seated - a.seated;
  return [...(fits.length ? fits : open)].sort(by)[0] ?? null;
}
export async function quickSeat(): Promise<void> {
  const { tables, account } = get();
  const t = bestTable(tables ?? [], big(account?.balance));
  if (!t) { toast('No open seat fits your balance.', 'bad'); return; }
  await join(t.id, -1, defaultBuyIn(t, big(account?.balance)));
}
export async function leaveTable(): Promise<void> {
  const id = get().tableId;
  if (id === null || get().leaving) return;
  set({ leaving: true, dialog: null });
  if (!(await attempt(payloads.leaveTable(id)))) set({ leaving: false });
}
/** Gives up my seat but keeps me at the table as a spectator. A live hand is played to its end first. */
export async function standUp(): Promise<void> {
  const { table, vault } = get();
  const me = mySeatAt(table, vault?.address);
  if (!table || !me) return;
  if (inLiveHand(table, me)) await sitOut(true); else await attempt(payloads.leaveTable(table.id));
}
export const sitOut = (out: boolean): Promise<boolean> => attempt(payloads.sitOut(get().tableId!, out));
export async function topUp(amount: bigint): Promise<void> {
  try { await send(payloads.topUp(get().tableId!, amount)); } catch (e) { throw new Error(explain(e)); }
}

// ---- betting ----
export async function act(kind: ActionName, amount = 0n): Promise<void> {
  const { table, vault, sent } = get();
  const h = table?.hand;
  const me = mySeatAt(table, vault?.address);
  if (!table || !h?.legal || !me || h.phase !== 'betting' || h.toAct !== me.seat) return;
  const key = actionKey(table);
  if (sent === key) return; // one answer per decision
  set({ sent: key, pre: null });
  try { await send(payloads.action(table.id, h.handNo, h.seq, kind, amount)); } catch (e) {
    const cur = get().table;
    if (cur && actionKey(cur) === key) { set({ sent: null }); toast(explain(e), 'bad'); }
  }
}

// ---- fairness ----
export type Fairness = 'waiting' | 'verified' | 'mismatch';
export interface CardProof { card: number; index: number; commitment: string; ok: boolean }
/** Checks the cards the node sent me against what it committed to on-chain before the betting. */
export function proveHole(hole: HoleMsg | null, t: Table | null): { state: Fairness; proofs: CardProof[] } {
  const h = t?.hand;
  if (!hole || !h || hole.handNo !== h.handNo || h.commitments.length === 0) return { state: 'waiting', proofs: [] };
  const k = h.players.findIndex((p) => p.seat === hole.seat); // players are in ascending seat order
  const proofs = [0, 1].map((i) => {
    const index = hole.indexes[i]!, commitment = clean(h.commitments[index], 64);
    let ok = false;
    try { ok = index === 2 * k + i && cardCommitment(t.id, h.handNo, index, hole.cards[i]!, hole.salts[i]!) === commitment; } catch { /* malformed salt */ }
    return { card: hole.cards[i]!, index, commitment, ok };
  });
  return { state: proofs.every((p) => p.ok) ? 'verified' : 'mismatch', proofs };
}
export { blankAccount };
