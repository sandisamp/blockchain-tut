import type { Hand } from '../types';
import { big, clampBig, UNIT } from './format';

export const potTotal = (h: Hand): bigint => h.players.reduce((s, p) => s + big(p.committed), 0n);

export interface Preset { label: string; name: string; to: bigint }
export function raisePresets(h: Hand): Preset[] {
  const l = h.legal;
  if (!l?.canRaise) return [];
  const lo = big(l.minRaiseTo), hi = big(l.maxRaiseTo);
  // Pot-sized: match the bet, then raise by everything in the middle.
  const middle = potTotal(h) + big(l.callAmount);
  const frac = (n: bigint, d: bigint) => {
    const to = big(h.currentBet) + (middle * n) / d;
    return clampBig(to >= 10n * UNIT ? to - (to % UNIT) : to, lo, hi);
  };
  return [
    { label: 'Min', name: 'Minimum', to: lo }, { label: '½', name: 'Half pot', to: frac(1n, 2n) }, { label: '¾', name: 'Three quarters pot', to: frac(3n, 4n) },
    { label: 'Pot', name: 'Pot', to: frac(1n, 1n) }, { label: 'All in', name: 'All in', to: hi },
  ];
}
