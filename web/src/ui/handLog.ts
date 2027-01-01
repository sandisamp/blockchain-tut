// Turns successive table states into a readable hand history.
import type { Hand, HandPlayer, Table } from '../types';
import { big, chips, who } from './format';

export interface LogLine { text: string; cards?: number[]; strong?: boolean }
export interface LogHand { tableId: number; handNo: number; lines: LogLine[]; done: boolean }

const KEEP = 40;
const VERB: Record<string, string> = { fold: 'folds', check: 'checks', call: 'calls', bet: 'bets', raise: 'raises to' };

export function seatName(t: Table, seat: number): string {
  const s = t.seats[seat];
  return s ? who(s.name, s.address) : `Seat ${seat + 1}`;
}

function describe(name: string, was: HandPlayer, now: HandPlayer, acted: boolean, streetMoved: boolean): string | null {
  const put = big(now.committed) - big(was.committed);
  const allIn = now.allIn && !was.allIn ? ' and is all in' : '';
  if (now.folded && !was.folded) return `${name} folds`;
  if (put > 0n) {
    const a = now.lastAction;
    if (a && !streetMoved && (a.kind === 'bet' || a.kind === 'raise')) return `${name} ${VERB[a.kind]} ${chips(now.streetBet)}${allIn}`;
    return `${name} calls ${chips(put)}${allIn}`;
  }
  // Uncalled chips came back, or a free check: only the seat that was to act did anything.
  if (acted) return big(now.committed) < big(was.committed) ? null : `${name} checks`;
  return null;
}

export function advanceLog(log: LogHand[], prev: Table | null, next: Table): LogHand[] {
  const h = next.hand;
  if (!h) return log;
  const old: Hand | null = prev && prev.id === next.id && prev.hand?.handNo === h.handNo ? prev.hand : null;
  if (old && old.seq === h.seq && old.phase === h.phase) return log;

  const at = log.findIndex((l) => l.handNo === h.handNo && l.tableId === next.id);
  const entry: LogHand = at >= 0 ? { ...log[at]!, lines: [...log[at]!.lines] } : { tableId: next.id, handNo: h.handNo, lines: [], done: false };
  if (entry.done) return log;
  const add = (l: LogLine) => entry.lines.push(l);

  if (at < 0) {
    for (const [seat, label] of [[h.sbSeat, 'small'], [h.bbSeat, 'big']] as const) {
      const p = h.players.find((x) => x.seat === seat);
      if (p) add({ text: `${seatName(next, seat)} posts the ${label} blind` });
    }
    for (const p of h.players) if (p.lastAction?.kind === 'post') add({ text: `${seatName(next, p.seat)} posts a blind to come in` });
  }
  if (old) {
    const start = Math.max(0, old.players.findIndex((p) => p.seat === old.toAct));
    for (let k = 0; k < old.players.length; k++) {
      const was = old.players[(start + k) % old.players.length]!;
      const now = h.players.find((p) => p.seat === was.seat);
      if (!now) continue;
      const line = describe(seatName(next, was.seat), was, now, was.seat === old.toAct && h.seq > old.seq, old.street !== h.street || h.phase !== 'betting');
      if (line) add({ text: line });
    }
  }
  const before = old?.board.length ?? 0;
  for (const [from, to, label] of [[0, 3, 'Flop'], [3, 4, 'Turn'], [4, 5, 'River']] as const) {
    if (before <= from && h.board.length >= to) add({ text: label, cards: h.board.slice(from, to) });
  }
  for (const [seat, cards] of Object.entries(h.shown)) if (!old?.shown[seat]) add({ text: `${seatName(next, Number(seat))} shows`, cards: [...cards] });
  if (h.phase === 'complete') {
    for (const p of h.payouts) add({ text: `${seatName(next, p.seat)} wins ${chips(p.amount)}${p.handName ? ` with ${p.handName}` : ''}`, strong: true });
    entry.done = true;
  }
  const out = at >= 0 ? log.map((l, i) => (i === at ? entry : l)) : [entry, ...log];
  return out.slice(0, KEEP);
}
