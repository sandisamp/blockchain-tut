import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOARD_GAP, currentPhone, phoneLayout, phoneMode, PLATE_W } from './phone';

const NONE = { top: 0, right: 0, bottom: 0, left: 0 };
const PHONES: [string, number, number, typeof NONE][] = [
  ['small Android', 360, 640, NONE], ['iPhone SE in Safari', 375, 548, NONE], ['iPhone in Safari', 390, 664, NONE], ['iPhone full screen', 390, 844, { ...NONE, top: 47, bottom: 34 }],
  ['large phone', 430, 932, NONE], ['small tablet', 768, 1024, NONE],
  ['iPhone SE sideways', 667, 375, NONE], ['iPhone sideways in Safari', 750, 342, { ...NONE, left: 47, right: 47, bottom: 21 }], ['sideways', 844, 390, NONE], ['Android sideways', 640, 312, NONE], ['large sideways', 932, 430, NONE],
];
type Box = [number, number, number, number];
const box = (x: number, y: number, w: number, h: number): Box => [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
const hit = (a: Box, b: Box, slack = 0) => a[0] < b[2] - slack && b[0] < a[2] - slack && a[1] < b[3] - slack && b[1] < a[3] - slack;

describe('phone layout', () => {
  it('is only used on phones and upright tablets', () => {
    expect([phoneMode(1440, 900), phoneMode(1024, 768), phoneMode(1024, 1366)]).toEqual([null, null, null]);
    expect([phoneMode(390, 844), phoneMode(844, 390)]).toEqual(['portrait', 'landscape']);
  });
  describe.each(['2d', '3d'] as const)('%s', (view) => {
    it.each(PHONES)('%s: nothing is cropped and nothing covers the cards', (_n, W, H, inset) => {
      const p = phoneLayout(W, H, inset, view)!;
      const right = p.mode === 'landscape' ? W - inset.right - p.dockW - 8 : W, bottom = p.mode === 'portrait' ? H - inset.bottom - p.dockH - 8 : H - inset.bottom;
      const board = box(p.board.x, p.board.y, 5 * p.board.w + 4 * BOARD_GAP, p.board.w * 1.4), hole = box(p.hole.x, p.hole.y, 2 * p.hole.w, p.hole.w * 1.4);
      expect(hit(board, hole)).toBe(false);
      for (const b of [board, hole]) { expect(b[0]).toBeGreaterThanOrEqual(inset.left); expect(b[2]).toBeLessThanOrEqual(right); expect(b[1]).toBeGreaterThanOrEqual(inset.top + 46); expect(b[3]).toBeLessThanOrEqual(bottom); }
      expect(p.board.w).toBeGreaterThanOrEqual(43);
      expect(p.hole.w).toBeGreaterThanOrEqual(48);
      for (const max of [2, 3, 4, 5, 6]) {
        const plates = Array.from({ length: max - 1 }, (_, i) => { const s = p.seat(i + 1, max); return box(s.x, s.y, PLATE_W, 40); });
        plates.forEach((a, i) => {
          expect(a[0]).toBeGreaterThanOrEqual(inset.left); expect(a[2]).toBeLessThanOrEqual(right); expect(a[1]).toBeGreaterThanOrEqual(inset.top + 44);
          expect(hit(a, board), `seat ${i + 1} of ${max} on the board`).toBe(false);
          expect(hit(a, hole, 3), `seat ${i + 1} of ${max} on my cards`).toBe(false);
          plates.slice(i + 1).forEach((b) => expect(hit(a, b), `plates of ${max}`).toBe(false));
        });
      }
    });
  });
});

describe('current layout', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('returns the same object until the window changes, whichever views are asked for', () => {
    const size = { clientWidth: 390, clientHeight: 844 };
    vi.stubGlobal('document', { documentElement: size, createElement: () => ({}), body: { append: () => undefined } });
    vi.stubGlobal('getComputedStyle', () => ({ paddingTop: '0px', paddingRight: '0px', paddingBottom: '0px', paddingLeft: '0px' }));
    const flat = currentPhone('2d'), deep = currentPhone('3d');
    expect(flat).not.toBe(deep);
    expect(currentPhone('2d')).toBe(flat); expect(currentPhone('3d')).toBe(deep);
    Object.assign(size, { clientWidth: 844, clientHeight: 390 });
    expect(currentPhone('2d')!.mode).toBe('landscape');
  });
});
