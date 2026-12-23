// Card helpers and a small evaluator for the "what do I hold" label. Names match the node's.
const RANKS = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
export const RANK_CHARS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
export const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
export const rankOf = (c: number): number => c % 13;
export const suitOf = (c: number): number => Math.floor(c / 13);
export const isCard = (c: unknown): c is number => Number.isInteger(c) && (c as number) >= 0 && (c as number) < 52;
export const cardName = (c: number): string => `${RANKS[rankOf(c)]} of ${SUITS[suitOf(c)]}`;
const plural = (r: number): string => (r === 4 ? 'Sixes' : `${RANKS[r]}s`);

export interface HandValue { score: number; name: string; best: number[] }

function straightTop(ranks: number[]): number {
  const has = new Set(ranks);
  for (let top = 12; top >= 4; top--) if ([0, 1, 2, 3, 4].every((k) => has.has(top - k))) return top;
  return [12, 0, 1, 2, 3].every((r) => has.has(r)) ? 3 : -1;
}

/** Best five of 5 to 7 cards. Scores compare across calls. */
export function evaluate(cards: number[]): HandValue {
  const byRank = (l: number[]) => [...l].sort((a, b) => rankOf(b) - rankOf(a) || b - a);
  const all = byRank(cards);
  const flush = [0, 1, 2, 3].map((s) => all.filter((c) => suitOf(c) === s)).find((l) => l.length >= 5);
  const run = (pool: number[], top: number) => [0, 1, 2, 3, 4].map((k) => pool.find((c) => rankOf(c) === (top - k + 13) % 13)!);
  const groups = new Map<number, number[]>();
  for (const c of all) groups.set(rankOf(c), [...(groups.get(rankOf(c)) ?? []), c]);
  const sets = [...groups.values()].sort((a, b) => b.length - a.length || rankOf(b[0]!) - rankOf(a[0]!));
  const fill = (used: number[]) => [...used, ...all.filter((c) => !used.includes(c))].slice(0, 5);
  // A straight is ranked by its top card alone, which also keeps the wheel's ace low.
  const made = (cat: number, best: number[], name: string): HandValue => ({
    score: best.reduce((s, c, i) => s * 16 + ((cat === 4 || cat === 8) && i > 0 ? 0 : rankOf(c)), cat), name, best,
  });

  if (flush) {
    const t = straightTop(flush.map(rankOf));
    if (t >= 0) return made(8, run(flush, t), t === 12 ? 'Royal Flush' : `Straight Flush, ${RANKS[t]} High`);
  }
  const [a, b] = sets as [number[], number[] | undefined];
  const ra = rankOf(a[0]!);
  if (a.length === 4) return made(7, fill(a), `Four of a Kind, ${plural(ra)}`);
  if (a.length === 3 && b && b.length >= 2) return made(6, [...a, ...b.slice(0, 2)], `Full House, ${plural(ra)} over ${plural(rankOf(b[0]!))}`);
  if (flush) return made(5, flush.slice(0, 5), `Flush, ${RANKS[rankOf(flush[0]!)]} High`);
  const t = straightTop(all.map(rankOf));
  if (t >= 0) return made(4, run(all, t), `Straight, ${RANKS[t]} High`);
  if (a.length === 3) return made(3, fill(a), `Three of a Kind, ${plural(ra)}`);
  if (a.length === 2 && b?.length === 2) return made(2, fill([...a, ...b]), `Two Pair, ${plural(ra)} and ${plural(rankOf(b[0]!))}`);
  if (a.length === 2) return made(1, fill(a), `Pair of ${plural(ra)}`);
  return made(0, fill([]), `High Card, ${RANKS[ra]}`);
}

/** Label for my two cards with whatever board is out. */
export function describeHand(hole: [number, number], board: number[]): string {
  if (board.length >= 3) return evaluate([...hole, ...board]).name;
  const [hi, lo] = rankOf(hole[0]) >= rankOf(hole[1]) ? hole : [hole[1], hole[0]];
  if (rankOf(hi) === rankOf(lo)) return `Pair of ${plural(rankOf(hi))}`;
  return `${RANKS[rankOf(hi)]} ${RANKS[rankOf(lo)]}${suitOf(hi) === suitOf(lo) ? ' suited' : ''}`;
}
