// Geometry builders shared by the table, chips and cards.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CARD_H, CARD_T, CARD_W, CHIP_H, CHIP_R, R_FELT, ovalAt, ovalPerimeter } from './layout';
import { FACE_FRAC } from './chipart';

export interface ProfilePoint { r: number; y: number }
/** Sweep a cross-section (r outwards, y up) around the oval. uv in metres / tile. */
export function sweep(profile: ProfilePoint[], tile: [number, number], segs = 260, wobble?: (s: number, v: number, k: number) => number): THREE.BufferGeometry {
  const per = ovalPerimeter(R_FELT), n = profile.length, pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const len: number[] = [0]; for (let i = 1; i < n; i++) len.push(len[i - 1] + Math.hypot(profile[i].r - profile[i - 1].r, profile[i].y - profile[i - 1].y));
  const reps = Math.max(1, Math.round(per / tile[0]));
  const nr = profile.map((_, i) => { const a = profile[Math.max(0, i - 1)], b = profile[Math.min(n - 1, i + 1)], l = Math.hypot(b.r - a.r, b.y - a.y) || 1; return [-(b.y - a.y) / l, (b.r - a.r) / l]; });
  for (let j = 0; j <= segs; j++) {
    const s = (j / segs) * per, o = ovalAt(s, R_FELT);
    for (let i = 0; i < n; i++) {
      const w = wobble ? wobble(j / segs, len[i], i) : 0, d = profile[i].r - R_FELT + nr[i][0] * w;
      pos.push(o.x + o.nx * d, profile[i].y + nr[i][1] * w, o.z + o.nz * d); uv.push(j / segs * reps, len[i] / tile[1]);
    }
  }
  for (let j = 0; j < segs; j++) for (let i = 0; i < n - 1; i++) { const a = j * n + i, b = a + n; idx.push(a, b, a + 1, a + 1, b, b + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  g.computeVertexNormals();
  const N = g.getAttribute('normal') as THREE.BufferAttribute; // close the seam
  for (let i = 0; i < n; i++) { const b = segs * n + i, v = new THREE.Vector3(N.getX(i) + N.getX(b), N.getY(i) + N.getY(b), N.getZ(i) + N.getZ(b)).normalize(); N.setXYZ(i, v.x, v.y, v.z); N.setXYZ(b, v.x, v.y, v.z); }
  return g;
}

export function lathe(pts: [number, number][], seg = 64): THREE.BufferGeometry { return new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg); }

export function box(w: number, h: number, d: number, x = 0, y = 0, z = 0): THREE.BufferGeometry { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return g; }

/** Box with bevelled edges (single chamfer, smooth-ish). Cheap and catches highlights. */
export function bevelBox(w: number, h: number, d: number, b: number, x = 0, y = 0, z = 0): THREE.BufferGeometry {
  const s = new THREE.Shape(); s.moveTo(-w / 2 + b, -h / 2 + b); s.lineTo(w / 2 - b, -h / 2 + b); s.lineTo(w / 2 - b, h / 2 - b); s.lineTo(-w / 2 + b, h / 2 - b); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: d - 2 * b, bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelSegments: 2 }); g.translate(x, y, z - d / 2 + b); return g;
}
export function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = list.map((g) => { const k = g.index ? g.toNonIndexed() : g; for (const a of Object.keys(k.attributes)) if (!['position', 'normal', 'uv'].includes(a)) k.deleteAttribute(a); return k; });
  const m = mergeGeometries(flat, false)!; for (const g of list) g.dispose(); return m;
}
/** World-planar uv for boxes so wood keeps its scale: grain along the longest axis of each face. */
export function boxUV(g: THREE.BufferGeometry, tu: number, tv: number, vertical = true): THREE.BufferGeometry {
  const p = g.getAttribute('position'), n = g.getAttribute('normal'), uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i)); const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    let u: number, v: number;
    if (ay > ax && ay > az) { u = x; v = z; } else { const h = ax > az ? z : x; if (vertical) { u = y; v = h; } else { u = h; v = y; } }
    uv[i * 2] = u / tu; uv[i * 2 + 1] = v / tv;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); return g;
}

/** One casino chip, y = 0..CHIP_H, faces up; atlas uv as in chipart.ts. */
export function chipGeometry(seg: number): THREE.BufferGeometry {
  const H = CHIP_H, R = CHIP_R, F = FACE_FRAC;
  // radius fraction, height, on the face atlas?
  const top: [number, number][] = [[0, H - .00022], [.605, H - .00022], [.635, H], [.93, H], [.975, H - .0003], [.995, H - .0009]];
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const ring = (rf: number, y: number, nr: number, ny: number, side: number | null) => {
    const s = pos.length / 3;
    for (let i = 0; i <= seg; i++) {
      const a = i / seg * Math.PI * 2, cx = Math.cos(a), cz = Math.sin(a), l = Math.hypot(nr, ny) || 1;
      pos.push(cx * rf * R, y, cz * rf * R); nor.push(cx * nr / l, ny / l, cz * nr / l);
      if (side === null) uv.push(.5 + .5 * rf * cx, 1 - F * (.5 + .5 * rf * cz)); else uv.push(i / seg, (1 - F) * side);
    }
    return s;
  };
  const link = (a: number, b: number, flip = false) => { for (let i = 0; i < seg; i++) if (flip) idx.push(a + i, b + i, a + i + 1, b + i, b + i + 1, a + i + 1); else idx.push(a + i, a + i + 1, b + i, b + i, a + i + 1, b + i + 1); };
  const N: [number, number][] = [[0, 1], [-.12, 1], [-.12, 1], [.12, 1], [.55, .8], [.95, .35]];
  const tops = top.map(([r, y], i) => ring(r, y, N[i][0], N[i][1], null)); for (let i = 0; i < tops.length - 1; i++) link(tops[i], tops[i + 1]);
  const s0 = ring(.995, H - .0009, .95, .3, .92), s1 = ring(1, H * .5, 1, 0, .5), s2 = ring(.995, .0009, .95, -.3, .08); link(s0, s1); link(s1, s2);
  const bot = top.map(([r, y], i) => ring(r, H - y, N[i][0], -N[i][1], null)); for (let i = 0; i < bot.length - 1; i++) link(bot[i], bot[i + 1], true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); return g;
}

/**
 * Card lying flat, face up (+y), top edge towards -z. Groups: 0 face, 1 back, 2 edge.
 * A shallow cylindrical + corner bend: cards that have been handled are never planar.
 */
export function cardGeometry(bend: number): THREE.BufferGeometry {
  const W = CARD_W / 2, H = CARD_H / 2, rad = .0062, nx = 12, T = CARD_T;
  const rows: number[] = []; for (let i = 0; i <= 5; i++) rows.push(-H + rad * (1 - Math.cos(i / 5 * Math.PI / 2))); for (let i = 1; i < 10; i++) rows.push(-H + rad + (2 * H - 2 * rad) * i / 10); for (let i = 5; i >= 0; i--) rows.push(H - rad * (1 - Math.cos(i / 5 * Math.PI / 2)));
  const half = (z: number) => { const d = Math.abs(z) - (H - rad); return d <= 0 ? W : W - rad + Math.sqrt(Math.max(0, rad * rad - d * d)); };
  const lift = (x: number, z: number) => bend * (.75 * (x / W) ** 2 + .35 * (z / H) ** 2 + .25 * (x / W) * (z / H) * (z / H));
  const pos: number[] = [], uv: number[] = [], idx: [number[], number[], number[]] = [[], [], []], ny = rows.length;
  for (const top of [1, 0]) for (const z of rows) for (let i = 0; i <= nx; i++) { const x = half(z) * (i / nx * 2 - 1); pos.push(x, lift(x, z) + top * T, z); uv.push(top ? x / (2 * W) + .5 : .5 - x / (2 * W), .5 - z / (2 * H)); }
  const o = ny * (nx + 1);
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + nx + 1; idx[0].push(a, b, a + 1, a + 1, b, b + 1); idx[1].push(o + a, o + a + 1, o + b, o + b, o + a + 1, o + b + 1); }
  const loop: number[] = []; for (let i = 0; i <= nx; i++) loop.push(i); for (let j = 1; j < ny; j++) loop.push(j * (nx + 1) + nx); for (let i = nx - 1; i >= 0; i--) loop.push((ny - 1) * (nx + 1) + i); for (let j = ny - 2; j > 0; j--) loop.push(j * (nx + 1));
  const e0 = pos.length / 3; for (const k of [...loop, loop[0]]) for (const q of [k, k + o]) { pos.push(pos[q * 3], pos[q * 3 + 1], pos[q * 3 + 2]); uv.push(0, 0); }
  for (let i = 0; i < loop.length; i++) { const a = e0 + i * 2; idx[2].push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex([...idx[0], ...idx[1], ...idx[2]]);
  let s = 0; idx.forEach((q, i) => { g.addGroup(s, q.length, i); s += q.length; }); g.computeVertexNormals(); return g;
}
