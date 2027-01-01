// Turns the node's record of a private game into readable text. Every private game has its own
// record, kept apart from public tables and from other private games.
import { big, chips, clean, who } from './format';
import type { LogLine } from './handLog';

export interface RoomPlayer { seat: number; address: string; name: string; stack: string }
export interface RoomEvent { kind: string; hand?: number; seat: number; address?: string; name?: string; amount: string; text?: string; cards?: number[]; allIn?: boolean; players?: RoomPlayer[] }
export interface RoomRecord { height: number; timeMs: number; events: RoomEvent[] }
export interface RoomSummary { id: number; name: string; smallBlind: string; bigBlind: string; maxSeats: number; creator: string; startedMs: number; lastMs: number; hands: number; open: boolean }
export interface RoomPage { from: number; total: number; lines: RoomRecord[] }

/** A hand, or what happened between two hands (hand 0). */
export interface RoomSection { key: string; hand: number; timeMs: number; lines: LogLine[] }

const STREET: Record<number, string> = { 3: 'Flop', 4: 'Turn', 5: 'River' };

export function roomSections(records: RoomRecord[]): RoomSection[] {
  const out: RoomSection[] = [];
  let board = 0, start = new Map<string, bigint>();
  for (const r of records) for (const [i, e] of r.events.entries()) {
    const hand = e.hand ?? 0;
    let s = out.at(-1);
    if (!s || s.hand !== hand) { s = { key: `${r.height}:${i}`, hand, timeMs: r.timeMs, lines: [] }; out.push(s); }
    const name = who(e.name, e.address ?? '') || `Seat ${e.seat + 1}`, sum = chips(e.amount), all = e.allIn ? ' and is all in' : '';
    const add = (text: string, cards?: number[], strong?: boolean) => s!.lines.push({ text, ...(cards ? { cards } : {}), ...(strong ? { strong } : {}) });
    switch (e.kind) {
      case 'open': add(`${name} opened the room`); break;
      case 'join': add(`${name} sits down in seat ${e.seat + 1} with ${sum}`); break;
      case 'leave': add(`${name} leaves with ${sum}`); break;
      case 'leaving': add(`${name} will leave after this hand`); break;
      case 'topup': add(`${name} adds ${sum}`); break;
      case 'sitout': add(`${name} sits out`); break;
      case 'back': add(`${name} is back`); break;
      case 'hand':
        board = 0; start = new Map(e.players?.map((p) => [p.address, big(p.stack)]));
        add(`Dealt in: ${e.players?.map((p) => `${who(p.name, p.address)} ${chips(p.stack)}`).join(', ')}`); break;
      case 'button': add(`${name} has the button`); break;
      case 'sb': add(`${name} posts the small blind, ${sum}${all}`); break;
      case 'bb': add(`${name} posts the big blind, ${sum}${all}`); break;
      case 'post': add(`${name} posts a blind to come in, ${sum}${all}`); break;
      case 'timeout': add(`${name} runs out of time`); break;
      case 'fold': add(`${name} folds`); break;
      case 'check': add(`${name} checks`); break;
      case 'call': add(`${name} calls ${sum}${all}`); break;
      case 'bet': add(`${name} bets ${sum}${all}`); break;
      case 'raise': add(`${name} raises to ${sum}${all}`); break;
      case 'board': board += e.cards?.length ?? 0; add(STREET[board] ?? 'Board', e.cards); break;
      case 'show': add(`${name} shows`, e.cards); break;
      case 'win': add(`${name} wins ${sum}${e.text ? ` with ${clean(e.text, 60)}` : ''}`, undefined, true); break;
      case 'void': add('The hand was cancelled and everyone got their chips back'); break;
      case 'end': {
        const moves = (e.players ?? []).filter((p) => start.has(p.address)).map((p) => { const d = big(p.stack) - start.get(p.address)!; return d === 0n ? null : `${who(p.name, p.address)} ${d > 0n ? '+' : '−'}${chips(d > 0n ? d : -d)}`; }).filter(Boolean);
        if (moves.length) add(`Result: ${moves.join(', ')}`);
        break;
      }
    }
  }
  return out;
}

const SUIT = 'cdhs', RANK = '23456789TJQKA';
const card = (c: number): string => `${RANK[c % 13] ?? '?'}${SUIT[Math.floor(c / 13)] ?? '?'}`;

/** The whole game as a text file, oldest first. */
export function roomText(title: string, records: RoomRecord[]): string {
  const when = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
  return [`${title}, private game. Times are UTC.`, ...roomSections(records).map((s) =>
    [`${when(s.timeMs)}  ${s.hand ? `Hand ${s.hand}` : 'Between hands'}`, ...s.lines.map((l) => `  ${l.text}${l.cards ? `: ${l.cards.map(card).join(' ')}` : ''}`)].join('\n'))].join('\n\n') + '\n';
}
