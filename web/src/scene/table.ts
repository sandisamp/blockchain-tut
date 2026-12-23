// The poker table, its cup holders, deck tray, card rest and the glass on it.
import * as THREE from 'three';
import { FELT_HALF, type Mats } from './mats';
import { bevelBox, boxUV, lathe, merge, sweep, type ProfilePoint } from './geo';
import { CARD_H, CARD_T, CARD_W, FLOOR_Y, L, R_FELT, R_RAIL, R_WOOD, deckPose, gapFracs, ovalAt, ovalFrac, ovalPerimeter } from './layout';
import { serif } from './cardart';
import { heightToNormal } from './chipart';

const WOOD_Y = 0.006;
const mesh = (g: THREE.BufferGeometry, m: THREE.Material | THREE.Material[], cast = true, recv = true) => { const k = new THREE.Mesh(g, m); k.castShadow = cast; k.receiveShadow = recv; return k; };

/** Racetrack piece with a hole for the cup. Pieces are coplanar and share one continuous uv, so no joint shows. */
function woodSegment(f0: number, f1: number, hole: THREE.Vector2, hr: number): THREE.BufferGeometry {
  const per = ovalPerimeter(R_FELT), n = Math.max(24, Math.round((f1 - f0) * 200)), s = new THREE.Shape();
  const at = (f: number, r: number) => { const q = ovalFrac(f, R_FELT); return [q.x + q.nx * (r - R_FELT), -(q.z + q.nz * (r - R_FELT))] as const; };
  const a = f0, b = f1;
  for (let i = 0; i <= n; i++) { const [x, y] = at(a + (b - a) * i / n, R_WOOD + .004); if (i) s.lineTo(x, y); else s.moveTo(x, y); }
  for (let i = n; i >= 0; i--) { const [x, y] = at(a + (b - a) * i / n, R_FELT + .0075); s.lineTo(x, y); }
  const h = new THREE.Path(); h.absarc(hole.x, -hole.y, hr, 0, Math.PI * 2, true); s.holes.push(h);
  const g = new THREE.ExtrudeGeometry(s, { depth: .014, bevelEnabled: false, curveSegments: 40 });
  g.rotateX(-Math.PI / 2); g.translate(0, WOOD_Y - .014, 0);
  // The shader derives the grain direction per pixel; it only needs to know which part of the lap this piece is.
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 2).fill((f0 + f1) / 2 * per), 2)); return g;
}
/** Wood whose grain follows the oval exactly: (arc length, radius) is evaluated per pixel, unwrapped around each piece. */
function trackWood(m: THREE.MeshPhysicalMaterial): THREE.MeshPhysicalMaterial {
  const k = m.clone(), per = ovalPerimeter(R_FELT), f = (x: number) => x.toFixed(6);
  k.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vTrack;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvTrack=vec3(position.xz,uv.x);');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vTrack;
      vec2 trackUv(){ float x=vTrack.x,z=vTrack.y,s,r; const float L=${f(L)},R=${f(R_FELT)},A=${f(Math.PI * R_FELT)},P=${f(per)};
        if(abs(x)<=L){ r=abs(z); s=z>0.?-x:2.*L+A+x; } else if(x<0.){ r=length(vec2(x+L,z)); s=L+atan(-(x+L),z)*R; } else { r=length(vec2(x-L,z)); s=3.*L+A+atan(x-L,-z)*R; }
        s+=P*floor((vTrack.z-s)/P+.5); return vec2(s/P*8.,r/.16); }`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
      vec2 tkUv=trackUv();
      #define vMapUv tkUv
      #define vNormalMapUv tkUv
      #define vRoughnessMapUv tkUv
      #define vClearcoatRoughnessMapUv tkUv`);
  };
  k.customProgramCacheKey = () => 'track'; return k;
}

function railProfile(): ProfilePoint[] {
  const a = (R_RAIL - R_WOOD) / 2, c = R_WOOD + a, out: ProfilePoint[] = [], n = 46;
  for (let i = 0; i <= n; i++) {
    const t = Math.PI * 1.03 - (i / n) * Math.PI * 1.50, co = Math.cos(t), si = Math.sin(t), e = 2 / 2.7;
    let r = c + a * Math.sign(co) * Math.abs(co) ** e, y = .004 + (si > 0 ? .050 : .075) * Math.sign(si) * Math.abs(si) ** (si > 0 ? e : 1);
    const u = (r - c) / a; // seams: two piping grooves where the top panel meets the sides
    for (const [s, w] of [[-.74, .045], [.74, .045]]) { const d = Math.exp(-(((u - s) / w) ** 2)); if (si > 0) { y -= d * .0024; r -= Math.sign(s) * d * .0012; } }
    out.push({ r, y });
  }
  return out;
}
function stitches(mat: THREE.Material): THREE.InstancedMesh {
  const per = ovalPerimeter(R_FELT), a = (R_RAIL - R_WOOD) / 2, c = R_WOOD + a, n = Math.round(per / .0072), g = new THREE.CapsuleGeometry(.00062, .0040, 3, 6); g.rotateZ(Math.PI / 2);
  const m = new THREE.InstancedMesh(g, mat, n * 2), o = new THREE.Object3D(); let k = 0;
  for (const u of [-.61, .61]) {
    const y = .004 + .050 * (1 - Math.abs(u) ** 2.7) ** (1 / 2.7);
    for (let i = 0; i < n; i++) { const q = ovalAt(i / n * per, R_FELT), d = c + u * a - R_FELT; o.position.set(q.x + q.nx * d, y + .0001, q.z + q.nz * d); o.rotation.set(0, Math.atan2(q.nx, q.nz) + .16, Math.sin(i * 3.1) * .05); o.updateMatrix(); m.setMatrixAt(k++, o.matrix); }
  }
  m.receiveShadow = true; m.frustumCulled = false; return m;
}

export interface TableParts { group: THREE.Group; setLayout(max: number, mine: boolean): void; deckTop: number; dispose(): void }

export function buildTable(m: Mats, backTex: THREE.Texture): TableParts {
  const group = new THREE.Group(), dyn = new THREE.Group(); group.add(dyn);
  // felt
  const felt = new THREE.PlaneGeometry(1, 1); { // stadium fan with planar uv
    const N = 240, pos = [0, 0, 0], uv = [.5, .5], idx: number[] = [];
    for (let i = 0; i < N; i++) { const q = ovalFrac(i / N, R_FELT + .002); pos.push(q.x, 0, q.z); uv.push(q.x / (2 * FELT_HALF.x) + .5, .5 - q.z / (2 * FELT_HALF.z)); idx.push(0, 1 + (i + 1) % N, 1 + i); }
    felt.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); felt.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3)); felt.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); felt.setIndex(idx);
  }
  group.add(mesh(felt, m.felt, false));
  // brass bead between felt and wood, thin inlay line in the wood
  const bead: ProfilePoint[] = Array.from({ length: 9 }, (_, i) => { const t = Math.PI - i / 8 * Math.PI; return { r: R_FELT + .0042 + .0042 * Math.cos(t), y: .0038 + .0042 * Math.sin(t) }; });
  bead.unshift({ r: R_FELT, y: -.004 }); bead.push({ r: R_FELT + .0084, y: -.002 });
  group.add(mesh(sweep(bead, [.4, .1]), m.brass));
  const r1 = R_WOOD - .0095; group.add(mesh(sweep([{ r: r1, y: WOOD_Y - .002 }, { r: r1 + .0001, y: WOOD_Y + .00025 }, { r: r1 + .0021, y: WOOD_Y + .00025 }, { r: r1 + .0022, y: WOOD_Y - .002 }], [.4, .1]), m.brass, false));
  // rail
  const wob = (s: number, _v: number, i: number) => { const t = s * Math.PI * 2, w = Math.sin(i / 46 * Math.PI); return w * w * (.00035 * Math.sin(t * 37 + i * .31) + .0003 * Math.sin(t * 61 - i * .5) + .0004 * Math.sin(t * 13)); };
  group.add(mesh(sweep(railProfile(), [.115, .115], 420, wob), m.leather));
  group.add(stitches(m.thread));
  // apron, underside and pedestal
  group.add(mesh(sweep([{ r: R_WOOD + .03, y: -.058 }, { r: R_RAIL - .013, y: -.058 }, { r: R_RAIL - .012, y: -.061 }, { r: R_RAIL - .014, y: -.075 }, { r: R_RAIL - .03, y: -.08 }, { r: R_RAIL - .035, y: -.15 }, { r: R_RAIL - .05, y: -.155 }, { r: .1, y: -.155 }], [.6, .3], 160), m.under));
  group.add(mesh(sweep([{ r: R_RAIL - .008, y: -.068 }, { r: R_RAIL - .0085, y: -.073 }, { r: R_RAIL - .02, y: -.0745 }], [.4, .1], 160), m.brassUnder));
  for (const x of [-.5, .5]) { const g = lathe([[.001, -.15], [.1, -.15], [.12, -.2], [.085, -.26], [.1, -.55], [.17, -.66], [.27, -.72], [.28, FLOOR_Y]], 40); g.translate(x, 0, 0); group.add(mesh(g, m.under)); }

  const cupG = lathe([[.0335, WOOD_Y - .001], [.0335, WOOD_Y + .0016], [.0350, WOOD_Y + .0026], [.0375, WOOD_Y + .0022], [.0392, WOOD_Y + .0002]].reverse() as [number, number][], 72);
  const cupIn = lathe([[.0335, WOOD_Y + .001], [.0330, -.056], [.030, -.058], [.0001, -.058]], 56); const cupBack = m.brassBrushed.clone(); cupBack.side = THREE.DoubleSide;
  const brass = m.brass, track = trackWood(m.wood);
  // deck tray: walnut block, brass gallery, the undealt cards
  const tray = new THREE.Group();
  { const w = CARD_W + .022, d = CARD_H + .022;
    tray.add(mesh(boxUV(bevelBox(w, .009, d, .0018, 0, .0045, 0), .4, .16), m.wood));
    const lip = .0022, rail = (x: number, z: number, a: number, b: number) => bevelBox(a, .010, b, .0006, x, .012, z); const o = CARD_W / 2 + .004, q = CARD_H / 2 + .004;
    tray.add(mesh(merge([rail(-o, 0, lip, CARD_H * .55), rail(o, 0, lip, CARD_H * .55), rail(0, -q, CARD_W * .6, lip), rail(0, q, CARD_W * .6, lip)]), brass));
    const paperEdge = edgeStack(), backM = new THREE.MeshPhysicalMaterial({ ...m.cardBase, map: backTex });
    const stack = new THREE.BoxGeometry(CARD_W, .0185, CARD_H); stack.translate(0, .009 + .00925, 0);
    { const p = stack.getAttribute('position') as THREE.BufferAttribute; for (let i = 0; i < p.count; i++) if (p.getY(i) > .02) { p.setX(i, p.getX(i) + .0009); p.setZ(i, p.getZ(i) - .0012); } }
    tray.add(mesh(stack, [paperEdge, paperEdge, backM, paperEdge, paperEdge, paperEdge])); }
  group.add(tray);

  // card rest in front of me: my cards lean on it so they face the camera
  const rest = new THREE.Group();
  { const s = new THREE.Shape(), a = REST.tilt, len = REST.len; s.moveTo(0, 0); s.lineTo(len * Math.cos(a), len * Math.sin(a)); s.lineTo(len * Math.cos(a) + .006, len * Math.sin(a)); s.lineTo(len * Math.cos(a) + .022, 0); s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: REST.w, bevelEnabled: true, bevelSize: .0008, bevelThickness: .0008, bevelSegments: 2 }); g.translate(0, 0, -REST.w / 2); g.rotateY(Math.PI / 2); g.translate(0, .0008, 0); boxUV(g, .5, .16, false);
    rest.add(mesh(g, m.wood)); const lip = bevelBox(REST.w, .0085, .0024, .0008, 0, .0045, .0022); rest.add(mesh(lip, brass)); rest.position.set(0, 0, REST.z); }
  group.add(rest);

  const setLayout = (max: number, mine: boolean) => {
    for (const c of [...dyn.children]) { dyn.remove(c); if ((c as THREE.Mesh).userData.own) (c as THREE.Mesh).geometry.dispose(); }
    gapFracs(max).forEach((f, i) => {
      const q = ovalFrac(f, (R_FELT + R_WOOD) / 2 - .0005), a = i / max, b = (i + 1) / max, s = mesh(woodSegment(a, b, new THREE.Vector2(q.x, q.z), .0342), track); s.userData.own = true; dyn.add(s);
      const c = mesh(cupG, brass), k = mesh(cupIn, cupBack, false); c.position.set(q.x, 0, q.z); k.position.copy(c.position); dyn.add(c, k);
    });
    const d = deckPose(); tray.position.set(d.x, 0, d.z); tray.rotation.y = d.yaw;
    rest.visible = mine;
  };
  return { group, setLayout, deckTop: .0275 + CARD_T, dispose() { group.traverse((o) => (o as THREE.Mesh).geometry?.dispose()); cupG.dispose(); cupIn.dispose(); } };
}

/** My cards lean on a wedge: base line at z, tilted towards the eye. */
export const REST = { z: R_FELT - .020, tilt: .66, len: .074, w: .245 };

function edgeStack(): THREE.Material {
  const cv = document.createElement('canvas'); cv.width = 32; cv.height = 256; const c = cv.getContext('2d')!; c.fillStyle = '#d9d2c1'; c.fillRect(0, 0, 32, 256);
  for (let i = 0; i < 40; i++) { c.fillStyle = `rgba(70,55,40,${.25 + .3 * Math.abs(Math.sin(i * 7.3))})`; c.fillRect(0, i * 6.4, 32, 1.4); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return new THREE.MeshPhysicalMaterial({ map: t, roughness: .85 });
}

export function buildButton(brass: THREE.Material, aniso: number): THREE.Mesh {
  const S = 512, cv = document.createElement('canvas'), ht = document.createElement('canvas'); cv.width = cv.height = ht.width = ht.height = S;
  const c = cv.getContext('2d')!, h = ht.getContext('2d')!; c.fillStyle = '#d6a751'; c.fillRect(0, 0, S, S); h.fillStyle = '#909090'; h.fillRect(0, 0, S, S); h.filter = 'blur(1.2px)';
  const both = (f: (k: CanvasRenderingContext2D) => void, a: string, b: string) => { c.fillStyle = c.strokeStyle = a; h.fillStyle = h.strokeStyle = b; f(c); f(h); };
  both((k) => { k.lineWidth = 10; k.beginPath(); k.arc(256, 256, 218, 0, 7); k.stroke(); k.lineWidth = 4; k.beginPath(); k.arc(256, 256, 196, 0, 7); k.stroke(); k.font = serif(250, 700); k.textAlign = 'center'; k.textBaseline = 'middle'; k.fillText('D', 256, 262); k.font = serif(42, 700); k.fillText('DEALER', 256, 402); }, '#140d06', '#303030');
  const map = new THREE.CanvasTexture(cv); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = aniso;
  const top = new THREE.MeshPhysicalMaterial({ map, metalness: .85, roughness: .32, normalMap: heightToNormal(ht, 2.2, aniso), clearcoat: .4, clearcoatRoughness: .15 });
  const g = lathe([[.0001, 0], [.0255, 0], [.027, .0012], [.0274, .004], [.0266, .0062], [.0245, .0072], [.0235, .0066]], 72);
  const b = mesh(g, brass), d = mesh(new THREE.CircleGeometry(.0237, 64).rotateX(-Math.PI / 2).translate(0, .0067, 0), top, false); b.add(d); return b;
}
