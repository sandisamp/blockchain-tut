import { describe, expect, it } from 'vitest';
import type { Hand, Table } from '../types';
import { describeHand, evaluate } from './cards';
import { chips, clean, parseChips, short } from './format';
import { advanceLog } from './handLog';
import { raisePresets } from './betting';
import { roomSections, roomText, type RoomEvent } from './roomLog';
import { HANDS, odds, percent, score } from './odds';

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

describe('odds', () => {
  const cards = (s: string) => s.split(' ').filter(Boolean).map(c);
  let x = 1; const rnd = () => { x = (x * 48271) % 2147483647; return x / 2147483647; }; // repeatable
  it('ranks hands like the label does', () => {
    for (let i = 0; i < 3000; i++) {
      const d = Array.from({ length: 52 }, (_, k) => k).sort(() => rnd() - 0.5);
      const a = d.slice(0, 7), b = d.slice(7, 14);
      expect(Math.sign(score(a) - score(b))).toBe(Math.sign(evaluate(a).score - evaluate(b).score));
    }
  });
  it('shows examples of what it names, best first', () => {
    const s = HANDS.map((k) => { const v = evaluate(k.cards); expect(new Set(k.cards).size).toBe(5); expect(v.name.toLowerCase()).toContain(k.name.toLowerCase()); return v.score; });
    expect(s).toEqual([...s].sort((a, b) => b - a));
  });
  it.each([ // published hold'em equities against random hands
    ['As Ah', 1, 0.852], ['As Ah', 5, 0.493], ['7c 2d', 1, 0.317], ['Ks Qs', 2, 0.455],
  ])('%s against %i', (hole, n, win) => expect(Math.abs(odds(cards(hole), [], n, 40_000, rnd).win - win)).toBeLessThan(0.02));
  it('is certain when it should be', () => {
    const royal = odds(cards('As Ks'), cards('Qs Js Ts 2c 2d'), 5, 500, rnd);
    expect([royal.win, royal.makes[9]]).toEqual([1, 1]);
    expect(odds(cards('2c 3d'), cards('As Ks Qs Js Ts'), 3, 500, rnd).tie).toBe(1);
  });
  it('counts a flush draw on the turn', () => expect(Math.abs(odds(cards('As 9s'), cards('Ks 4s 7d 2c'), 1, 40_000, rnd).makes[5]! - 9 / 46)).toBeLessThan(0.01));
  it('rounds honestly', () => expect([0, 0.004, 0.5, 0.996, 1].map(percent)).toEqual(['0%', '<1%', '50%', '>99%', '100%']));
});

describe('private game history', () => {
  const e = (kind: string, p: Partial<RoomEvent> = {}): RoomEvent => ({ kind, seat: 0, amount: '0', name: 'Ann', address: 'a', ...p });
  const ps = (a: string, b: string) => [{ seat: 0, address: 'a', name: 'Ann', stack: a }, { seat: 1, address: 'b', name: 'Bob', stack: b }];
  const records = [
    { height: 1, timeMs: 0, events: [e('open'), e('join', { amount: '5000000' })] },
    { height: 2, timeMs: 1000, events: [e('hand', { hand: 1, players: ps('5000000', '5000000') }), e('board', { hand: 1, cards: [0, 13, 26] })] },
    { height: 3, timeMs: 2000, events: [e('board', { hand: 1, cards: [12] }), e('raise', { hand: 1, amount: '2000000', allIn: true }), e('win', { hand: 1, amount: '4000000' }), e('end', { hand: 1, players: ps('7000000', '3000000') }), e('leave', { amount: '7000000' })] },
  ];
  it('groups by hand across blocks', () => {
    const s = roomSections(records);
    expect(s.map((x) => x.hand)).toEqual([0, 1, 0]);
    expect(s[1]!.lines.map((l) => l.text)).toEqual(['Dealt in: Ann 5, Bob 5', 'Flop', 'Turn', 'Ann raises to 2 and is all in', 'Ann wins 4', 'Result: Ann +2, Bob −2']);
  });
  it('writes a text file', () => expect(roomText('Back Room', records)).toContain('Hand 1\n  Dealt in: Ann 5, Bob 5\n  Flop: 2c 2d 2h\n  Turn: Ac'));
});
