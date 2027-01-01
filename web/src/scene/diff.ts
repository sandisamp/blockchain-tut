// Turns snapshots into a small view model and the difference between two view models into steps.
import type { SceneSnapshot, HandPlayer } from '../types';
import { dealOrder } from './layout';

export interface SeatView {
  occupied: boolean; stack: bigint; bet: bigint; swept: bigint; dealt: boolean; folded: boolean;
  shown: [number, number] | null; checkSeq: string;
}
export interface View {
  tableId: number; max: number; mySeat: number; handNo: number; bb: bigint;
  seats: SeatView[]; board: number[]; pot: bigint; button: number; active: number;
  complete: boolean; street: string; hole: [number, number] | null;
  wins: { seat: number; amount: bigint; best: number[] }[];
}
export type Step =
  | { t: 'clear' } | { t: 'shuffle' } | { t: 'button'; seat: number } | { t: 'deal'; order: { seat: number; card: 0 | 1 }[] }
  | { t: 'bet'; seat: number; to: bigint; blind?: boolean } | { t: 'refund'; seat: number; to: bigint }
  | { t: 'check'; seat: number } | { t: 'fold'; seat: number } | { t: 'sweep'; pot: bigint }
  | { t: 'board'; from: number; cards: number[] } | { t: 'show'; seat: number; cards: [number, number] }
  | { t: 'win'; wins: View['wins'] } | { t: 'active'; seat: number };

const EMPTY: SeatView = { occupied: false, stack: 0n, bet: 0n, swept: 0n, dealt: false, folded: false, shown: null, checkSeq: '' };

export function toView(s: SceneSnapshot): View | null {
  const T = s.table;
  if (!T) return null;
  const h = T.hand, complete = h?.phase === 'complete';
  const by = new Map<number, HandPlayer>((h?.players ?? []).map((p) => [p.seat, p]));
  const seats: SeatView[] = [];
  let pot = 0n;
  for (let i = 0; i < T.maxSeats; i++) {
    const seat = T.seats[i] ?? null, p = by.get(i);
    const v: SeatView = { ...EMPTY, occupied: !!seat || !!p };
    if (seat) v.stack = BigInt(seat.stack);
    if (p) {
      if (!complete || !seat) v.stack = BigInt(p.stack);
      const committed = BigInt(p.committed);
      v.bet = complete ? 0n : BigInt(p.streetBet);
      v.swept = committed - v.bet; pot += v.swept;
      v.dealt = true; v.folded = p.folded;
      v.shown = h!.shown[String(i)] ?? null;
      v.checkSeq = p.lastAction?.kind === 'check' ? h!.street : '';
    }
    seats.push(v);
  }
  return {
    tableId: T.id, max: T.maxSeats, mySeat: s.mySeat, handNo: h?.handNo ?? 0, bb: BigInt(T.bigBlind), seats,
    board: h?.board ?? [], pot: complete ? 0n : pot, button: h?.button ?? -1, active: h?.phase === 'betting' ? h.toAct : -1,
    complete, street: h?.street ?? '', hole: h ? s.hole : null,
    wins: complete ? h!.payouts.map((p) => ({ seat: p.seat, amount: BigInt(p.amount), best: p.best })) : [],
  };
}

/** The state just before anything happened in `b`'s hand, for animating it from the start. */
function handStart(b: View): View {
  return {
    ...b, board: [], pot: 0n, active: -1, complete: false, street: 'preflop', wins: [],
    seats: b.seats.map((s) => ({ ...s, bet: 0n, swept: 0n, folded: false, shown: null, checkSeq: '' })),
  };
}

/** null = the change cannot be told as a story (joined, skipped hands, changed seat): snap to `b`. */
export function diff(a: View | null, b: View): Step[] | null {
  if (!a || a.tableId !== b.tableId || a.max !== b.max || a.mySeat !== b.mySeat) return null;
  if (a.handNo === b.handNo && b.board.length < a.board.length) return null;
  const out: Step[] = [];
  if (a.handNo !== b.handNo) {
    if (b.handNo !== a.handNo + 1 && a.handNo !== 0) return null;
    if (b.street !== 'preflop' || b.handNo === 0) return null;
    out.push({ t: 'clear' });
    if (a.button !== b.button) out.push({ t: 'button', seat: b.button });
    out.push({ t: 'shuffle' });
    const dealt = b.seats.flatMap((s, i) => (s.dealt ? [i] : []));
    const s0 = handStart(b);
    const key = (i: number) => ((i - b.button - 1 + b.max * 2) % b.max);
    const order = [...dealt].sort((x, y) => key(x) - key(y));
    const live = b.seats;
    const blinds: Step[] = [];
    for (const i of order) if (live[i].bet > 0n && live[i].bet <= b.bb) { blinds.push({ t: 'bet', seat: i, to: live[i].bet, blind: true }); s0.seats[i].bet = live[i].bet; }
    out.push(...blinds, { t: 'deal', order: dealOrder(dealt, b.button, b.max) });
    a = s0;
  }
  // 1. what each player added on the street that `a` was showing
  const streetMoved = b.street !== a.street || (b.complete && !a.complete);
  const from = a.active >= 0 ? a.active : (b.button + 1) % b.max;
  const seatsInOrder = b.seats.map((_, i) => (from + i) % b.max);
  for (const i of seatsInOrder) {
    const x = a.seats[i], y = b.seats[i];
    if (!y.dealt) continue;
    const target = streetMoved ? y.swept - x.swept : y.bet;
    if (target > x.bet) out.push({ t: 'bet', seat: i, to: target });
    else if (y.checkSeq && y.checkSeq !== x.checkSeq && !y.folded) out.push({ t: 'check', seat: i });
    if (y.folded && !x.folded) out.push({ t: 'fold', seat: i });
  }
  if (streetMoved) for (const i of seatsInOrder) {
    const x = a.seats[i], y = b.seats[i];
    if (y.dealt && y.swept - x.swept < x.bet) out.push({ t: 'refund', seat: i, to: y.swept - x.swept });
  }
  // 2. chips to the middle, cards out
  if (streetMoved) {
    const total = b.seats.reduce((s, p) => s + p.swept, 0n);
    if (total > a.pot) out.push({ t: 'sweep', pot: total });
  }
  if (b.board.length > a.board.length) out.push({ t: 'board', from: a.board.length, cards: b.board.slice(a.board.length) });
  if (streetMoved) for (const i of seatsInOrder) if (b.seats[i].bet > 0n) out.push({ t: 'bet', seat: i, to: b.seats[i].bet });
  // 3. the end of the hand
  for (const i of seatsInOrder) { const c = b.seats[i].shown; if (c && !a.seats[i].shown) out.push({ t: 'show', seat: i, cards: c }); }
  if (b.complete && !a.complete && b.wins.length) out.push({ t: 'win', wins: b.wins });
  if (b.active !== a.active || a.handNo !== b.handNo) out.push({ t: 'active', seat: b.active });
  return out;
}
