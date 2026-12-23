import { describe, expect, it } from 'vitest';
import type { Hand, Table } from '../types';
import { describeHand, evaluate } from './cards';
import { chips, clean, parseChips, short } from './format';
import { advanceLog } from './handLog';
import { raisePresets } from './betting';

const c = (s: string): number => '23456789TJQKA'.indexOf(s[0]!) + 13 * 'cdhs'.indexOf(s[1]!);
const h = (s: string) => evaluate(s.split(' ').map(c));

describe('evaluate', () => {
  it.each([
    ['As Ks Qs Js Ts 2c 2d', 'Royal Flush'], ['Ah 2h 3h 4h 5h Kd Kc', 'Straight Flush, Five High'], ['6c 6d 6h 6s Ac Ad Ah', 'Four of a Kind, Sixes'],
    ['Kc Kd Kh Ts Tc Th 2d', 'Full House, Kings over Tens'], ['2h 9h Jh 4h Kh Ks Kd', 'Flush, King High'], ['Ac 2d 3h 4s 5c Kd Kc', 'Straight, Five High'],
    ['Tc Jd Qh Ks Ac 2d 2c', 'Straight, Ace High'], ['7c 7d 7h Ks 2c 3d 9h', 'Three of a Kind, Sevens'], ['Kc Kd 7h 7s 2c 2d Ah', 'Two Pair, Kings and Sevens'],
    ['Ac Ad 7h 8s 2c 3d Jh', 'Pair of Aces'], ['Ac Jd 9h 7s 2c 3d 5h', 'High Card, Ace'],
  ])('%s is %s', (cards, name) => expect(h(cards).name).toBe(name));
  it('orders hands', () => {
    expect(h('Ac 2d 3h 4s 5c 9d 9c').score).toBeLessThan(h('2d 3h 4s 5c 6d 9d 9c').score);
    expect(h('Kc Kd 7h 7s Ac').score).toBeGreaterThan(h('Kc Kd 7h 7s Qc').score);
    expect(h('2c 2d 2h 3s 3c').score).toBeGreaterThan(h('Ah Kh Qh Jh 9h').score);
    expect(h('Kc Kd 7h 7s 2c 2d Ah').best).toEqual(['Kd', 'Kc', '7s', '7h', 'Ah'].map(c));
  });
  it('names starting hands', () => {
    expect(describeHand([c('9c'), c('Ac')], [])).toBe('Ace Nine suited');
    expect(describeHand([c('9c'), c('9d')], [])).toBe('Pair of Nines');
  });
});

describe('amounts', () => {
  it('formats exactly', () => {
    expect(chips('1234567890000')).toBe('1,234,567.89');
    expect(chips('1')).toBe('0.000001');
    expect(chips('9007199254740993000000')).toBe('9,007,199,254,740,993');
    expect(chips('<b>')).toBe('0');
    expect(short('12540000000')).toBe('12.5K');
    expect(short('9999000000')).toBe('9,999');
    expect(short('3200000000000')).toBe('3.2M');
  });
  it('parses exactly', () => {
    expect(parseChips('1,250.5')).toBe(1_250_500_000n);
    expect(parseChips('.000001')).toBe(1n);
    for (const bad of ['', '.', '1e3', '-1', '1.0000001', 'abc']) expect(parseChips(bad)).toBeNull();
  });
  it('strips direction overrides from names', () => expect(clean('a\u202Eb\u0000c\n')).toBe('abc'));
});

const U = (n: number) => String(n * 1_000_000);
const player = (seat: number, o: Partial<Hand['players'][number]> = {}) => ({ seat, stack: U(100), streetBet: '0', committed: '0', folded: false, allIn: false, lastAction: null, ...o });
const hand = (o: Partial<Hand>): Hand => ({ handNo: 1, seq: 0, phase: 'betting', street: 'preflop', button: 0, sbSeat: 0, bbSeat: 1, board: [], toAct: 0, deadlineMs: 0, currentBet: U(2), minRaise: U(2), players: [], pots: [], legal: null, payouts: [], shown: {}, commitments: [], ...o });
const table = (hd: Hand): Table => ({ id: 1, name: 'T', smallBlind: U(1), bigBlind: U(2), maxSeats: 2, minBuyIn: U(40), maxBuyIn: U(200), turnMs: 20000, seated: 2, handNo: 1, creator: '', clockMs: 0, nextHandAtMs: 0, hand: hd,
  seats: ['Ann', 'Bo'].map((name, seat) => ({ seat, address: 'x', name, stack: U(100), sittingOut: false, leaving: false, isBot: false })) });

it('writes the story of a hand', () => {
  const t1 = table(hand({ players: [player(0, { streetBet: U(1), committed: U(1) }), player(1, { streetBet: U(2), committed: U(2) })] }));
  const t2 = table(hand({ seq: 1, toAct: 1, players: [player(0, { streetBet: U(6), committed: U(6), lastAction: { kind: 'raise', amount: U(6) } }), player(1, { streetBet: U(2), committed: U(2) })] }));
  const t3 = table(hand({ seq: 2, phase: 'awaitBoard', toAct: -1, players: [player(0, { committed: U(6) }), player(1, { committed: U(6) })] }));
  const t4 = table(hand({ seq: 3, street: 'flop', board: [1, 2, 3], toAct: 1, players: t3.hand!.players }));
  const t5 = table(hand({ seq: 4, street: 'flop', board: [1, 2, 3], toAct: 0, players: t3.hand!.players }));
  const t6 = table(hand({ seq: 5, street: 'flop', board: [1, 2, 3], phase: 'complete', toAct: -1, players: [player(0, { committed: U(6), folded: true }), player(1, { committed: U(6) })], payouts: [{ seat: 1, amount: U(12), handName: '', best: [] }] }));
  let log = advanceLog([], null, t1);
  for (const [a, b] of [[t1, t2], [t2, t3], [t3, t4], [t4, t5], [t5, t6], [t6, t6]] as const) log = advanceLog(log, a, b);
  expect(log[0]!.lines.map((l) => l.text)).toEqual([
    'Ann posts the small blind', 'Bo posts the big blind', 'Ann raises to 6', 'Bo calls 4', 'Flop', 'Bo checks', 'Ann folds', 'Bo wins 12',
  ]);
});

it('raise presets stay legal and size by the pot after calling', () => {
  const hd = hand({ currentBet: U(10), toAct: 1, legal: { canCheck: false, callAmount: U(8), canRaise: true, minRaiseTo: U(18), maxRaiseTo: U(60) },
    players: [player(0, { streetBet: U(10), committed: U(10) }), player(1, { streetBet: U(2), committed: U(2) })] });
  const p = Object.fromEntries(raisePresets(hd).map((x) => [x.label, x.to]));
  expect(p['Pot']).toBe(30_000_000n); // 10 + (12 + 8)
  expect(p['½']).toBe(20_000_000n);
  expect(p['Min']).toBe(18_000_000n);
  expect(p['All in']).toBe(60_000_000n);
});
