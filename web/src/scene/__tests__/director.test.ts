import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { type View } from '../diff';
import { Director } from '../director';
import type { ChipField, Deck } from '../pieces';

// The real Director on a table without a GPU.
class FakeCard { pose = { flip: 1 } as Record<string, number>; face = -1; lift = 0; liftTo = 0; dim = 0; dimTo = 0; mesh = { visible: true }; setFace(c: number) { this.face = c; } apply() { /* nothing to draw */ } tick() { return false; } free() { this.mesh.visible = false; } }
const setup = () => {
  const all: FakeCard[] = [], heaps = new Set<unknown>();
  const deck = { take: () => { const c = new FakeCard(); all.push(c); return c; }, collect: () => all.forEach((c) => c.free()) } as unknown as Deck;
  const chips = { heaps, dirty: false, keep: () => undefined, sync: () => false } as unknown as ChipField;
  const d = new Director(deck, chips, new THREE.Mesh(), () => undefined, () => undefined); const settled = vi.fn(); d.onSettled = settled; return { d, settled };
};
const U = 1000000n;
const view = (o: Partial<View> & { bets?: number[]; folded?: number[]; swept?: number }): View => ({
  tableId: 1, max: 6, mySeat: 0, handNo: 1, bb: 100n * U, board: [], pot: BigInt(6 * (o.swept ?? 0)) * U, button: 5, active: -1, complete: false, street: 'preflop', hole: null, wins: [], ...o,
  seats: Array.from({ length: 6 }, (_, i) => ({ occupied: true, stack: 5000n * U, bet: BigInt(o.bets?.[i] ?? 0) * U, swept: BigInt(o.swept ?? 0) * U, dealt: true, folded: !!o.folded?.includes(i), shown: null, checkSeq: '' })),
});
const HOLE: [number, number] = [50, 23], done = view({ handNo: 1, street: 'river', board: [1, 2, 3, 4, 5], swept: 100, complete: true });
const readable = (d: Director) => { const c = d.seats[0].cards; return !!c && c.every((x, i) => x.mesh.visible && x.face === HOLE[i] && x.pose.flip < .5); };
const advance = (d: Director, fps: number, seconds: number) => { for (let i = 0; i < Math.round(fps * seconds); i++) d.tick(1 / fps); };

describe.each([.7, 2, 5, 12, 60, 144])('at %s fps', (fps) => {
  const second = Math.max(1, 1 / fps);
  it('shows my cards within a second of my turn on a fresh deal, with the hole cards arriving late', () => {
    const { d, settled } = setup(); d.update(done, false); d.tick(1 / fps); settled.mockClear();
    const v = view({ handNo: 2, bets: [0, 50, 100, 300], active: 0 }); d.update(v, true); advance(d, fps, Math.max(.3, 1 / fps)); d.update({ ...v, hole: HOLE }, true); advance(d, fps, Math.max(.75, 1 / fps)); // about 1.05 s after the news, or two frames
    expect(readable(d)).toBe(true); expect(d.active).toBe(0); for (const s of d.seats) expect(s.cards).toHaveLength(2); expect(d.seats[3].bet.amount).toBe(300n * U); expect(settled).toHaveBeenCalled();
  });
  it('matches the board within a second when a street comes with my turn', () => {
    const { d } = setup(); d.update(view({ bets: [300, 300, 300, 300, 300, 100], active: 5, hole: HOLE }), false);
    d.update(view({ street: 'turn', board: [7, 8, 9, 10], swept: 300, active: 0, hole: HOLE }), true); advance(d, fps, second + 1 / fps);
    expect(d.board.map((c) => c.face)).toEqual([7, 8, 9, 10]); expect(d.pot.amount).toBe(1800n * U); expect(readable(d)).toBe(true); expect(d.idle).toBe(true);
  });
  it('keeps up with a burst of snapshots', () => {
    const { d } = setup(); d.update(done, false); const b = [0, 50, 100, 0, 0, 0]; let last = view({ handNo: 2, bets: b, active: 3, hole: HOLE }); d.update(last, true);
    for (const s of [3, 4, 5]) { advance(d, fps, Math.max(.2, 1 / fps)); b[s] = 100; last = view({ handNo: 2, bets: [...b], active: (s + 1) % 6, hole: HOLE }); d.update(last, true); }
    advance(d, fps, second + 1 / fps); expect(readable(d)).toBe(true); expect(d.seats.map((s) => s.bet.amount)).toEqual(last.seats.map((s) => s.bet)); expect(d.active).toBe(0);
  });
});
it('a slow deal still plays naturally when nobody waits on me', () => {
  const { d, settled } = setup(); d.update(done, false); d.tick(.016); settled.mockClear(); d.update(view({ handNo: 2, bets: [0, 50, 100], active: 3, hole: HOLE }), true); advance(d, 60, 1); expect(settled).not.toHaveBeenCalled(); advance(d, 60, 4); expect(settled).toHaveBeenCalledTimes(1); expect(readable(d)).toBe(true);
});
