export const UNIT = 1_000_000n;

/** Never throws: bad strings from the network read as zero. */
export function big(v: string | bigint | undefined | null): bigint {
  if (typeof v === 'bigint') return v;
  return typeof v === 'string' && /^\d{1,30}$/.test(v) ? BigInt(v) : 0n;
}

const group = (s: string): string => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** Exact amount in p2pCHIP, rounded down to `decimals` places, trailing zeros removed. */
export function chips(v: string | bigint | undefined | null, decimals = 2): string {
  const n = big(v);
  const frac = (n % UNIT).toString().padStart(6, '0').slice(0, decimals).replace(/0+$/, '');
  const out = group((n / UNIT).toString()) + (frac ? `.${frac}` : '');
  return out === '0' && n > 0n && decimals < 6 ? chips(n, 6) : out;
}
/** Short form for tight places: 1,250 / 12.5K / 3.2M. */
export function short(v: string | bigint | undefined | null): string {
  const n = big(v);
  for (const [size, tag] of [[1_000_000_000n, 'B'], [1_000_000n, 'M'], [10_000n, 'K']] as const) {
    if (n >= size * UNIT) {
      const unit = tag === 'K' ? 1000n : size;
      const tenths = (n * 10n) / (unit * UNIT);
      return `${group((tenths / 10n).toString())}${tenths % 10n ? `.${tenths % 10n}` : ''}${tag}`;
    }
  }
  return chips(n);
}
/** Parses what a person types ("1,250.5"). Null when it is not an exact amount. */
export function parseChips(text: string): bigint | null {
  const m = /^(\d{1,13})?(?:\.(\d{0,6}))?$/.exec(text.replace(/[,\s]/g, ''));
  if (!m || (!m[1] && !m[2])) return null;
  return BigInt(m[1] ?? '0') * UNIT + BigInt((m[2] ?? '').padEnd(6, '0'));
}

/** Drops control and direction-changing characters, so a name cannot disturb text around it. */
export const clean = (s: string | undefined | null, max = 40): string =>
  String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim().slice(0, max);
export const shortAddress = (a: string): string => (a.length > 16 ? `${a.slice(0, 8)}…${a.slice(-5)}` : a);
export const who = (name: string | undefined | null, address: string): string => clean(name, 16) || shortAddress(clean(address, 60));
export const shortHash = (h: string): string => clean(h, 64).slice(0, 10);

export const clampBig = (v: bigint, lo: bigint, hi: bigint): bigint => (v < lo ? lo : v > hi ? hi : v);
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 2 ? 'now' : s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
}
