// A stand-in node for UI work without Go: one process, in memory, same protocol (docs/PROTOCOL.md).
//   node dev/mock/server.mjs [port=8545]
// Three bots play a repeating script (call, check, raise now and then); decks come from a seeded generator,
// so the same decisions give the same hands. Not a reference for the rules: that is engine/ in Go.
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import * as ed from '@noble/ed25519';
import { addressBytes, cardCommitment, decodeAddress as addressBytesOf, encodeAddress, fromHex, toHex, Writer } from '../../src/wallet/codec.ts';
import { evaluate } from '../../src/ui/cards.ts';

const PORT = Number(process.argv[2] ?? 8545), CHAIN = 'p2pchip-mock', COIN = 1_000_000n;
const sha = (...parts) => createHash('sha256').update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
const str = BigInt.prototype.toString;
BigInt.prototype.toJSON = function () { return str.call(this); };
let rnd = 7; const random = () => { rnd = (rnd * 1103515245 + 12345) % 2147483648; return rnd / 2147483648; };

// ---- chain ----
const accounts = new Map(), names = new Map(), txIndex = new Map(), blocks = [], tables = new Map(), clients = new Set();
let clock = 0, lastBlock = Date.now(), pending = [], faucetLeft = 60_000_000n * COIN;
const account = (a) => { if (!accounts.has(a)) accounts.set(a, { address: a, name: '', balance: 0n, escrow: 0n, nonce: 0, nextNonce: 0, faucetReadyAtMs: 0 }); return accounts.get(a); };
const bots = ['Vesper', 'Marlowe', 'Doc_Halloran'].map((name, i) => { const a = account(encodeAddress(sha(`bot${i}`).subarray(0, 20))); a.name = name; a.balance = 500_000n * COIN; names.set(name.toLowerCase(), a.address); return a; });
const isBot = (a) => bots.some((b) => b.address === a);
const fail = (m) => { throw new Error(m); };

let nextTable = 1;
function addTable(name, sb, bb, maxSeats, creator = '', turnMs = 25000, lo = bb * 40n, hi = bb * 200n) {
  const t = { id: nextTable++, name, smallBlind: sb, bigBlind: bb, maxSeats, minBuyIn: lo, maxBuyIn: hi, turnMs, creator, handNo: 0, room: null, seats: Array(maxSeats).fill(null), hand: null, nextAt: 0, botAt: 0 };
  tables.set(t.id, t); return t;
}
const velvet = addTable('The Velvet Room', 10n * COIN, 20n * COIN, 6);
addTable('High Roller Suite', 100n * COIN, 200n * COIN, 6);
addTable('Heads-Up Duel', 25n * COIN, 50n * COIN, 2);
bots.forEach((b, i) => sit(velvet, b.address, [1, 3, 4][i], (1500n + 700n * BigInt(i)) * COIN));

function sit(t, address, seat, buyIn) {
  if (t.seats.some((s) => s?.address === address)) fail('already seated at this table');
  if (seat === 255) seat = t.seats.findIndex((s) => !s);
  if (seat < 0) fail('table is full');
  if (seat >= t.maxSeats) fail('no such seat');
  if (t.seats[seat]) fail('seat is taken');
  if (buyIn < t.minBuyIn || buyIn > t.maxBuyIn) fail("buy-in is outside the table's limits");
  const a = account(address); if (a.balance < buyIn) fail('insufficient balance');
  a.balance -= buyIn; a.escrow += buyIn;
  t.seats[seat] = { address, stack: buyIn, sittingOut: false, leaving: false, outSince: 0 };
}
const provesRoom = (t, tag, body, sig) => { try { return ed.verify(sig, sha(tag, body), fromHex(t.room.key)); } catch { return false; } };
const inHand = (t, seat) => t.hand && t.hand.phase !== 'complete' && t.hand.players.some((p) => p.seat === seat);
function vacate(t, i) { const s = t.seats[i], a = account(s.address); a.escrow -= s.stack; a.balance += s.stack; t.seats[i] = null; }

// ---- a small hold'em ----
const at = (h, seat) => h.players.find((p) => p.seat === seat);
const put = (p, n) => { const v = n < p.stack ? n : p.stack; p.stack -= v; p.streetBet += v; p.committed += v; p.allIn = p.stack === 0n; };
function deal(t) {
  const ready = t.seats.flatMap((s, i) => (s && !s.sittingOut && !s.leaving && s.stack > 0n ? [i] : []));
  if (ready.length < 2 || !ready.some((i) => !isBot(t.seats[i].address)) && ![...clients].some((c) => c.table === t.id)) return false;
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  const after = (s) => ready.find((i) => i > s) ?? ready[0];
  const button = after(t.hand?.button ?? -1), sbSeat = ready.length === 2 ? button : after(button), bbSeat = after(sbSeat);
  t.handNo++;
  const salts = deck.map(() => randomBytes(32).toString('hex')), n = ready.length * 2 + 5;
  t.hand = {
    handNo: t.handNo, seq: 0, phase: 'betting', street: 'preflop', button, sbSeat, bbSeat, board: [], toAct: -1, deadlineMs: 0, currentBet: t.bigBlind, minRaise: t.bigBlind,
    players: ready.map((seat) => ({ seat, stack: t.seats[seat].stack, streetBet: 0n, committed: 0n, folded: false, allIn: false, lastAction: null, address: t.seats[seat].address, acted: false })),
    payouts: [], shown: {}, commitments: Array.from({ length: n }, (_, i) => cardCommitment(t.id, t.handNo, i, deck[i], salts[i])), voided: false, deck, salts,
  };
  for (const [seat, v, kind] of [[sbSeat, t.smallBlind, 'sb'], [bbSeat, t.bigBlind, 'bb']]) { const p = at(t.hand, seat); put(p, v); p.lastAction = { kind, amount: p.streetBet }; }
  t.nextAt = 0; advance(t, bbSeat); return true;
}
function legal(h) {
  const p = at(h, h.toAct); if (!p || h.phase !== 'betting') return null;
  const canCheck = p.streetBet >= h.currentBet, owe = h.currentBet - p.streetBet, max = p.streetBet + p.stack, min = h.currentBet + h.minRaise;
  const canRaise = max > h.currentBet && h.players.some((q) => q !== p && !q.folded && !q.allIn);
  return { canCheck, callAmount: canCheck ? 0n : owe < p.stack ? owe : p.stack, canRaise, minRaiseTo: canRaise ? (min < max ? min : max) : 0n, maxRaiseTo: canRaise ? max : 0n };
}
function pots(h) {
  const levels = [...new Set([...h.players.filter((p) => p.allIn && !p.folded).map((p) => p.committed), h.players.reduce((m, p) => (p.committed > m ? p.committed : m), 0n)])].sort((a, b) => (a < b ? -1 : 1));
  const out = []; let prev = 0n; const cap = (v, c) => (v < c ? v : c);
  for (const l of levels) {
    const amount = h.players.reduce((s, p) => s + cap(p.committed, l) - cap(p.committed, prev), 0n), eligible = h.players.filter((p) => !p.folded && (!p.allIn || p.committed >= l)).map((p) => p.seat);
    prev = l; if (amount === 0n) continue;
    const last = out.at(-1); if (last && (!eligible.length || String(last.eligible) === String(eligible))) last.amount += amount; else out.push({ amount, eligible });
  }
  return out;
}
function advance(t, from) {
  const h = t.hand, live = h.players.filter((p) => !p.folded), able = live.filter((p) => !p.allIn);
  const order = [...h.players.filter((p) => p.seat > from), ...h.players.filter((p) => p.seat <= from)];
  h.toAct = -1;
  if (live.length > 1 && (able.length > 1 || able.some((p) => p.streetBet < h.currentBet))) {
    const next = order.find((p) => !p.folded && !p.allIn && (!p.acted || p.streetBet < h.currentBet));
    if (next) { h.toAct = next.seat; h.deadlineMs = clock + (t.seats[next.seat]?.sittingOut ? 5000 : t.turnMs); t.botAt = Date.now() + 700 + random() * 900; return; }
  }
  const top = [...live].sort((a, b) => (a.committed > b.committed ? -1 : 1)), second = h.players.filter((p) => p !== top[0]).reduce((m, p) => (p.committed > m ? p.committed : m), 0n);
  if (top[0].committed > second) { const back = top[0].committed - second; top[0].committed -= back; top[0].stack += back; top[0].allIn = false; }
  for (const p of h.players) { p.streetBet = 0n; p.acted = false; }
  h.currentBet = 0n; h.minRaise = t.bigBlind;
  if (live.length === 1) return finish(t, [{ seat: live[0].seat, amount: h.players.reduce((s, p) => s + p.committed, 0n), handName: '', best: [] }]);
  h.phase = h.street === 'river' ? 'showdown' : 'awaitBoard'; h.deadlineMs = clock + 30000; t.botAt = Date.now() + 250;
}
function dealer(t) {
  const h = t.hand, n = h.players.length * 2; h.seq++;
  if (h.phase === 'awaitBoard') {
    const count = h.board.length ? 1 : 3; h.board.push(...h.deck.slice(n + h.board.length, n + h.board.length + count));
    h.street = { 3: 'flop', 4: 'turn', 5: 'river' }[h.board.length]; h.phase = 'betting';
    for (const p of h.players) if (!p.folded) p.lastAction = null;
    return advance(t, h.button);
  }
  const won = new Map(), value = new Map(h.players.flatMap((p, k) => (p.folded ? [] : [[p.seat, evaluate([h.deck[2 * k], h.deck[2 * k + 1], ...h.board])]])));
  h.players.forEach((p, k) => { if (!p.folded) h.shown[p.seat] = [h.deck[2 * k], h.deck[2 * k + 1]]; });
  for (const pot of pots(h)) { const best = Math.max(...pot.eligible.map((s) => value.get(s).score)), w = pot.eligible.filter((s) => value.get(s).score === best); w.forEach((s, i) => won.set(s, (won.get(s) ?? 0n) + pot.amount / BigInt(w.length) + (BigInt(i) < pot.amount % BigInt(w.length) ? 1n : 0n))); }
  finish(t, [...won].map(([seat, amount]) => ({ seat, amount, handName: value.get(seat).name, best: value.get(seat).best })));
}
function finish(t, payouts) {
  const h = t.hand; h.phase = 'complete'; h.toAct = -1; h.deadlineMs = 0; h.payouts = payouts; t.nextAt = clock + 6000;
  for (const w of payouts) at(h, w.seat).stack += w.amount;
  for (const p of h.players) { const s = t.seats[p.seat], a = account(s.address); a.escrow += p.stack - s.stack; s.stack = p.stack; if (s.leaving) vacate(t, p.seat); else if (isBot(s.address) && s.stack < t.minBuyIn) { a.balance -= t.minBuyIn; a.escrow += t.minBuyIn; s.stack += t.minBuyIn; } else if (s.stack === 0n) s.sittingOut = true; if (t.seats[p.seat] === s) s.outSince = clock; }
}
function play(t, seat, kind, amount) {
  const h = t.hand, p = at(h, seat), l = legal(h); if (h.toAct !== seat) fail('not your turn');
  if (kind === 0) { p.folded = true; p.lastAction = { kind: 'fold', amount: 0n }; }
  else if (kind === 1) { if (!l.canCheck) fail(`cannot check, ${l.callAmount} to call`); p.lastAction = { kind: 'check', amount: 0n }; }
  else if (kind === 2) { if (l.canCheck) fail('nothing to call'); put(p, l.callAmount); p.lastAction = { kind: 'call', amount: p.streetBet }; }
  else if (kind === 3) {
    if (!l.canRaise || amount < l.minRaiseTo || amount > l.maxRaiseTo) fail('raise is outside the limits');
    p.lastAction = { kind: h.currentBet ? 'raise' : 'bet', amount }; put(p, amount - p.streetBet);
    if (amount - h.currentBet >= h.minRaise) { h.minRaise = amount - h.currentBet; for (const q of h.players) q.acted = false; } h.currentBet = amount;
  } else fail('unknown action');
  p.acted = true; h.seq++; advance(t, seat);
}
function botMove(t) {
  const h = t.hand, l = legal(h), roll = random();
  if (l.canRaise && roll < 0.14) return play(t, h.toAct, 3, l.minRaiseTo);
  if (l.canCheck) return play(t, h.toAct, 1, 0n);
  return roll > 0.86 || l.callAmount > t.bigBlind * 30n ? play(t, h.toAct, 0, 0n) : play(t, h.toAct, 2, 0n);
}

// ---- transactions ----
class Reader {
  constructor(b) { this.b = b; this.o = 0; }
  raw(n) { if (this.o + n > this.b.length) fail('truncated'); return this.b.subarray(this.o, this.o += n); }
  int(n) { return this.raw(n).reduce((v, x) => (v << 8n) | BigInt(x), 0n); }
  u8() { return Number(this.int(1)); } u32() { return Number(this.int(4)); } u64() { return this.int(8); }
  str() { return Buffer.from(this.raw(this.u32())).toString('utf8'); }
}
const coins = (v) => (Number(v) / 1e6).toLocaleString('en');
const TYPES = { 1: 'Transfer', 2: 'SetName', 3: 'Faucet', 4: 'CreateTable', 5: 'JoinTable', 6: 'LeaveTable', 7: 'Action', 8: 'SetSitOut', 9: 'TopUp' };
function execute(from, type, r) {
  const a = account(from), tbl = () => tables.get(Number(r.u64())) ?? fail('this table does not exist'), mine = (t) => { const i = t.seats.findIndex((s) => s?.address === from); return i < 0 ? fail('not seated at this table') : i; };
  switch (type) {
    case 1: { const to = account(encodeAddress(r.raw(20))), v = r.u64(); if (v === 0n) fail('amount must be positive'); if (a.balance < v) fail('insufficient balance'); a.balance -= v; to.balance += v; touched.add(to.address); return `sent ${coins(v)} p2pCHIP to ${to.name || to.address.slice(0, 9)}`; }
    case 2: { const n = r.str(), k = n.toLowerCase(); if (!/^\w{3,16}$/.test(n)) fail('invalid name'); if (names.has(k) && names.get(k) !== from) fail('name is already taken'); names.delete(a.name.toLowerCase()); names.set(k, from); a.name = n; return `is now called ${n}`; }
    case 3: if (a.balance + a.escrow >= 100n * COIN || clock < a.faucetReadyAtMs) fail('faucet is not ready for this account'); a.balance += 10_000n * COIN; faucetLeft -= 10_000n * COIN; a.faucetReadyAtMs = clock + 60000; return 'claimed 10,000 p2pCHIP from the faucet';
    case 4: { const t = addTable(r.str(), r.u64(), r.u64(), r.u8(), from); t.minBuyIn = r.u64(); t.maxBuyIn = r.u64(); t.turnMs = r.u32(); if (r.u8()) t.room = { key: toHex(r.raw(32)), salt: toHex(r.raw(16)) }; changed.add(t.id); return `opened ${t.name}`; }
    case 5: { const t = tbl(), seat = r.u8(), v = r.u64(), proof = r.u8() ? r.raw(64) : null; if (t.room && !(proof && provesRoom(t, 'p2pchip/roomjoin/v1', new Writer().str(CHAIN).u64(t.id).raw(addressBytesOf(from)).done(), proof))) fail('wrong room password'); sit(t, from, seat, v); changed.add(t.id); if (!t.nextAt && (!t.hand || t.hand.phase === 'complete')) t.nextAt = clock + 1500; return `sat down at ${t.name} with ${coins(v)}`; }
    case 6: { const t = tbl(), i = mine(t); changed.add(t.id); if (inHand(t, i) && !at(t.hand, i).folded) { t.seats[i].leaving = true; if (t.hand.toAct === i) play(t, i, 0, 0n); } else if (inHand(t, i)) t.seats[i].leaving = true; else vacate(t, i); return `left ${t.name}`; }
    case 7: { const t = tbl(), no = Number(r.u64()), seq = r.u32(), kind = r.u8(), v = r.u64(), i = mine(t); if (!t.hand || t.hand.handNo !== no || t.hand.seq !== seq) fail('stale action: the hand has moved on'); play(t, i, kind, v); t.seats[i].sittingOut = false; changed.add(t.id); return `${['folded', 'checked', 'called', `raised to ${coins(v)}`][kind]} at ${t.name}, hand ${no}`; }
    case 8: { const t = tbl(), i = mine(t); t.seats[i].sittingOut = r.u8() === 1; t.seats[i].outSince = clock; if (!t.nextAt && (!t.hand || t.hand.phase === 'complete')) t.nextAt = clock + 1500; changed.add(t.id); return t.seats[i].sittingOut ? 'is sitting out' : 'is back in'; }
    case 9: { const t = tbl(), v = r.u64(), i = mine(t); if (inHand(t, i)) fail('cannot top up during a hand'); if (t.seats[i].stack === 0n && v < t.minBuyIn) fail('rebuy is below the minimum buy-in'); if (a.balance < v) fail('insufficient balance'); if (t.seats[i].stack + v > t.maxBuyIn) fail('stack would exceed the maximum buy-in'); a.balance -= v; a.escrow += v; t.seats[i].stack += v; t.seats[i].sittingOut = false; changed.add(t.id); return `added ${coins(v)} at ${t.name}`; }
    default: return fail('unknown transaction type');
  }
}
let touched = new Set(), changed = new Set();
function submit(rawHex) {
  const raw = Buffer.from(fromHex(rawHex)), body = raw.subarray(0, -64), r = new Reader(body);
  if (r.str() !== CHAIN) fail('wrong chain id');
  const pub = r.raw(32), nonce = Number(r.u64()), type = r.u8(), payload = new Reader(r.raw(r.u32()));
  if (r.o !== body.length) fail('trailing bytes');
  if (!ed.verify(raw.subarray(-64), sha('p2pchip/tx/v1', body), pub)) fail('invalid signature');
  const from = encodeAddress(addressBytes(pub)), a = account(from), hash = toHex(sha(raw));
  if (nonce !== a.nonce) fail(`wrong nonce: expected ${a.nonce}, got ${nonce}`);
  const summary = execute(from, type, payload);
  a.nonce++; a.nextNonce = a.nonce; touched.add(from);
  pending.push({ hash, type, typeName: TYPES[type], from, fromName: a.name, summary });
  setTimeout(seal, Math.max(0, lastBlock + 100 - Date.now()));
  return hash;
}

// ---- blocks and views ----
function seal() {
  const now = Date.now(); if (now - lastBlock < 90) return;
  clock += Math.min(now - lastBlock, 5000); lastBlock = now;
  const prev = blocks.at(-1), height = blocks.length, stateRoot = toHex(sha(JSON.stringify([...accounts.values()])));
  const b = { height, hash: toHex(sha(`block${height}`, prev?.hash ?? '')), prevHash: prev?.hash ?? '', timestampMs: now, clockMs: clock, proposer: bots[0].address, stateRoot, txs: pending };
  pending.forEach((t, index) => txIndex.set(t.hash, { hash: t.hash, height, index })); pending = []; blocks.push(b);
  const [tb, ac] = [changed, touched]; changed = new Set(); touched = new Set();
  for (const c of clients) {
    c.send({ t: 'block', height, hash: b.hash, txCount: b.txs.length, timestampMs: now, clockMs: clock });
    if (tb.has(c.table)) { c.send({ t: 'table', table: view(tables.get(c.table)) }); hole(c, false); }
    if (c.watch && (ac.has(c.watch) || tb.size)) c.send({ t: 'account', account: account(c.watch) });
  }
}
const summaryOf = (t) => ({ id: t.id, name: t.name, smallBlind: t.smallBlind, bigBlind: t.bigBlind, maxSeats: t.maxSeats, minBuyIn: t.minBuyIn, maxBuyIn: t.maxBuyIn, turnMs: t.turnMs, seated: t.seats.filter(Boolean).length, handNo: t.handNo, creator: t.creator, room: t.room });
function view(t) {
  let hand = null;
  if (t.hand) { const { deck, salts, players, ...h } = t.hand; hand = { ...h, players: players.map(({ acted, ...p }) => p), pots: pots(t.hand), legal: legal(t.hand) }; }
  return { ...summaryOf(t), clockMs: clock, nextHandAtMs: t.nextAt, seats: t.seats.map((s, seat) => s && { seat, address: s.address, name: account(s.address).name, stack: s.stack, sittingOut: s.sittingOut, leaving: s.leaving, isBot: isBot(s.address) }), hand };
}
function hole(c, force) {
  const t = tables.get(c.table), h = t?.hand; if (!h || !c.authed || (!force && c.holeNo === h.handNo)) return;
  c.holeNo = h.handNo; const k = h.players.findIndex((p) => p.address === c.authed); if (k < 0) return;
  c.send({ t: 'hole', table: t.id, handNo: h.handNo, seat: h.players[k].seat, cards: [h.deck[2 * k], h.deck[2 * k + 1]], salts: [h.salts[2 * k], h.salts[2 * k + 1]], indexes: [2 * k, 2 * k + 1] });
}
setInterval(() => {
  const now = Date.now(), live = clock + Math.min(now - lastBlock, 5000);
  for (const t of tables.values()) {
    const h = t.hand;
    t.seats.forEach((s, i) => { if (s?.sittingOut && !inHand(t, i) && live - s.outSince >= (s.stack ? 5000 : 10000)) { vacate(t, i); touched.add(s.address); changed.add(t.id); seal(); } });
    if (h && h.phase !== 'complete') {
      if (h.toAct < 0) { if (now >= t.botAt) { dealer(t); changed.add(t.id); seal(); } }
      else if (isBot(at(h, h.toAct).address)) { if (now >= t.botAt) { botMove(t); changed.add(t.id); seal(); } }
      else if (live >= h.deadlineMs) { const seat = h.toAct; t.seats[seat].sittingOut = true; play(t, seat, legal(h).canCheck ? 1 : 0, 0n); changed.add(t.id); seal(); }
    } else if (live >= t.nextAt && deal(t)) { changed.add(t.id); seal(); }
  }
  if (now - lastBlock >= 1000) seal();
}, 60);

// ---- HTTP and websocket ----
const http = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), [, api, what, id] = url.pathname.split('/');
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(body)); };
  try {
    if (api !== 'api') return send(404, { error: 'not found' });
    if (what === 'status') return send(200, { owner: bots[0].address, ownerKey: '', ownerEmailHash: '', chainId: CHAIN, height: blocks.length - 1, clockMs: clock, timestampMs: lastBlock, supply: 100_000_000n * COIN, genesisSupply: 100_000_000n * COIN, minted: 0n, faucetRemaining: faucetLeft, proposer: bots[0].address, dealer: bots[0].address, peers: 0, readOnly: false, stateRoot: blocks.at(-1)?.stateRoot });
    if (what === 'account') return send(200, accounts.get(id) ?? { address: id, name: '', balance: '0', escrow: '0', nonce: 0, nextNonce: 0, faucetReadyAtMs: 0 });
    if (what === 'name') { const a = names.get(id.toLowerCase()); return a ? send(200, account(a)) : send(404, { error: 'unknown name' }); }
    if (what === 'tables') return send(200, { tables: [...tables.values()].map(summaryOf) });
    if (what === 'table') { const t = tables.get(Number(id)); return t ? send(200, t.room ? { ...view(t), hand: null } : view(t)) : send(404, { error: 'this table does not exist' }); }
    if (what === 'players') return send(200, { accounts: [...accounts.values()].filter((a) => !isBot(a.address)) });
    if (what === 'richlist') return send(200, { accounts: [...accounts.values()].sort((a, b) => (a.balance + a.escrow > b.balance + b.escrow ? -1 : 1)).slice(0, 20) });
    if (what === 'blocks') { const n = Math.min(100, Number(url.searchParams.get('limit') ?? 20)), end = Number(url.searchParams.get('from') ?? blocks.length - 1) + 1; return send(200, { blocks: blocks.slice(Math.max(0, end - n), end).reverse() }); }
    if (what === 'tx' && req.method === 'GET') return txIndex.has(id) ? send(200, txIndex.get(id)) : send(404, { error: 'not found' });
    if (what === 'tx') { let body = ''; for await (const c of req) body += c; try { return send(200, { hash: submit(JSON.parse(body).raw) }); } catch (e) { return send(400, { error: e.message }); } }
    send(404, { error: 'not found' });
  } catch (e) { send(500, { error: e.message }); }
});
http.on('upgrade', (req, sock) => {
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`);
  const frame = (op, data) => { const n = data.length, head = n < 126 ? Buffer.from([128 | op, n]) : n < 65536 ? Buffer.from([128 | op, 126, n >> 8, n & 255]) : null; if (head && !sock.destroyed) sock.write(Buffer.concat([head, data])); };
  const challenge = toHex(randomBytes(32));
  const c = { table: 0, watch: null, authed: null, holeNo: 0, send: (m) => frame(1, Buffer.from(JSON.stringify(m))) };
  clients.add(c); c.send({ t: 'hello', chainId: CHAIN, challenge });
  const gone = () => { clients.delete(c); sock.destroy(); };
  let buf = Buffer.alloc(0);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 6) { // client frames are masked and small
      const op = buf[0] & 15; let n = buf[1] & 127, o = 2; if (n === 126) { n = buf.readUInt16BE(2); o = 4; } else if (n === 127) return gone();
      if (buf.length < o + 4 + n) return;
      const mask = buf.subarray(o, o + 4), data = Buffer.from(buf.subarray(o + 4, o + 4 + n)).map((x, i) => x ^ mask[i & 3]); buf = buf.subarray(o + 4 + n);
      if (op === 8) return gone(); if (op === 9) { frame(10, data); continue; } if (op !== 1) continue;
      const m = JSON.parse(data.toString());
      if (m.t === 'sub') { const t = tables.get(m.table); if (!t) { c.send({ t: 'error', error: 'this table does not exist' }); continue; } if (t.room && !t.seats.some((s) => s && s.address === c.authed) && !(m.room && provesRoom(t, 'p2pchip/roomview/v1', new Writer().str(CHAIN).u64(t.id).raw(fromHex(challenge)).done(), fromHex(m.room)))) { c.send({ t: 'locked', table: t.id }); continue; } c.table = m.table; c.send({ t: 'table', table: view(t) }); hole(c, true); }
      else if (m.t === 'rooms') c.send({ t: 'rooms', rooms: [] });
      else if (m.t === 'history') c.send({ t: 'history', table: m.table, denied: true });
      else if (m.t === 'unsub') c.table = 0;
      else if (m.t === 'watch') { c.watch = m.address; c.send({ t: 'account', account: account(m.address) }); }
      else if (m.t === 'auth') {
        const pub = fromHex(m.pubkey), ok = ed.verify(fromHex(m.sig), sha('p2pchip/auth/v1', new Writer().str(CHAIN).raw(fromHex(challenge)).done()), pub);
        if (ok) { c.authed = encodeAddress(addressBytes(pub)); c.send({ t: 'authed', address: c.authed }); hole(c, true); } else c.send({ t: 'error', error: 'authentication failed' });
      }
    }
  });
  sock.on('close', gone); sock.on('error', gone);
});
http.listen(PORT, '127.0.0.1', () => console.log(`mock node on http://127.0.0.1:${PORT}`));
