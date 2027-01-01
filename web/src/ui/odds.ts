// Chances for my own hand, worked out in this browser. It knows only what I can see: my two cards,
// the board, and how many opponents are still in. Their cards are treated as random.
const bits = (m: number): number => { let n = 0; for (; m; m &= m - 1) n++; return n; };
const top = (m: number): number => 31 - Math.clz32(m);

function straightTop(m: number): number {
  let x = (m << 1) | ((m >> 12) & 1); // bit 0 is the low ace
  x &= (x >> 1) & (x >> 2) & (x >> 3) & (x >> 4);
  return x ? top(x) + 3 : -1;
}
/** The n highest ranks of m after the ranks already placed, as five 4-bit places. */
function kickers(m: number, n: number, prefix = 0, used = 0): number {
  for (let i = 0; i < n; i++) { const r = top(m); m &= ~(1 << r); prefix = (prefix << 4) | r; }
  return prefix << (4 * (5 - used - n));
}
const suits = new Int32Array(4);

/** Strength of the best five of seven cards, as in engine/eval.go. The category is score >> 20. */
export function score(a: ArrayLike<number>): number {
  suits.fill(0);
  for (let i = 0; i < a.length; i++) { const x = a[i]!, s = (x / 13) | 0; suits[s]! |= 1 << (x - s * 13); }
  const [c, d, h, s] = suits as unknown as [number, number, number, number];
  const all = c | d | h | s;
  let flush = 0;
  for (let i = 0; i < 4; i++) if (bits(suits[i]!) >= 5) flush = suits[i]!;
  if (flush) { const t = straightTop(flush); if (t >= 0) return (8 << 20) | (t << 16); }
  const two = (c & d) | (c & h) | (c & s) | (d & h) | (d & s) | (h & s);
  const three = (c & d & h) | (c & d & s) | (c & h & s) | (d & h & s);
  const four = c & d & h & s;
  if (four) { const q = top(four); return (7 << 20) | kickers(all & ~(1 << q), 1, q, 1); }
  if (three) { const t = top(three), rest = two & ~(1 << t); if (rest) return (6 << 20) | (t << 16) | (top(rest) << 12); }
  if (flush) return (5 << 20) | kickers(flush, 5);
  const t = straightTop(all);
  if (t >= 0) return (4 << 20) | (t << 16);
  if (three) { const r = top(three); return (3 << 20) | kickers(all & ~(1 << r), 2, r, 1); }
  if (two) {
    const p = top(two), rest = two & ~(1 << p);
    if (rest) { const q = top(rest); return (2 << 20) | kickers(all & ~((1 << p) | (1 << q)), 1, (p << 4) | q, 2); }
    return (1 << 20) | kickers(all & ~(1 << p), 3, p, 1);
  }
  return kickers(all, 5);
}

/** Hand kinds from best to worst. `cat` is the category in a score; 9 is a royal flush. */
export const HANDS: { cat: number; name: string; what: string; cards: number[] }[] = [
  { cat: 9, name: 'Royal flush', what: 'Ten to ace, all one suit', cards: [51, 50, 49, 48, 47] },
  { cat: 8, name: 'Straight flush', what: 'Five in a row, all one suit', cards: [33, 32, 31, 30, 29] },
  { cat: 7, name: 'Four of a kind', what: 'Four cards of one rank', cards: [49, 36, 23, 10, 4] },
  { cat: 6, name: 'Full house', what: 'Three of a kind and a pair', cards: [50, 37, 24, 34, 8] },
  { cat: 5, name: 'Flush', what: 'Five cards of one suit', cards: [25, 22, 20, 17, 14] },
  { cat: 4, name: 'Straight', what: 'Five in a row; the ace can be high or low', cards: [46, 32, 18, 4, 42] },
  { cat: 3, name: 'Three of a kind', what: 'Three cards of one rank', cards: [44, 31, 18, 11, 1] },
  { cat: 2, name: 'Two pair', what: 'Two different pairs', cards: [48, 35, 21, 8, 51] },
  { cat: 1, name: 'Pair', what: 'Two cards of one rank', cards: [51, 38, 21, 5, 41] },
  { cat: 0, name: 'High card', what: 'Nothing else; the highest card counts', cards: [51, 36, 20, 5, 40] },
];

/** All values are fractions from 0 to 1. `makes[cat]` is how often I end up with that kind of hand. */
export interface Odds { win: number; tie: number; lose: number; makes: number[] }

export function odds(hole: readonly number[], board: readonly number[], opponents: number, samples = 12_000, random: () => number = Math.random): Odds {
  const seen = new Set([...hole, ...board]);
  const deck = Array.from({ length: 52 }, (_, i) => i).filter((c) => !seen.has(c));
  const toCome = 5 - board.length, draw = toCome + 2 * opponents;
  const mine = [...hole, ...board, 0, 0, 0, 0, 0].slice(0, 7), theirs = [...mine];
  const makes = new Array<number>(10).fill(0);
  let win = 0, tie = 0;
  for (let n = 0; n < samples; n++) {
    for (let i = 0; i < draw; i++) { // a partial shuffle deals the unseen cards
      const j = i + ((random() * (deck.length - i)) | 0), x = deck[i]!;
      deck[i] = deck[j]!; deck[j] = x;
    }
    for (let i = 0; i < toCome; i++) mine[2 + board.length + i] = deck[i]!;
    for (let i = 2; i < 7; i++) theirs[i] = mine[i]!;
    const me = score(mine);
    makes[me >> 16 === (8 << 4 | 12) ? 9 : me >> 20]!++;
    let best = 0;
    for (let o = 0; o < opponents; o++) {
      theirs[0] = deck[toCome + 2 * o]!; theirs[1] = deck[toCome + 2 * o + 1]!;
      best = Math.max(best, score(theirs));
    }
    if (opponents === 0 || me > best) win++; else if (me === best) tie++;
  }
  return { win: win / samples, tie: tie / samples, lose: (samples - win - tie) / samples, makes: makes.map((x) => x / samples) };
}

export function percent(p: number): string {
  if (p === 0) return '0%';
  if (p < 0.01) return '<1%';
  return p > 0.99 && p < 1 ? '>99%' : `${Math.round(p * 100)}%`;
}
