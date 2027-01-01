// Chip faces and edges. One atlas per denomination: the face disc in the upper square, the edge strip below.
import * as THREE from 'three';
import { serif, suitPath } from './cardart';

export const CHIP_COLORS: { base: string; spot: string; spot2: string; ink: string }[] = [
  { base: '#7fa3b8', spot: '#f1ead9', spot2: '#38505f', ink: '#24363f' }, // 0.1
  { base: '#e6dfcd', spot: '#2c4a86', spot2: '#a4242c', ink: '#2b2a28' }, // 1
  { base: '#a3141d', spot: '#efe6d2', spot2: '#e3b04a', ink: '#8a1018' }, // 5
  { base: '#0d6a3f', spot: '#f0e8d4', spot2: '#e08a2c', ink: '#0b5231' }, // 25
  { base: '#17171b', spot: '#efe7d6', spot2: '#b8b3a8', ink: '#17171b' }, // 100
  { base: '#4d2178', spot: '#efe2c4', spot2: '#d98ab0', ink: '#43196b' }, // 500
  { base: '#d89a1c', spot: '#1d1b1c', spot2: '#8d1520', ink: '#7a4d05' }, // 1K
  { base: '#c24a12', spot: '#f1e7d0', spot2: '#1c2f5e', ink: '#8f340b' }, // 5K
  { base: '#17417e', spot: '#f0e6cd', spot2: '#d3a13b', ink: '#133668' }, // 25K
  { base: '#6e1030', spot: '#dfb65a', spot2: '#f3e8d0', ink: '#5b0c27' }, // 100K
  { base: '#33363c', spot: '#dcb458', spot2: '#dcb458', ink: '#2c2e33' }, // 1M
];
export const FACE_FRAC = 0.875; // of atlas height; the rest is the edge strip
const N_SPOTS = 6;

export function drawChip(d: number, label: string, S: number): HTMLCanvasElement {
  const cv = document.createElement('canvas'); cv.width = S; cv.height = Math.round(S / FACE_FRAC);
  const c = cv.getContext('2d', { willReadFrequently: true })!, P = CHIP_COLORS[d], R = S / 2, foil = d >= 8;
  c.fillStyle = P.base; c.fillRect(0, 0, S, cv.height);
  c.save(); c.translate(R, R);
  for (let i = 0; i < N_SPOTS; i++) { // edge spots: a wide insert split by a contrasting sliver
    const a = i / N_SPOTS * Math.PI * 2, w = .165;
    const wedge = (x0: number, x1: number, r0: number, col: string) => { c.beginPath(); c.arc(0, 0, R * 1.03, a + x0, a + x1); c.arc(0, 0, R * r0, a + x1 * 1.12, a + x0 * 1.12, true); c.closePath(); c.fillStyle = col; c.fill(); };
    wedge(-w, w, .765, P.spot); wedge(-w * .3, w * .3, .765, P.spot2);
  }
  // inlay: paper disc under the clay
  c.beginPath(); c.arc(0, 0, R * .60, 0, 7); c.fillStyle = '#f2ebda'; c.fill();
  c.lineWidth = R * .034; c.strokeStyle = foil ? '#c99b3f' : P.ink; c.beginPath(); c.arc(0, 0, R * .545, 0, 7); c.stroke();
  c.lineWidth = R * .008; c.beginPath(); c.arc(0, 0, R * .505, 0, 7); c.stroke();
  c.fillStyle = P.ink; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.font = serif(R * (label.length > 3 ? .33 : label.length > 2 ? .40 : .50), 750); c.fillText(label, 0, R * .015);
  const ring = (t: string, r: number, a0: number) => { c.font = `600 ${R * .072}px Inter, Arial, sans-serif`; const step = .172; [...t].forEach((ch, i) => { c.save(); c.rotate(a0 + (i - (t.length - 1) / 2) * step); c.translate(0, -r); c.fillText(ch, 0, 0); c.restore(); }); };
  ring('p2pCHIP', R * .415, 0); ring('p2pCHIP', R * .415, Math.PI);
  for (const s of [-1, 1]) suitPath(c, 3, s * R * .415, 0, R * .075);
  c.restore();
  // clay speckle: tiny and faint, moulded compounds are never one flat colour
  const im = c.getImageData(0, 0, S, cv.height), px = im.data;
  let seed = 7 + d * 31;
  for (let i = 0; i < px.length; i += 4) { seed = (seed * 1664525 + 1013904223) | 0; const n = ((seed >>> 24) / 255 - .5) * 9; px[i] += n; px[i + 1] += n; px[i + 2] += n; }
  c.putImageData(im, 0, 0);
  const y0 = S; // edge strip, u = angle
  c.fillStyle = P.base; c.fillRect(0, y0, S, cv.height - y0);
  for (let i = -1; i <= N_SPOTS; i++) { const x = (i / N_SPOTS) * S, w = .165 / (Math.PI * 2) * S; c.fillStyle = P.spot; c.fillRect(x - w, y0, 2 * w, S); c.fillStyle = P.spot2; c.fillRect(x - w * .3, y0, .6 * w, S); }
  return cv;
}

/** Height map of the mould: suits pressed in the rim, a recessed inlay. Shared by every chip. */
export function drawChipHeight(S: number): HTMLCanvasElement {
  const cv = document.createElement('canvas'); cv.width = S; cv.height = Math.round(S / FACE_FRAC);
  const c = cv.getContext('2d')!, R = S / 2;
  c.fillStyle = '#808080'; c.fillRect(0, 0, S, cv.height);
  c.save(); c.translate(R, R); 
  c.beginPath(); c.arc(0, 0, R * .615, 0, 7); c.fillStyle = '#5c5c5c'; c.fill();
  c.lineWidth = R * .02; c.strokeStyle = '#a8a8a8'; c.beginPath(); c.arc(0, 0, R * .64, 0, 7); c.stroke();
  c.strokeStyle = '#a0a0a0'; c.beginPath(); c.arc(0, 0, R * .905, 0, 7); c.stroke();
  for (let i = 0; i < 24; i++) { c.save(); c.rotate((i + .5) / 24 * Math.PI * 2); c.translate(0, -R * .775); c.fillStyle = '#484848'; suitPath(c, i % 4, 0, 0, R * .135); c.restore(); }
  c.restore();
  const out = document.createElement('canvas'); out.width = cv.width; out.height = cv.height; const o = out.getContext('2d', { willReadFrequently: true })!; o.fillStyle = '#808080'; o.fillRect(0, 0, S, cv.height); o.filter = `blur(${S * .0022}px)`; o.drawImage(cv, 0, 0); return out;
}

/** Tangent-space normal map from a grey canvas. */
export function heightToNormal(cv: HTMLCanvasElement, k: number, aniso: number): THREE.Texture {
  const w = cv.width, h = cv.height, s = cv.getContext('2d')!.getImageData(0, 0, w, h).data, o = new Uint8Array(w * h * 4);
  const H = (x: number, y: number) => s[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (H(x + 1, y) - H(x - 1, y)) * k, dy = (H(x, y - 1) - H(x, y + 1)) * k, l = 1 / Math.hypot(dx, dy, 1), i = ((h - 1 - y) * w + x) * 4;
    o[i] = (-dx * l * .5 + .5) * 255; o[i + 1] = (-dy * l * .5 + .5) * 255; o[i + 2] = (l * .5 + .5) * 255; o[i + 3] = 255;
  }
  const t = new THREE.DataTexture(o, w, h); t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = aniso; t.needsUpdate = true; return t;
}
