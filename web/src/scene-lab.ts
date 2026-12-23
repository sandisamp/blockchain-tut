// Dev harness for the 3D scene: /scene-lab.html?state=flop&quality=high&seat=0 (see `q` below for the rest).
import type { Hand, HandPlayer, PokerScene, Quality, SceneSnapshot, Table } from './types';
import { drawBack, drawFace, loadCardFont } from './scene/cardart';
import { createScene, type SceneDebug } from './scene';

const q = new URLSearchParams(location.search), U = 1_000_000;
const u = (n: number) => String(Math.round(n * U));
const NAMES = ['you', 'mira_k', 'oldfox', 'bot_ada', 'river_rat', 'sable', 'nine'];
const c = (s: string) => '23456789TJQKA'.indexOf(s[0]) + 13 * 'cdhs'.indexOf(s[1]);
const BOARD = ['Ah', 'Kd', '7s', 'Jh', 'Th'].map(c), HOLES: [number, number][] = [['Qh', '9h'], ['As', 'Ac'], ['8d', '8c'], ['Kc', 'Qc'], ['5d', '4d'], ['Js', 'Jd']].map(([a, b]) => [c(a), c(b)]);

function make(max: number, o: { street?: Hand['street']; phase?: Hand['phase']; toAct?: number; bets?: number[]; swept?: number[]; folded?: number[]; handNo?: number; button?: number; shown?: number[]; win?: number; actions?: Record<number, string>; seq?: number }): Table {
  const stacks = [12450, 9200, 15350, 7800, 21000, 5600], n = { preflop: 0, flop: 3, turn: 4, river: 5 }[o.street ?? 'preflop'], pot = (o.swept ?? []).reduce((a, b) => a + b, 0) + (o.bets ?? []).reduce((a, b) => a + b, 0);
  const players: HandPlayer[] = Array.from({ length: max }, (_, i) => { const b = o.bets?.[i] ?? 0, s = o.swept?.[i] ?? 0; return { seat: i, stack: u(stacks[i] - b - s + (o.win === i ? pot : 0)), streetBet: u(o.phase === 'complete' ? 0 : b), committed: u(b + s), folded: !!o.folded?.includes(i), allIn: false, lastAction: o.actions?.[i] ? { kind: o.actions[i] as 'check', amount: '0' } : null }; });
  return {
    id: 1, name: 'Lab', smallBlind: u(50), bigBlind: u(100), maxSeats: max, minBuyIn: u(2000), maxBuyIn: u(20000), turnMs: 20000, seated: max, handNo: o.handNo ?? 7, creator: '', clockMs: 0, nextHandAtMs: 0,
    seats: players.map((p, i) => ({ seat: i, address: 'p2p' + i, name: NAMES[i], stack: u(stacks[i] + (o.win === i ? pot - (o.bets?.[i] ?? 0) - (o.swept?.[i] ?? 0) : o.phase === 'complete' ? -(o.bets?.[i] ?? 0) - (o.swept?.[i] ?? 0) : 0)), sittingOut: false, leaving: false, isBot: false })),
    hand: { handNo: o.handNo ?? 7, seq: o.seq ?? 1, phase: o.phase ?? 'betting', street: o.street ?? 'preflop', button: o.button ?? max - 2, sbSeat: 0, bbSeat: 1, board: BOARD.slice(0, n), toAct: o.phase && o.phase !== 'betting' ? -1 : o.toAct ?? 0, deadlineMs: 0, currentBet: '0', minRaise: '0', players, pots: [], legal: null,
      payouts: o.win !== undefined ? [{ seat: o.win, amount: u(pot), handName: 'Royal-ish', best: o.win === 0 ? [c('Ah'), c('Qh'), c('Jh'), c('Th'), c('9h')] : [BOARD[0], c('As'), c('Ac'), BOARD[1], BOARD[3]] }] : [],
      shown: Object.fromEntries((o.shown ?? []).map((i) => [String(i), HOLES[i]])), commitments: [] },
  };
}
const F6: Record<string, () => Table | null> = {
  idle: () => null,
  preflop: () => make(6, { bets: [50, 100, 0, 300, 300, 0], folded: [2], toAct: 5 }),
  flop: () => make(6, { street: 'flop', swept: [300, 300, 0, 300, 300, 0], bets: [0, 450, 0, 1350, 0, 0], folded: [2, 5], toAct: 0 }),
  river: () => make(6, { street: 'river', swept: [2100, 2100, 0, 2100, 300, 0], bets: [0, 2400, 0, 0, 0, 0], folded: [2, 4, 5], toAct: 0 }),
  showdown: () => make(6, { street: 'river', phase: 'complete', swept: [4500, 4500, 0, 2100, 300, 0], folded: [2, 4, 5], shown: [0, 1, 3], win: 0 }),
  headsup: () => make(2, { street: 'turn', swept: [900, 900], bets: [0, 1200], toAct: 0, button: 0 }),
};
/** A whole hand as the chain would send it. */
const PLAY = (): [number, Table][] => {
  const s = (o: Parameters<typeof make>[1]) => make(6, { handNo: 8, button: 5, ...o });
  return [
    [0, make(6, { street: 'river', phase: 'complete', swept: [900, 900, 0, 0, 0, 0], folded: [2, 3, 4, 5], shown: [0, 1], win: 1, handNo: 7 })],
    [1.0, s({ bets: [50, 100], toAct: 2 })], [5.6, s({ bets: [50, 100], folded: [2], toAct: 3 })], [6.4, s({ bets: [50, 100, 0, 300], folded: [2], toAct: 4 })],
    [7.2, s({ bets: [50, 100, 0, 300], folded: [2, 4], toAct: 5 })], [7.8, s({ bets: [50, 100, 0, 300], folded: [2, 4, 5], toAct: 0 })], [8.8, s({ bets: [300, 100, 0, 300], folded: [2, 4, 5], toAct: 1 })],
    [9.6, s({ street: 'flop', swept: [300, 300, 0, 300], folded: [2, 4, 5], toAct: 0 })], [12.4, s({ street: 'flop', swept: [300, 300, 0, 300], folded: [2, 4, 5], toAct: 1, actions: { 0: 'check' } })],
    [13.2, s({ street: 'flop', swept: [300, 300, 0, 300], bets: [0, 800], folded: [2, 4, 5], toAct: 3, actions: { 0: 'check' } })], [14, s({ street: 'flop', swept: [300, 300, 0, 300], bets: [0, 800], folded: [2, 3, 4, 5], toAct: 0 })],
    [15, s({ street: 'turn', swept: [1100, 1100, 0, 300], folded: [2, 3, 4, 5], toAct: 0 })], [17, s({ street: 'river', swept: [3600, 3600, 0, 300], folded: [2, 3, 4, 5], toAct: 0 })],
    [20, s({ street: 'river', phase: 'complete', swept: [6000, 6000, 0, 300], folded: [2, 3, 4, 5], shown: [0, 1], win: 0 })],
  ];
};

async function art() {
  await loadCardFont();
  document.body.style.cssText = 'background:#24443a;overflow:auto;padding:10px'; document.getElementById('c')!.remove();
  const list = (q.get('cards') ?? '9,10,11,22,23,24,25,48,49,50,51,38,8,7,20').split(',').map(Number), W = Number(q.get('w') ?? 270);
  for (const el of [drawBack(W * 2), ...list.map((i) => drawFace(i, W * 2))]) { el.style.cssText = `width:${W}px;margin:6px;border-radius:${W * .05}px`; document.body.append(el); }
}
const CLOSE: Record<string, SceneDebug['view']> = {
  chips: { pos: [.36, .20, .62], look: [.24, .025, .36], fov: 28 }, cards: { pos: [0, .30, .42], look: [.02, 0, .03], fov: 34 }, felt: { pos: [-.12, .14, .30], look: [-.05, 0, .16], fov: 30 },
  rail: { pos: [-.75, .24, .80], look: [-.55, .0, .52], fov: 30 }, cup: { pos: [-.62, .20, .34], look: [-.83, .035, .02], fov: 26 }, room: { pos: [0, .45, 1.6], look: [0, .25, -3], fov: 60 }, roomR: { pos: [-1, .5, 1.6], look: [2.6, .1, -2], fov: 50 }, roomL: { pos: [1, .5, 1.6], look: [-2.6, .1, -2], fov: 50 }, top: { pos: [0, 2, .02], look: [0, 0, 0], fov: 60 }, deck: { pos: [.62, .28, .32], look: [.80, .01, .0], fov: 30 },
};
type Dbg = { info(): Record<string, unknown>; step(dt: number): unknown; setView(v: SceneDebug['view']): void; times: unknown; finish(): void; dir(): { idle: boolean } };
async function scene() {
  const canvas = document.getElementById('c') as HTMLCanvasElement, log = document.getElementById('log')!, state = q.get('state') ?? 'flop';
  const debug: SceneDebug = { manual: !q.has('live'), fps: q.has('fps') ? Number(q.get('fps')) : undefined, skipAccumulation: q.has('raw'), still: q.has('still') ? Number(q.get('still')) : undefined, time: q.has('time') ? Number(q.get('time')) : undefined, view: CLOSE[q.get('close') ?? ''] };
  const opts = { quality: (q.get('quality') ?? undefined) as Quality | undefined, debug }, t0 = performance.now(), S: PokerScene & { debug?: Dbg } = createScene(canvas, opts), w = window as unknown as Record<string, unknown>;
  const seat = Number(q.get('seat') ?? 0), snap = (t: Table | null): SceneSnapshot => ({ table: t, mySeat: t ? seat : -1, hole: t && seat >= 0 ? HOLES[seat % 6] : null });
  if (state !== 'play') S.update(snap((F6[state] ?? F6.flop)())); else S.update(snap(PLAY()[0][1]));
  w.__scene = S; w.__play = PLAY; w.__snap = snap; const sounds: string[] = []; w.__sounds = sounds; S.onSound((e) => sounds.push(e));
  await S.ready; const load = performance.now() - t0, d = S.debug!;
  if (q.has('tags')) { const tags: HTMLElement[] = []; const n = make(6, {}).maxSeats; for (let i = 0; i < n + 1; i++) { const el = document.createElement('div'); el.className = 'tag'; el.textContent = i < n ? NAMES[i] + ' 12,450' : 'Pot 2,950'; document.body.append(el); tags.push(el); } const bar = document.createElement('div'); bar.style.cssText = 'position:fixed;left:50%;bottom:0;width:640px;height:130px;transform:translateX(-50%);background:#0008;border-radius:12px 12px 0 0'; document.body.append(bar); S.onFrame(() => tags.forEach((el, i) => { const a = i < n ? S.seatAnchor(i) : S.potAnchor(); el.style.left = a.x + 'px'; el.style.top = a.y + 'px'; })); }
  if (state === 'play') {
    // ?at=6.2 jumps to that moment deterministically; without it the hand plays in real time.
    const run = PLAY(); if (q.has('at')) { const at = Number(q.get('at')); let t = 0, k = 1; while (t < at) { while (k < run.length && run[k][0] <= t) S.update(snap(run[k++][1])); w.__fast = true; (d.dir() as unknown as { tick(dt: number): void }).tick(1 / 60); t += 1 / 60; } }
    else for (const [t, tb] of run.slice(1)) setTimeout(() => S.update(snap(tb)), t * 1000);
  }
  const need = Number(q.get('frames') ?? 1); let drew = 0, sum = 0; const max = performance.now() + 100000;
  while (drew < need && performance.now() < max) { const a = performance.now(); const r = d.step(q.has('at') || state !== 'play' ? .0001 : 1 / 60); const gl = canvas.getContext('webgl2')!; gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); if (r === false) break; drew++; sum += performance.now() - a; }
  // several shots from one page load: await __lab.go('river', 'chips', 1)
  w.__lab = { go: async (st: string, close: string, frames = 1) => { d.setView(CLOSE[close]); S.update(snap(st === 'idle' ? null : (F6[st] ?? F6.flop)())); d.finish(); for (let i = 0; i < 5; i++) d.step(.24); let n = 0; const a = performance.now(); while (n++ < frames) if (d.step(.0001) === false) break; const g = canvas.getContext('webgl2')!; g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, new Uint8Array(4)); return { n, ms: Math.round((performance.now() - a) / n), ...d.info() }; } };
  w.__info = { load: Math.round(load), frameMs: Math.round(sum / Math.max(1, drew)), drew, ...d.info(), times: d.times }; if (q.has('log')) log.textContent = JSON.stringify(w.__info, null, 1);
}
async function run() { if (q.has('art')) await art(); else await scene(); (window as unknown as { __labReady: boolean }).__labReady = true; }
void run();
