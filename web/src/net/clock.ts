// Estimates the chain clock between messages. The chain advances at most 5 s per block, so does this.
const MAX_STEP = 5000;
let clock = 0;
let at = 0;

export function syncClock(clockMs: number, now = performance.now()): void {
  if (!Number.isFinite(clockMs)) return;
  clock = clockMs; at = now;
}
export const chainNow = (now = performance.now()): number => (at === 0 && clock === 0 ? 0 : clock + Math.min(Math.max(0, now - at), MAX_STEP));
