// Which chips represent an amount. Amounts are base units (1 p2pCHIP = 1e6).
export const UNIT = 1_000_000n;
export interface Denom { value: bigint; label: string }
/** Ascending. */
export const DENOMS: Denom[] = [
  { value: UNIT / 10n, label: '0.1' }, { value: UNIT, label: '1' }, { value: 5n * UNIT, label: '5' }, { value: 25n * UNIT, label: '25' },
  { value: 100n * UNIT, label: '100' }, { value: 500n * UNIT, label: '500' }, { value: 1000n * UNIT, label: '1K' },
  { value: 5000n * UNIT, label: '5K' }, { value: 25000n * UNIT, label: '25K' }, { value: 100000n * UNIT, label: '100K' },
  { value: 1000000n * UNIT, label: '1M' },
];

/**
 * Chip indices, largest first. Greedy, then larger chips are broken into smaller ones until about
 * `target` chips are on the table (a player with one lonely chip looks wrong), never below `floor`.
 * Capped at `cap` chips: beyond that the smallest are dropped, the picture stays a picture.
 */
export function breakdown(amount: bigint, target = 0, floor: bigint = UNIT, cap = 200): number[] {
  if (amount <= 0n) return [];
  const n = new Array<number>(DENOMS.length).fill(0);
  let rest = amount;
  for (let i = DENOMS.length - 1; i >= 0; i--) {
    const c = rest / DENOMS[i].value;
    n[i] = Number(c > 400n ? 400n : c);
    rest %= DENOMS[i].value;
  }
  let total = n.reduce((a, b) => a + b, 0);
  if (total === 0) return [0];
  while (total < target) {
    let best = -1;
    for (let i = DENOMS.length - 1; i > 0; i--)
      if (n[i] > 0 && DENOMS[i - 1].value >= floor && (best < 0 || n[i] > n[best])) best = i;
    if (best < 0) break;
    const r = Number(DENOMS[best].value / DENOMS[best - 1].value);
    if (total + r - 1 > target + 4) break;
    n[best]--; n[best - 1] += r; total += r - 1;
  }
  const out: number[] = [];
  for (let i = DENOMS.length - 1; i >= 0 && out.length < cap; i--) for (let k = 0; k < n[i] && out.length < cap; k++) out.push(i);
  return out;
}

/** Split a chip list into physical columns: one denomination per column where there is room. */
export function columns(chips: number[], maxHeight: number, byDenom: boolean): number[][] {
  if (!chips.length) return [];
  if (!byDenom) {
    const k = Math.ceil(chips.length / maxHeight), out: number[][] = [];
    for (let i = 0; i < k; i++) out.push(chips.slice(i * maxHeight, (i + 1) * maxHeight));
    return out;
  }
  const out: number[][] = [];
  for (const c of chips) {
    const last = out[out.length - 1];
    if (last && last[0] === c && last.length < maxHeight) last.push(c); else out.push([c]);
  }
  // Loose change goes on top of a neighbour rather than lying about in single chips.
  const merged: number[][] = [];
  for (const col of out) {
    const prev = merged[merged.length - 1];
    if (prev && col.length <= 2 && prev.length + col.length <= maxHeight) prev.push(...col); else merged.push(col);
  }
  return merged;
}
