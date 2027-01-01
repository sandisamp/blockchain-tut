// Where everything goes on a phone. The 2D canvas, the 3D camera and the DOM all read the same numbers,
// so cards, name plates and controls cannot land on each other.
import { useSyncExternalStore } from 'react';

export type PhoneMode = 'portrait' | 'landscape';
export interface Insets { top: number; right: number; bottom: number; left: number }
export interface Spot { x: number; y: number }
export interface PhoneLayout {
  mode: PhoneMode; W: number; H: number;
  dockW: number; dockH: number;
  table: Spot & { rx: number; ry: number };              // the 2D table
  region: { l: number; t: number; r: number; b: number }; // what the 3D camera fills with the table
  board: Spot & { w: number };                            // centre of the row, width of one card
  hole: Spot & { w: number };
  pot: Spot; banner: Spot; myBet: Spot;
  seat(slot: number, max: number): Spot & { inward: number }; // inward: which way the table is, -1 left, 1 right
}
export const PLATE_W = 112;
export const BOARD_GAP = 6;
const RATIO = 1.4, clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Same conditions as the media queries at the end of styles.css. */
export const phoneMode = (W: number, H: number): PhoneMode | null => (H >= W ? (W <= 820 ? 'portrait' : null) : H <= 500 ? 'landscape' : null);

export function phoneLayout(W: number, H: number, inset: Insets, view: '2d' | '3d'): PhoneLayout | null {
  const mode = phoneMode(W, H);
  if (!mode) return null;
  const flat = view === '2d';
  const make = (o: Omit<PhoneLayout, 'mode' | 'W' | 'H' | 'seat'>, l: number, r: number, y: { top: number; high: number; low: number }): PhoneLayout => {
    const side = PLATE_W / 2 + 6, mid = (l + r) / 2;
    const L = (row: number) => ({ x: l + side, y: row, inward: 1 }), R = (row: number) => ({ x: r - side, y: row, inward: -1 }), T = { x: mid, y: y.top, inward: 1 };
    // Clockwise from my left. Nobody sits level with the board, so the cards keep the full width.
    const rows = [[], [], [T], [L(y.high), R(y.high)], [L(y.high), T, R(y.high)], [L(y.low), L(y.high), R(y.high), R(y.low)], [L(y.low), L(y.high), T, R(y.high), R(y.low)]];
    return { mode, W, H, ...o, seat: (slot, max) => (slot === 0 ? { x: o.hole.x, y: o.hole.y, inward: 1 } : rows[max]?.[slot - 1] ?? T) };
  };

  if (mode === 'portrait') {
    const cx = W / 2, top = inset.top + 56, dockH = H < 600 ? 140 : 176, bottom = H - inset.bottom - 8 - dockH, room = bottom - top;
    const holeW = clamp(Math.min(W * 0.21, room * 0.17), 48, 120), holeH = holeW * RATIO, hole = { x: cx, y: bottom - 12 - holeH / 2, w: holeW };
    const holeTop = hole.y - holeH / 2, first = top + 26;
    const fit = (W * 0.88 - 4 * BOARD_GAP) / 5;
    if (flat) {
      const ry = (hole.y - first) / 2, cy = first + ry, w = clamp(Math.min(fit, ry * 0.38), 40, 104), low = cy + ry * 0.56;
      return make({ dockW: 0, dockH, table: { x: cx, y: cy, rx: (W / 2 - 6) / 1.1, ry }, region: { l: 0, t: top, r: W, b: bottom }, board: { x: cx, y: cy, w }, hole,
        pot: { x: cx, y: cy - (w * RATIO) / 2 - 20 }, banner: { x: cx, y: cy + (w * RATIO) / 2 + 30 }, myBet: { x: cx, y: holeTop - 18 } }, 0, W, { top: first, high: first + (low - first) * 0.28, low });
    }
    const w = clamp(Math.min(fit, room * 0.14), 40, 104), by = holeTop - 12 - (w * RATIO) / 2, end = by - (w * RATIO) / 2 - 8;
    const spare = Math.max(0, end - top - (W * 0.72 + 50)) / 2, t = top + spare, b = end - spare, cy = (t + b) / 2, low = b - 44;
    return make({ dockW: 0, dockH, table: { x: cx, y: cy, rx: W * 0.45, ry: (b - t) / 2 }, region: { l: 4, t: t + 14, r: W - 4, b: b - 4 }, board: { x: cx, y: by, w }, hole,
      pot: { x: cx, y: cy }, banner: { x: cx, y: cy }, myBet: { x: cx, y: b - 20 } }, 0, W, { top: t + 26, high: t + 26 + (low - t - 26) * 0.3, low });
  }

  const dockW = clamp(W * 0.3, 204, 260), l = inset.left, r = W - inset.right - 8 - dockW - 6, cx = (l + r) / 2, room = r - l;
  const top = inset.top + 46, bottom = H - inset.bottom - 6, first = top + 20;
  if (flat) {
    const holeW = clamp(Math.min(H * 0.2, room * 0.15), 48, 92), hole = { x: cx, y: bottom - (holeW * RATIO) / 2, w: holeW };
    const w = clamp(Math.min(H * 0.162, (room * 0.76 - 4 * BOARD_GAP) / 5), 40, 80), h = w * RATIO, by = top + 64 + h / 2, under = by + h / 2;
    const ry = (bottom - first) / 2 / 1.06;
    return make({ dockW, dockH: 0, table: { x: cx, y: (bottom + first) / 2, rx: (room / 2 - 6) / 1.12, ry }, region: { l, t: top, r, b: bottom }, board: { x: cx, y: by, w }, hole,
      pot: { x: cx, y: under + 20 }, banner: { x: cx, y: under + 28 }, myBet: { x: cx + holeW * 1.4 + 16, y: hole.y } }, l, r, { top: first, high: first, low: Math.min(bottom - 48, under + 34) });
  }
  // 3D: my cards and the board share one row under the table.
  const w = clamp(Math.min(H * 0.15, (room - 52) / 7.4), 36, 78), holeW = w * 1.2, row = bottom - (holeW * RATIO) / 2, span = 2 * holeW + 4 + 16 + 5 * w + 4 * BOARD_GAP, x0 = cx - span / 2;
  const b = bottom - holeW * RATIO - 8, cy = (top + b) / 2;
  return make({ dockW, dockH: 0, table: { x: cx, y: cy, rx: room * 0.45, ry: (b - top) / 2 }, region: { l: l + 6, t: top + 8, r: r - 6, b }, board: { x: x0 + span - (5 * w + 4 * BOARD_GAP) / 2, y: bottom - (w * RATIO) / 2, w }, hole: { x: x0 + holeW + 2, y: row, w: holeW },
    pot: { x: cx, y: cy }, banner: { x: cx, y: cy }, myBet: { x: cx, y: b - 14 } }, l, r, { top: first, high: first, low: b - 40 });
}

let probe: HTMLElement | null = null;
/** Notch and home bar, in CSS pixels. */
export function safeInsets(): Insets {
  if (!probe) { probe = document.createElement('div'); probe.className = 'safe-probe'; document.body.append(probe); }
  const s = getComputedStyle(probe), n = (v: string) => parseFloat(v) || 0;
  return { top: n(s.paddingTop), right: n(s.paddingRight), bottom: n(s.paddingBottom), left: n(s.paddingLeft) };
}

// One entry per view: React needs the same object back for as long as the window keeps its size.
const cache: Record<'2d' | '3d', { key: string; value: PhoneLayout | null }> = { '2d': { key: '', value: null }, '3d': { key: '', value: null } };
/** Layout for the window as it is now; null on anything larger than a phone. */
export function currentPhone(view: '2d' | '3d'): PhoneLayout | null {
  const e = document.documentElement, key = `${e.clientWidth}x${e.clientHeight}`;
  if (key !== cache[view].key) cache[view] = { key, value: phoneLayout(e.clientWidth, e.clientHeight, safeInsets(), view) };
  return cache[view].value;
}
const subscribe = (f: () => void) => { const g = () => { cache['2d'].key = cache['3d'].key = ''; f(); }; addEventListener('resize', g); return () => removeEventListener('resize', g); };
export const usePhone = (view: '2d' | '3d' | null): PhoneLayout | null => useSyncExternalStore(subscribe, () => currentPhone(view ?? '2d'));
