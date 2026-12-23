import { describe, expect, it } from 'vitest';
import type { Table } from '../../types';
import { DENOMS, UNIT, breakdown, columns } from '../chipmath';
import { diff, toView, type Step, type View } from '../diff';
import { CARD_H, CARD_W, CHIP_R, L, R_FELT, boardPose, dealOrder, deckPose, gapFracs, muckPose, ovalAt, ovalPerimeter, seatLayout, slotOf } from '../layout';
import { governScale, guessQuality } from '../quality';

const sum = (c: number[]) => c.reduce((s, d) => s + DENOMS[d].value, 0n);
describe('chip breakdown', () => {
  it('is exact down to the smallest chip for ordinary amounts', () => {
    for (const a of [1n, 7n, 25n, 99n, 150n, 1234n, 9999n, 10000n, 123456n]) for (const t of [0, 10, 26]) expect(sum(breakdown(a * UNIT, t))).toBe(a * UNIT);
    expect(sum(breakdown(1_550_000n))).toBe(1_500_000n);
  });
  it('shows something for dust and nothing for zero', () => { expect(breakdown(0n)).toEqual([]); expect(breakdown(5n)).toEqual([0]); });
  it('grows towards the target without going under the floor', () => {
    const c = breakdown(10000n * UNIT, 26, 50n * UNIT); expect(c.length).toBeGreaterThanOrEqual(20); expect(c.length).toBeLessThanOrEqual(31); expect(sum(c)).toBe(10000n * UNIT);
    expect(Math.min(...c.map((d) => Number(DENOMS[d].value / UNIT)))).toBeGreaterThanOrEqual(100);
  });
  it('is sorted, deterministic and capped', () => {
    const c = breakdown(987654321n * UNIT, 20, UNIT, 60); expect(c.length).toBeLessThanOrEqual(60); expect([...c].sort((a, b) => b - a)).toEqual(c); expect(breakdown(987654321n * UNIT, 20, UNIT, 60)).toEqual(c);
  });
  it('columns keep every chip and respect the height', () => {
    const c = breakdown(15375n * UNIT, 30); for (const by of [true, false]) { const k = columns(c, 9, by); expect(k.flat().length).toBe(c.length); expect(Math.max(...k.map((x) => x.length))).toBeLessThanOrEqual(9); }
  });
});

describe('layout', () => {
  it('walks the oval once', () => {
    const P = ovalPerimeter(R_FELT); let len = 0, p = ovalAt(0, R_FELT); expect(p.z).toBeCloseTo(R_FELT); expect(ovalAt(P / 4, R_FELT).x).toBeCloseTo(-L - R_FELT);
    for (let i = 1; i <= 2000; i++) { const q = ovalAt(P * i / 2000, R_FELT); len += Math.hypot(q.x - p.x, q.z - p.z); expect(Math.hypot(q.nx, q.nz)).toBeCloseTo(1); p = q; } expect(len).toBeCloseTo(P, 2);
  });
  it('puts me at the near side and my left neighbour on the left', () => {
    for (let max = 2; max <= 6; max++) for (let me = 0; me < max; me++) { expect(slotOf(me, me, max)).toBe(0); expect(seatLayout(0, max).cards[0].z).toBeGreaterThan(.2); if (max > 2) expect(seatLayout(slotOf((me + 1) % max, me, max), max).bet.x).toBeLessThan(0); }
    expect(slotOf(3, -1, 6)).toBe(3);
  });
  it('nothing overlaps: board, deck, muck, seats, bets and stacks', () => {
    const r = CARD_W * .62;
    for (let max = 2; max <= 6; max++) {
      const spots = Array.from({ length: max }, (_, s) => seatLayout(s, max)), fixed = [deckPose(), muckPose()];
      for (const s of spots) {
        for (const c of s.cards) { if (s.slot) for (const f of fixed) expect(Math.hypot(c.x - f.x, c.z - f.z)).toBeGreaterThan(CARD_H * .8); }
        for (let i = 0; i < 5; i++) { const b = boardPose(i); const dx = Math.abs(b.x - s.bet.x) - CARD_W / 2, dz = Math.abs(b.z - s.bet.z) - CARD_H / 2; expect(Math.max(dx, dz)).toBeGreaterThan(CHIP_R * .9); }
        for (const f of fixed) { expect(Math.hypot(s.bet.x - f.x, s.bet.z - f.z)).toBeGreaterThan(r + CHIP_R * .9); expect(Math.hypot(s.stacks.x - f.x, s.stacks.z - f.z)).toBeGreaterThan(CARD_H * .6 + CHIP_R); }
        for (const o of spots) if (o !== s) { expect(Math.hypot(o.stacks.x - s.cards[0].x, o.stacks.z - s.cards[0].z)).toBeGreaterThan(.12); expect(Math.hypot(o.bet.x - s.bet.x, o.bet.z - s.bet.z)).toBeGreaterThan(CHIP_R * 4); }
      }
      expect(gapFracs(max)).toHaveLength(max);
    }
  });
  it('deals from the left of the button, two rounds', () => {
    expect(dealOrder([0, 1, 3, 5], 3, 6).map((d) => d.seat)).toEqual([5, 0, 1, 3, 5, 0, 1, 3]); expect(dealOrder([0, 1], 0, 2)[0]).toEqual({ seat: 1, card: 0 });
  });
});

const u = (n: number) => String(n * 1e6);
type O = { no?: number; street?: 'preflop' | 'flop' | 'turn' | 'river'; phase?: 'betting' | 'complete'; bets?: number[]; swept?: number[]; folded?: number[]; board?: number; toAct?: number; checks?: number[]; shown?: number[]; win?: number; stacks?: number[] };
const table = (o: O): Table => ({
  id: 1, name: '', smallBlind: u(50), bigBlind: u(100), maxSeats: 3, minBuyIn: '0', maxBuyIn: '0', turnMs: 1, seated: 3, handNo: o.no ?? 1, creator: '', clockMs: 0, nextHandAtMs: 0,
  seats: [0, 1, 2].map((i) => ({ seat: i, address: '', name: '', stack: u(1000), sittingOut: false, leaving: false, isBot: false })),
  hand: { handNo: o.no ?? 1, seq: 0, phase: o.phase ?? 'betting', street: o.street ?? 'preflop', button: 0, sbSeat: 1, bbSeat: 2, board: [1, 2, 3, 4, 5].slice(0, o.board ?? 0), toAct: o.phase === 'complete' ? -1 : o.toAct ?? 0, deadlineMs: 0, currentBet: '0', minRaise: '0',
    players: [0, 1, 2].map((i) => ({ seat: i, stack: u(o.stacks?.[i] ?? 1000), streetBet: u(o.bets?.[i] ?? 0), committed: u((o.bets?.[i] ?? 0) + (o.swept?.[i] ?? 0)), folded: !!o.folded?.includes(i), allIn: false, lastAction: o.checks?.includes(i) ? { kind: 'check', amount: '0' } : null })),
    pots: [], legal: null, payouts: o.win === undefined ? [] : [{ seat: o.win, amount: u(1), handName: '', best: [1, 2] }], shown: Object.fromEntries((o.shown ?? []).map((i) => [String(i), [20 + i, 30 + i] as [number, number]])), commitments: [] },
});
const V = (o: O, seat = 0): View => toView({ table: table(o), mySeat: seat, hole: null })!;
const kinds = (s: Step[] | null) => s!.map((x) => x.t + ('seat' in x ? x.seat : ''));

describe('snapshot diff', () => {
  const blinds: O = { bets: [0, 50, 100] };
  it('snaps when there is no story to tell', () => {
    expect(diff(null, V(blinds))).toBeNull(); expect(diff(V(blinds), V({ ...blinds, no: 4 }))).toBeNull(); expect(diff(V(blinds, 0), V(blinds, 1))).toBeNull(); expect(diff(V(blinds), V({ no: 2, street: 'flop', board: 3 }))).toBeNull();
  });
  it('is empty for the same snapshot', () => { expect(diff(V(blinds), V(blinds))).toEqual([]); });
  it('plays a new hand in table order', () => { expect(kinds(diff(V({ no: 1, street: 'river', board: 5, phase: 'complete', win: 0 }), V({ no: 2, ...blinds })))).toEqual(['clear', 'shuffle', 'bet1', 'bet2', 'deal', 'active0']); });
  it('calls, then sweeps, then deals the flop', () => {
    const s = diff(V({ bets: [100, 50, 100], toAct: 1 }), V({ street: 'flop', board: 3, swept: [100, 100, 100], toAct: 1 }))!; expect(kinds(s)).toEqual(['bet1', 'sweep', 'board']); expect(s[1]).toEqual({ t: 'sweep', pot: 300n * UNIT });
  });
  it('fold, check and raise', () => {
    expect(kinds(diff(V({ ...blinds, toAct: 0 }), V({ ...blinds, folded: [0], toAct: 1 })))).toEqual(['fold0', 'active1']);
    expect(kinds(diff(V({ street: 'flop', board: 3, toAct: 1 }), V({ street: 'flop', board: 3, toAct: 2, checks: [1] })))).toEqual(['check1', 'active2']);
    expect(diff(V({ ...blinds, toAct: 0 }), V({ bets: [300, 50, 100], toAct: 1 }))![0]).toEqual({ t: 'bet', seat: 0, to: 300n * UNIT });
  });
  it('returns an uncalled bet before the sweep', () => {
    const s = diff(V({ street: 'turn', board: 4, swept: [100, 100, 0], bets: [500, 0, 0], folded: [2], toAct: 1 }), V({ street: 'turn', board: 4, phase: 'complete', swept: [100, 100, 0], folded: [1, 2], win: 0 }));
    expect(kinds(s)).toEqual(['fold1', 'refund0', 'win', 'active-1']);
  });
  it('all-in runout in one jump keeps the order: bets, sweep, board, show, win', () => {
    const s = diff(V({ bets: [100, 50, 100], toAct: 1 }), V({ street: 'river', board: 5, phase: 'complete', swept: [900, 900, 100], folded: [2], shown: [0, 1], win: 0 }));
    expect(kinds(s)).toEqual(['bet1', 'fold2', 'bet0', 'sweep', 'board', 'show1', 'show0', 'win', 'active-1']);
  });
});

describe('quality', () => {
  it('guesses from the renderer string', () => {
    expect(guessQuality('ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 Direct3D11)', false, 16)).toBe('ultra'); expect(guessQuality('ANGLE (NVIDIA GeForce GTX 1660)', false, 8)).toBe('high'); expect(guessQuality('ANGLE (Intel(R) Iris(R) Xe Graphics)', false, 8)).toBe('medium'); expect(guessQuality('Google SwiftShader', false, 32)).toBe('low'); expect(guessQuality('Adreno 740', true, 8)).toBe('medium');
  });
  it('steps resolution with hysteresis', () => { expect(governScale(0, 30)).toBe(1); expect(governScale(2, 90)).toBe(2); expect(governScale(1, 15)).toBe(1); expect(governScale(1, 9)).toBe(0); });
});
