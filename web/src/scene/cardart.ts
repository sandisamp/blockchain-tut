// Playing cards drawn as vectors on a canvas: jumbo index faces, double-ended courts, engraved back.
import * as THREE from 'three';
import { CARD_H, CARD_W } from './layout';
import serifUrl from '@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2?url';

type C = CanvasRenderingContext2D;
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
export const RED = '#a50412', BLACK = '#15161b', GOLD = '#c4933a', NAVY = '#1f3260', PAPER = '#f6f2e8';
const FONT = 'P2PFraunces';
let fontReady: Promise<unknown> | null = null;
export const loadCardFont = () => (fontReady ??= new FontFace(FONT, `url(${serifUrl})`, { weight: '100 900' }).load()
  .then((f) => document.fonts.add(f)).catch(() => undefined));
export const serif = (px: number, w = 600) => `${w} ${px}px ${FONT}, Georgia, "Times New Roman", serif`;

/** suit: 0 clubs, 1 diamonds, 2 hearts, 3 spades; centred, `s` = height. */
export function suitPath(c: C, suit: number, x: number, y: number, s: number) {
  c.save(); c.translate(x, y); c.scale(s, s); c.beginPath();
  if (suit === 1) { c.moveTo(0, -.5); c.quadraticCurveTo(.16, -.2, .39, 0); c.quadraticCurveTo(.16, .2, 0, .5); c.quadraticCurveTo(-.16, .2, -.39, 0); c.quadraticCurveTo(-.16, -.2, 0, -.5); }
  else if (suit === 2) { c.moveTo(0, .5); c.bezierCurveTo(-.08, .28, -.47, .1, -.47, -.2); c.bezierCurveTo(-.47, -.42, -.3, -.5, -.2, -.48); c.bezierCurveTo(-.09, -.46, -.02, -.36, 0, -.26); c.bezierCurveTo(.02, -.36, .09, -.46, .2, -.48); c.bezierCurveTo(.3, -.5, .47, -.42, .47, -.2); c.bezierCurveTo(.47, .1, .08, .28, 0, .5); }
  else {
    if (suit === 3) { c.moveTo(0, -.5); c.bezierCurveTo(.08, -.3, .45, -.1, .45, .14); c.bezierCurveTo(.45, .34, .2, .4, .05, .2); c.lineTo(-.05, .2); c.bezierCurveTo(-.2, .4, -.45, .34, -.45, .14); c.bezierCurveTo(-.45, -.1, -.08, -.3, 0, -.5); c.fill(); c.beginPath(); }
    else { for (const [a, b] of [[0, -.27], [-.24, .09], [.24, .09]]) { c.moveTo(a + .225, b); c.arc(a, b, .225, 0, 7); } c.fill(); c.fillRect(-.1, -.16, .2, .32); c.beginPath(); }
    c.moveTo(-.035, .02); c.bezierCurveTo(-.02, .36, -.08, .46, -.2, .5); c.lineTo(.2, .5); c.bezierCurveTo(.08, .46, .02, .36, .035, .02);
  }
  c.closePath(); c.fill(); c.restore();
}

const PIPS: Record<number, [number, number][]> = {
  2: [[0, -1], [0, 1]], 3: [[0, -1], [0, 0], [0, 1]], 4: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
  5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]], 6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]],
  7: [[-1, -1], [1, -1], [0, -.5], [-1, 0], [1, 0], [-1, 1], [1, 1]],
  8: [[-1, -1], [1, -1], [0, -.5], [-1, 0], [1, 0], [0, .5], [-1, 1], [1, 1]],
  9: [[-1, -1], [1, -1], [-1, -.333], [1, -.333], [0, 0], [-1, .333], [1, .333], [-1, 1], [1, 1]],
  10: [[-1, -1], [1, -1], [0, -.667], [-1, -.333], [1, -.333], [-1, .333], [1, .333], [0, .667], [-1, 1], [1, 1]],
};

function paper(c: C, W: number, H: number) {
  c.fillStyle = PAPER; c.fillRect(0, 0, W, H);
  const g = c.createRadialGradient(W / 2, H / 2, H * .2, W / 2, H / 2, H * .75);
  g.addColorStop(0, 'rgba(255,253,246,.55)'); g.addColorStop(1, 'rgba(214,200,172,.28)');
  c.fillStyle = g; c.fillRect(0, 0, W, H);
}

export function drawFace(card: number, W: number): HTMLCanvasElement {
  const H = Math.round(W * CARD_H / CARD_W), rank = card % 13, suit = Math.floor(card / 13), col = suit === 1 || suit === 2 ? RED : BLACK;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d')!;
  paper(c, W, H);
  if (rank >= 9 && rank <= 11) {
    const x0 = W * .245, y0 = H * .062, fw = W - 2 * x0, fh = H - 2 * y0;
    c.save(); c.translate(x0, y0); court(c, rank - 9, suit, fw, fh, col); c.restore();
  } else if (rank === 12) {
    c.fillStyle = col; suitPath(c, suit, W / 2, H / 2, W * (suit === 3 ? .56 : .46));
    if (suit === 3) { // the ace of spades carries the house mark
      c.save(); c.translate(W / 2, H / 2 - W * .005); c.strokeStyle = GOLD; c.lineWidth = W * .005;
      rosette(c, W * .085, 9, .45); c.fillStyle = PAPER; c.font = serif(W * .05, 700); c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('p2p', 0, W * .003); c.restore();
    }
  } else {
    const n = rank + 2, px = W * .165, py = H * .335, s = W * (n >= 9 ? .165 : .185);
    for (const [a, b] of PIPS[n]) {
      c.save(); c.translate(W / 2 + a * px, H / 2 + b * py); if (b > 0.01) c.rotate(Math.PI); c.fillStyle = col; suitPath(c, suit, 0, 0, s); c.restore();
    }
  }
  for (let k = 0; k < 2; k++) { // jumbo index, both ends
    c.save(); if (k) { c.translate(W, H); c.rotate(Math.PI); }
    c.fillStyle = col; c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    const r = RANKS[rank], fs = W * .315;
    c.font = serif(fs, 650); (c as unknown as { fontVariantNumeric: string }).fontVariantNumeric = 'lining-nums';
    c.save(); c.translate(W * .128, H * .185); if (r === '10') { c.translate(W * .006, 0); c.scale(.63, 1); } else if (r === 'Q' || r === 'K' || r === 'A') c.scale(.84, 1); c.fillText(r, 0, 0); c.restore();
    suitPath(c, suit, W * .128, H * .268, W * .165); c.restore();
  }
  return cv;
}

function rosette(c: C, r: number, n: number, k: number) {
  c.beginPath();
  for (let i = 0; i <= 720; i++) { const a = i / 720 * Math.PI * 2, q = r * (1 - k * .5 + k * .5 * Math.cos(a * n)); c.lineTo(Math.cos(a) * q, Math.sin(a) * q); }
  c.closePath(); c.stroke();
}

/** Double-ended court figure in a w x h frame. kind: 0 jack, 1 queen, 2 king. */
function court(c: C, kind: number, suit: number, w: number, h: number, ink: string) {
  const red = suit === 1 || suit === 2;
  const A = red ? '#b01a26' : '#1d2d57', B = red ? '#1d2d57' : '#a3202a', G = '#d09a35', G2 = '#8f6018', SK = '#f3dcc0', LINE = '#1a1410';
  c.save(); c.beginPath(); c.rect(0, 0, w, h); c.clip();
  c.fillStyle = '#fbf5e4'; c.fillRect(0, 0, w, h);
  c.strokeStyle = red ? 'rgba(176,26,38,.13)' : 'rgba(29,45,87,.14)'; c.lineWidth = w * .004;
  for (let i = -30; i < 40; i++) { c.beginPath(); c.moveTo(i * w * .06, 0); c.lineTo(i * w * .06 + h, h); c.moveTo(i * w * .06, h); c.lineTo(i * w * .06 + h, 0); c.stroke(); }
  for (let k = 0; k < 2; k++) {
    c.save(); if (k) { c.translate(w, h); c.rotate(Math.PI); }
    c.beginPath(); c.moveTo(-1, -1); c.lineTo(w + 1, -1); c.lineTo(w + 1, h * .465); c.lineTo(-1, h * .535); c.closePath(); c.clip();
    c.translate(w / 2, 0); c.scale(w, w); c.lineJoin = 'round'; c.lineCap = 'round';
    half(c, kind, suit, h / w, { A, B, G, G2, SK, LINE, ink });
    c.restore();
  }
  // girdle where the two halves meet
  c.save(); c.beginPath(); c.moveTo(0, h * .535); c.lineTo(w, h * .465); c.lineWidth = w * .062; c.strokeStyle = LINE; c.stroke();
  c.lineWidth = w * .05; c.strokeStyle = G; c.stroke(); c.lineWidth = w * .026; c.strokeStyle = B; c.stroke();
  for (let i = 0; i <= 14; i++) { const t = i / 14; c.fillStyle = '#fbf0cf'; c.beginPath(); c.arc(w * t, h * (.535 - .07 * t), w * .0075, 0, 7); c.fill(); }
  c.restore(); c.restore();
  c.strokeStyle = NAVY; c.lineWidth = w * .011; c.strokeRect(0, 0, w, h);
  c.strokeStyle = GOLD; c.lineWidth = w * .006; c.strokeRect(w * .017, w * .017, w * .966, h - w * .034);
}

interface Pal { A: string; B: string; G: string; G2: string; SK: string; LINE: string; ink: string }
function half(c: C, kind: number, suit: number, asp: number, p: Pal) {
  const mid = asp / 2 + .06, lw = .0085;
  const S = (fill: string | null, w = lw) => { if (fill) { c.fillStyle = fill; c.fill(); } if (w) { c.strokeStyle = p.LINE; c.lineWidth = w; c.stroke(); } };
  const poly = (...q: number[]) => { c.beginPath(); for (let i = 0; i < q.length; i += 2) c.lineTo(q[i], q[i + 1]); c.closePath(); };
  const cy = .315; // face centre
  // sceptre / sword / halberd behind the figure
  c.save();
  if (kind === 2) { c.translate(.375, 0); poly(-.02, .13, 0, .06, .02, .13, .02, .62, -.02, .62); S('#dfe3ea'); c.beginPath(); c.moveTo(0, .1); c.lineTo(0, .6); S(null, .004); c.beginPath(); c.roundRect(-.075, .6, .15, .03, .012); S(p.G); c.beginPath(); c.rect(-.016, .63, .032, .12); S(p.A); }
  else if (kind === 0) { c.translate(-.385, 0); c.beginPath(); c.rect(-.011, .07, .022, .9); S(p.G2); c.beginPath(); c.moveTo(0, .04); c.quadraticCurveTo(.03, .1, .012, .15); c.lineTo(-.012, .15); c.quadraticCurveTo(-.03, .1, 0, .04); S('#dfe3ea'); c.beginPath(); c.moveTo(.01, .16); c.quadraticCurveTo(.1, .13, .115, .215); c.quadraticCurveTo(.09, .3, .01, .265); c.closePath(); S('#dfe3ea'); }
  c.restore();
  // hair behind the head
  const hair = kind === 1 ? '#c98f2c' : kind === 0 ? '#a8651f' : '#8d8577';
  c.beginPath();
  if (kind === 1) { c.moveTo(-.12, .2); c.bezierCurveTo(-.24, .26, -.2, .42, -.235, .53); c.bezierCurveTo(-.14, .57, -.1, .5, -.08, .44); c.lineTo(.08, .44); c.bezierCurveTo(.1, .5, .14, .57, .235, .53); c.bezierCurveTo(.2, .42, .24, .26, .12, .2); }
  else { c.moveTo(-.12, .2); c.bezierCurveTo(-.2, .28, -.17, .4, -.215, .455); c.bezierCurveTo(-.18, .5, -.1, .48, -.08, .43); c.lineTo(.08, .43); c.bezierCurveTo(.1, .48, .18, .5, .215, .455); c.bezierCurveTo(.17, .4, .2, .28, .12, .2); }
  c.closePath(); S(hair);
  c.strokeStyle = 'rgba(30,18,8,.55)'; c.lineWidth = .005;
  for (const s of [-1, 1]) for (let i = 0; i < 4; i++) { c.beginPath(); c.moveTo(s * (.115 + i * .012), .24); c.bezierCurveTo(s * (.17 + i * .012), .3, s * (.13 + i * .016), .4, s * (.15 + i * .02), .47); c.stroke(); }
  // robe
  c.beginPath(); c.moveTo(-.09, .47); c.bezierCurveTo(-.26, .5, -.42, .56, -.52, .66); c.lineTo(-.52, mid + .2); c.lineTo(.52, mid + .2); c.lineTo(.52, .66); c.bezierCurveTo(.42, .56, .26, .5, .09, .47); c.closePath(); S(p.A, .011);
  c.save(); c.clip();
  // sleeves: gold bands and lattice
  for (const s of [-1, 1]) {
    c.save(); c.scale(s, 1);
    c.beginPath(); c.moveTo(.2, .48); c.bezierCurveTo(.27, .62, .25, .78, .3, 1.4); c.lineTo(.54, 1.4); c.lineTo(.54, .5); c.closePath(); S(p.B);
    c.save(); c.clip(); c.strokeStyle = p.G; c.lineWidth = .009;
    for (let i = 0; i < 18; i++) { c.beginPath(); c.moveTo(.15, .5 + i * .07); c.lineTo(.6, .32 + i * .07); c.moveTo(.15, .32 + i * .07); c.lineTo(.6, .5 + i * .07); c.stroke(); }
    c.fillStyle = '#fbf0cf'; for (let i = 0; i < 24; i++) for (let j = 0; j < 6; j++) { c.beginPath(); c.arc(.2 + j * .0875 + (i % 2) * .044, .45 + i * .0355, .0075, 0, 7); c.fill(); }
    c.restore(); c.restore();
  }
  // centre panel
  c.beginPath(); c.moveTo(-.085, .47); c.lineTo(.085, .47); c.lineTo(.15, 1.4); c.lineTo(-.15, 1.4); c.closePath(); S(p.G);
  c.beginPath(); c.moveTo(-.055, .47); c.lineTo(.055, .47); c.lineTo(.113, 1.4); c.lineTo(-.113, 1.4); c.closePath(); S('#fbf0d8', .006);
  for (let i = 0; i < 6; i++) { c.fillStyle = i % 2 ? p.B : p.A; suitPath(c, suit, 0, .585 + i * .095, .066); }
  c.restore();
  // collar
  if (kind === 2) { c.beginPath(); c.moveTo(-.1, .455); c.bezierCurveTo(-.26, .47, -.34, .53, -.38, .6); c.bezierCurveTo(-.22, .6, -.1, .6, 0, .66); c.bezierCurveTo(.1, .6, .22, .6, .38, .6); c.bezierCurveTo(.34, .53, .26, .47, .1, .455); c.closePath(); S('#fbf7ea', .01); c.fillStyle = p.LINE; for (const [x, y] of [[-.27, .55], [-.18, .53], [-.1, .56], [.27, .55], [.18, .53], [.1, .56], [0, .6]]) { c.beginPath(); c.ellipse(x, y, .007, .017, x * 1.4, 0, 7); c.fill(); } }
  else if (kind === 1) { for (const s of [-1, 1]) for (let i = 0; i < 5; i++) { c.beginPath(); c.ellipse(s * (.075 + i * .045), .475 + i * i * .0062, .034, .024, s * .5, 0, 7); S('#fbf7ea', .006); } c.beginPath(); c.moveTo(-.1, .47); c.quadraticCurveTo(0, .6, .1, .47); c.lineWidth = .012; c.strokeStyle = p.G; c.stroke(); c.beginPath(); c.arc(0, .545, .024, 0, 7); S(p.A); }
  else { poly(-.1, .455, -.27, .5, -.2, .565, 0, .53, .2, .565, .27, .5, .1, .455); S(p.G, .01); for (const x of [-.18, -.09, 0, .09, .18]) { c.beginPath(); c.arc(x, .512 - Math.abs(x) * .05, .012, 0, 7); S(p.B, .004); } }
  // neck and face
  c.beginPath(); c.moveTo(-.05, .4); c.lineTo(-.055, .475); c.quadraticCurveTo(0, .51, .055, .475); c.lineTo(.05, .4); c.closePath(); S('#e6c5a4', .007);
  c.beginPath(); c.moveTo(-.112, cy - .07); c.bezierCurveTo(-.118, cy + .02, -.098, cy + .085, -.045, cy + .122); c.quadraticCurveTo(0, cy + .146, .045, cy + .122); c.bezierCurveTo(.098, cy + .085, .118, cy + .02, .112, cy - .07); c.bezierCurveTo(.08, cy - .13, -.08, cy - .13, -.112, cy - .07); c.closePath(); S(p.SK, .009);
  if (kind !== 2) { c.fillStyle = 'rgba(200,80,60,.22)'; for (const s of [-1, 1]) { c.beginPath(); c.ellipse(s * .066, cy + .05, .024, .017, 0, 0, 7); c.fill(); } }
  for (const s of [-1, 1]) {
    c.beginPath(); c.moveTo(s * .022, cy - .003); c.quadraticCurveTo(s * .05, cy - .028, s * .08, cy + .001); c.quadraticCurveTo(s * .05, cy + .014, s * .022, cy - .003); S('#fffdf5', .0055);
    c.fillStyle = kind === 1 ? '#2d4a78' : '#3a2413'; c.beginPath(); c.arc(s * .05, cy - .005, .0098, 0, 7); c.fill();
    c.beginPath(); c.moveTo(s * .018, cy - .034); c.quadraticCurveTo(s * .055, cy - .062, s * .092, cy - .03); c.strokeStyle = kind === 2 ? '#6e675b' : '#5a3513'; c.lineWidth = kind === 1 ? .007 : .011; c.stroke();
  }
  c.strokeStyle = '#8a5a3a'; c.lineWidth = .006; c.beginPath(); c.moveTo(.012, cy - .025); c.quadraticCurveTo(.012, cy + .03, .02, cy + .046); c.quadraticCurveTo(.004, cy + .058, -.013, cy + .048); c.stroke();
  c.fillStyle = '#a82c2c'; c.beginPath(); c.moveTo(-.03, cy + .079); c.quadraticCurveTo(-.012, cy + .069, 0, cy + .074); c.quadraticCurveTo(.012, cy + .069, .03, cy + .079); c.quadraticCurveTo(0, cy + (kind === 1 ? .102 : .093), -.03, cy + .079); c.fill();
  if (kind === 2) { // beard and moustache
    c.beginPath(); c.moveTo(-.113, cy + .015); c.bezierCurveTo(-.09, cy + .07, -.06, cy + .06, -.035, cy + .056); c.quadraticCurveTo(0, cy + .045, .035, cy + .056); c.bezierCurveTo(.06, cy + .06, .09, cy + .07, .113, cy + .015); c.bezierCurveTo(.125, cy + .13, .07, cy + .19, 0, cy + .25); c.bezierCurveTo(-.07, cy + .19, -.125, cy + .13, -.113, cy + .015); c.closePath(); S(hair, .009);
    c.fillStyle = '#a82c2c'; c.beginPath(); c.ellipse(0, cy + .083, .026, .009, 0, 0, 7); c.fill();
    c.strokeStyle = 'rgba(35,28,18,.6)'; c.lineWidth = .005; for (let i = -4; i <= 4; i++) { c.beginPath(); c.moveTo(i * .021, cy + .105 - Math.abs(i) * .008); c.quadraticCurveTo(i * .02, cy + .16, i * .007, cy + .225 - Math.abs(i) * .01); c.stroke(); }
  }
  // headgear
  if (kind === 2) {
    c.beginPath(); c.moveTo(-.135, .225); c.lineTo(-.17, .085); c.lineTo(-.092, .145); c.lineTo(-.056, .05); c.lineTo(0, .132); c.lineTo(.056, .05); c.lineTo(.092, .145); c.lineTo(.17, .085); c.lineTo(.135, .225); c.quadraticCurveTo(0, .19, -.135, .225); c.closePath(); S(p.G, .01);
    for (const [x, y] of [[-.17, .08], [-.056, .045], [.056, .045], [.17, .08]]) { c.beginPath(); c.arc(x, y, .015, 0, 7); S('#fbf0cf', .006); }
    c.beginPath(); c.moveTo(-.135, .225); c.quadraticCurveTo(0, .19, .135, .225); c.lineTo(.13, .258); c.quadraticCurveTo(0, .222, -.13, .258); c.closePath(); S(p.A, .009); for (const x of [-.08, 0, .08]) { c.beginPath(); c.arc(x, .226 + x * x * 1.6, .011, 0, 7); S('#fbf0cf', .004); }
  } else if (kind === 1) {
    c.beginPath(); c.moveTo(-.125, .25); c.bezierCurveTo(-.12, .17, -.06, .165, 0, .2); c.bezierCurveTo(.06, .165, .12, .17, .125, .25); c.quadraticCurveTo(0, .16, -.125, .25); S(hair);
    c.beginPath(); c.moveTo(-.12, .195); c.lineTo(-.145, .105); c.lineTo(-.075, .145); c.lineTo(0, .055); c.lineTo(.075, .145); c.lineTo(.145, .105); c.lineTo(.12, .195); c.quadraticCurveTo(0, .15, -.12, .195); c.closePath(); S(p.G, .01);
    c.beginPath(); c.arc(0, .118, .018, 0, 7); S(p.A, .006); for (const [x, y] of [[-.145, .1], [0, .048], [.145, .1]]) { c.beginPath(); c.arc(x, y, .012, 0, 7); S('#fbf0cf', .006); }
  } else {
    c.beginPath(); c.moveTo(-.165, .235); c.bezierCurveTo(-.19, .1, -.04, .075, .1, .1); c.bezierCurveTo(.2, .12, .19, .2, .16, .235); c.quadraticCurveTo(0, .185, -.165, .235); c.closePath(); S(p.A, .01);
    c.beginPath(); c.moveTo(-.165, .235); c.quadraticCurveTo(0, .185, .16, .235); c.lineTo(.152, .262); c.quadraticCurveTo(0, .215, -.157, .262); c.closePath(); S(p.G, .009);
    c.beginPath(); c.moveTo(.115, .205); c.bezierCurveTo(.2, .15, .25, .08, .33, .07); c.bezierCurveTo(.32, .15, .23, .21, .115, .205); c.closePath(); S('#fbf7ea', .007); c.beginPath(); c.moveTo(.13, .2); c.quadraticCurveTo(.23, .16, .31, .085); c.strokeStyle = p.LINE; c.lineWidth = .004; c.stroke(); c.beginPath(); c.arc(.118, .205, .018, 0, 7); S(p.G, .006);
  }
  if (kind === 1) { // rose
    c.save(); c.translate(-.35, .43); c.beginPath(); c.moveTo(0, .02); c.quadraticCurveTo(.03, .2, .1, .33); c.strokeStyle = '#2f5a35'; c.lineWidth = .013; c.stroke();
    c.beginPath(); c.moveTo(.018, .14); c.quadraticCurveTo(-.06, .1, -.085, .15); c.quadraticCurveTo(-.03, .19, .018, .14); S('#3f7446', .006);
    for (let i = 0; i < 6; i++) { const a = i * 1.047; c.beginPath(); c.arc(Math.cos(a) * .04, Math.sin(a) * .04, .034, 0, 7); S('#c43140', .006); } c.beginPath(); c.arc(0, 0, .034, 0, 7); S('#e0606a', .006); c.beginPath(); c.arc(0, 0, .014, 0, 7); S(p.G, .005); c.restore();
  }
  // hand on the chest
  c.save(); c.translate(kind === 2 ? .27 : kind === 1 ? -.215 : -.27, .76); c.scale(kind === 2 ? 1 : -1, 1); c.rotate(-.25);
  c.beginPath(); c.roundRect(-.15, -.035, .1, .09, .02); S(p.G, .008);
  c.beginPath(); c.roundRect(-.06, -.03, .1, .075, .028); S(p.SK, .008); for (let i = 0; i < 4; i++) { c.beginPath(); c.roundRect(.022, -.03 + i * .019, .062, .018, .009); S(p.SK, .006); } c.restore();
  c.fillStyle = p.ink; suitPath(c, suit, kind === 0 ? .36 : -.36, .135 + (kind === 0 ? .16 : 0), .125);
}

export function drawBack(W: number): HTMLCanvasElement {
  const H = Math.round(W * CARD_H / CARD_W), cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d')!; paper(c, W, H);
  const m = W * .062, iw = W - 2 * m, ih = H - 2 * m;
  c.save(); c.beginPath(); c.roundRect(m, m, iw, ih, W * .035); c.clip();
  const g = c.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, H * .6); g.addColorStop(0, '#7d1420'); g.addColorStop(1, '#4d0a14');
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  // guilloche field: interfering waves in cream
  c.strokeStyle = 'rgba(246,226,190,.50)'; c.lineWidth = W * .0026;
  for (let f = 0; f < 2; f++) for (let i = -4; i < 58; i++) {
    c.beginPath();
    for (let y = 0; y <= H; y += H / 120) { const t = y / H * Math.PI * 2; c.lineTo((i / 54) * W + W * .03 * Math.sin(t * 9 + (f ? Math.PI : 0) + i * .35), y); }
    c.stroke();
  }
  c.restore();
  const frame = (o: number, lw: number, s: string, r: number) => { c.beginPath(); c.roundRect(m + o, m + o, iw - 2 * o, ih - 2 * o, r); c.lineWidth = lw; c.strokeStyle = s; c.stroke(); };
  frame(W * .024, W * .045, '#5a0d18', W * .02); frame(W * .008, W * .005, '#ecd3a0', W * .03); frame(W * .047, W * .007, '#ecd3a0', W * .015);
  for (let i = 0; i < 60; i++) { // pearls in the border
    const per = 2 * (iw + ih), s = (i + .5) / 60 * per, o = W * .027; let x, y;
    if (s < iw) { x = m + s; y = m + o; } else if (s < iw + ih) { x = W - m - o; y = m + s - iw; } else if (s < 2 * iw + ih) { x = m + s - iw - ih; y = H - m - o; } else { x = m + o; y = m + s - 2 * iw - ih; }
    x = Math.min(W - m - o, Math.max(m + o, x)); y = Math.min(H - m - o, Math.max(m + o, y));
    c.fillStyle = '#ecd3a0'; c.beginPath(); c.arc(x, y, W * .0055, 0, 7); c.fill();
  }
  // medallion
  c.save(); c.translate(W / 2, H / 2);
  c.fillStyle = '#4d0a14'; c.beginPath(); c.arc(0, 0, W * .272, 0, 7); c.fill();
  c.strokeStyle = '#ecd3a0'; c.lineWidth = W * .0028;
  for (let k = 0; k < 9; k++) { c.save(); c.rotate(k * Math.PI / 81); rosette(c, W * (.268 - k * .004), 9, .42); c.restore(); }
  for (let k = 0; k < 5; k++) { c.save(); c.rotate(k * Math.PI / 60); rosette(c, W * .19, 12, .22 + k * .03); c.restore(); }
  c.fillStyle = '#5f0f1b'; c.beginPath(); c.arc(0, 0, W * .125, 0, 7); c.fill(); c.lineWidth = W * .007; c.stroke();
  c.fillStyle = '#f3dfb4'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = serif(W * .115, 700); c.fillText('p2p', 0, -W * .008);
  c.restore();
  for (const s of [-1, 1]) { c.save(); c.translate(W / 2, H / 2); c.scale(1, s); c.translate(0, -H * .335); c.fillStyle = '#4d0a14'; c.beginPath(); c.arc(0, 0, W * .092, 0, 7); c.fill(); c.strokeStyle = '#ecd3a0'; c.lineWidth = W * .003; for (let k = 0; k < 4; k++) { c.save(); c.rotate(k * .1); rosette(c, W * .088, 8, .35); c.restore(); } c.fillStyle = '#f3dfb4'; suitPath(c, 3, 0, -W * .004, W * .07); c.restore(); }
  return cv;
}

export function canvasTexture(cv: HTMLCanvasElement, aniso: number): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; return t;
}
