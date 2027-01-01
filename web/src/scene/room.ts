// The lounge around the table. Lit by cheap analytic lamps injected into the materials, captured once for reflections.
import * as THREE from 'three';
import type { Mats } from './mats';
import { bevelBox, box, boxUV, lathe, merge } from './geo';
import { FLOOR_Y as F, LAMP, seatLayout } from './layout';

const X = 3.3, ZB = -3.1, ZF = 3.0, TOP = 1.98;
interface Lamp { p: [number, number, number]; c: [number, number, number]; i: number; r: number }
const W: [number, number, number] = [1, .56, .24], AMB: [number, number, number] = [1, .50, .18];
const LAMPS: Lamp[] = [
  { p: [-2.42, .30, -2.62], c: W, i: .62, r: .10 }, { p: [2.12, .30, -2.66], c: W, i: .52, r: .10 },      // table lamps
  { p: [-3.12, .78, -.9], c: W, i: .30, r: .06 }, { p: [3.12, .78, -.9], c: W, i: .30, r: .06 },           // sconces
  { p: [-3.12, .78, 1.1], c: W, i: .28, r: .06 }, { p: [3.12, .78, 1.1], c: W, i: .28, r: .06 },
  { p: [2.92, .10, -1.95], c: AMB, i: .30, r: .2 }, { p: [-1.9, .75, 2.8], c: W, i: .34, r: .08 },
];
const lampU = { lampP: { value: LAMPS.map((l) => new THREE.Vector4(...l.p, l.r)) }, lampC: { value: LAMPS.map((l) => new THREE.Vector3(...l.c).multiplyScalar(l.i * 1.7)) } };

/** Adds diffuse light from the room lamps; an order of magnitude cheaper than real point lights. */
export function roomLit<T extends THREE.MeshStandardMaterial>(m: T, gain = 1): T {
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, lampU);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLampW;').replace('#include <project_vertex>', `#include <project_vertex>
      { vec4 lw=vec4(transformed,1.);
      #ifdef USE_INSTANCING
        lw=instanceMatrix*lw;
      #endif
      vLampW=(modelMatrix*lw).xyz; }`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vLampW; uniform vec4 lampP[${LAMPS.length}]; uniform vec3 lampC[${LAMPS.length}];`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      { vec3 wn=inverseTransformDirection(normal,viewMatrix), e=vec3(0.);
        float up=mix(.18,1.,smoothstep(-.7,.15,wn.y)); reflectedLight.indirectDiffuse*=up; reflectedLight.indirectSpecular*=up; // undersides do not see the lit felt
        for(int i=0;i<${LAMPS.length};i++){ vec3 d=lampP[i].xyz-vLampW; float q=dot(d,d); float w=lampP[i].w; e+=lampC[i]*max(0.,(dot(wn,d)/sqrt(q)+.25)/1.25)/(q+w*w); }
        reflectedLight.indirectDiffuse+=e*material.diffuseColor*(${(gain / Math.PI).toFixed(4)}); }`);
  };
  m.customProgramCacheKey = () => 'lamp' + gain; return m;
}

function cityTexture(w: number): THREE.CanvasTexture {
  const h = w / 2, cv = document.createElement('canvas'); cv.width = w; cv.height = h; const c = cv.getContext('2d')!; let sd = 11; const R = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
  const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#05070f'); g.addColorStop(.42, '#0c1222'); g.addColorStop(.56, '#2b2233'); g.addColorStop(.66, '#17131f'); g.addColorStop(1, '#06060a'); c.fillStyle = g; c.fillRect(0, 0, w, h);
  const cols = ['255,190,110', '255,160,80', '255,214,160', '190,214,255', '255,120,70', '255,236,205'];
  const u = w / 2048; 
  const layer = (blur: number, draw: (k: CanvasRenderingContext2D) => void) => { // blurred once as a whole: a filter per shape would take seconds
    const t = document.createElement('canvas'); t.width = w; t.height = h; draw(t.getContext('2d')!); c.filter = `blur(${blur * u}px)`; c.drawImage(t, 0, 0); c.filter = 'none'; };
  layer(7, (c) => {
  for (let k = 0; k < 3; k++) for (let i = 0; i < 26; i++) { // towers, far to near, their windows melting into columns of light
    const bw = (45 + R() * 90) * u * (1 + k * .5), bh = h * (.10 + R() * .26 + k * .09), x = R() * w, y = h * (.66 + k * .10) - bh; c.fillStyle = ['#141826', '#0d101b', '#07080e'][k]; c.fillRect(x, y, bw, h);
    const st = 11 * u * (1 + k * .5), col = cols[Math.floor(R() * 4)]; for (let yy = y + st; yy < h; yy += st) for (let xx = x + st * .6; xx < x + bw - st * .5; xx += st) if (R() < .30) { c.fillStyle = `rgba(${col},${.25 + R() * .6})`; c.fillRect(xx, yy, st * .55, st * .5); }
  }
  });
  c.globalCompositeOperation = 'lighter';
  layer(1.6, (c) => { c.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 900; i++) { // out-of-focus discs, brighter at the rim like a real lens
    const y = h * (.40 + Math.pow(R(), .8) * .60), x = R() * w, r = (4.5 + R() * 6.5 + (y / h) * 4) * u, a = .04 + Math.pow(R(), 3) * .38, col = cols[Math.floor(R() * cols.length)];
    c.fillStyle = `rgba(${col},${a})`; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); c.strokeStyle = `rgba(${col},${a * .45})`; c.lineWidth = 1.5 * u; c.stroke();
  }
  });
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/** Tub chair, channel-tufted, facing +z towards nothing: seat side is -z after placement. */
function chairShell(): THREE.BufferGeometry {
  const na = 120, arc = 2.05, pos: number[] = [], uv: number[] = [], idx: number[] = [], th = .078; let np = 0;
  for (let i = 0; i <= na; i++) {
    const a = (i / na * 2 - 1) * arc, t = Math.abs(a) / arc, s = THREE.MathUtils.smoothstep(t, .42, .86), top = THREE.MathUtils.lerp(.985, .655, s), rx = .335, rz = .32, dx = Math.sin(a), dz = Math.cos(a), endR = THREE.MathUtils.smoothstep(t, .965, 1);
    const prof: [number, number][] = [], bot = .36, k = th / 2, wi = 1 - endR * .55;
    for (let j = 0; j <= 14; j++) { const v = j / 14, y = bot + (top - k - bot) * v; const ch = Math.pow(Math.abs(Math.cos(a * 7.2)), .55), fill = Math.sin(Math.PI * Math.min(1, v * .9 + .12)); prof.push([-k * wi - (.020 * ch * fill + .010 * fill) * (1 - endR), y]); }
    for (let j = 1; j <= 8; j++) { const q = Math.PI - j / 9 * Math.PI; prof.push([Math.cos(q) * k * wi, top - k + Math.sin(q) * k]); }
    for (let j = 0; j <= 8; j++) { const v = 1 - j / 8; prof.push([k * wi + .006 * Math.sin(Math.PI * v), .24 + (top - k - .24) * v]); }
    np = prof.length; prof.forEach(([r, y], j) => { pos.push(dx * (rx + r), y + F, dz * (rz + r)); uv.push(a * .33 / .2, j / 12); });
  }
  for (let i = 0; i < na; i++) for (let j = 0; j < np - 1; j++) { const a = i * np + j, b = a + np; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  for (const i of [0, na]) { const c = pos.length / 3, o = i * np; let x = 0, y = 0, z = 0; for (let j = 0; j < np; j++) { x += pos[(o + j) * 3]; y += pos[(o + j) * 3 + 1]; z += pos[(o + j) * 3 + 2]; } pos.push(x / np, y / np, z / np); uv.push(0, 0); for (let j = 0; j < np; j++) { const q = o + j, w = o + (j + 1) % np; if (i) idx.push(c, q, w); else idx.push(c, w, q); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
function cushion(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 40, 24), p = g.getAttribute('position') as THREE.BufferAttribute, sg = (v: number, e: number) => Math.sign(v) * Math.abs(v) ** e;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i); p.setXYZ(i, sg(x, .5) * .275, sg(y, .6) * .075 + .42 + F + (y > 0 ? .02 * (1 - x * x) * (1 - z * z) : 0), sg(z, .5) * .27 - .03); } g.computeVertexNormals(); return g;
}

export interface Room { group: THREE.Group; setSeats(max: number, mine: boolean): void; /** Tame the lamps while the room is photographed: their direct light is computed separately. */
  capture(on: boolean): void; dispose(): void }

export function buildRoom(m: Mats, hi: boolean): Room {
  const g = new THREE.Group(), add = (geo: THREE.BufferGeometry, mat: THREE.Material, cast = false, recv = true) => { const k = new THREE.Mesh(geo, mat); k.castShadow = cast; k.receiveShadow = recv; g.add(k); return k; };
  const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); white.colorSpace = THREE.SRGBColorSpace; white.needsUpdate = true;
  const P = (o: THREE.MeshStandardMaterialParameters) => roomLit(new THREE.MeshStandardMaterial({ map: white, ...o })); // one shader for the whole room
  const panel = P({ map: m.walnut, color: 0x9c948c, roughness: .5, envMapIntensity: .6 });
  const brass = roomLit(m.brassBrushed.clone(), .4); brass.envMapIntensity = .8;
  roomLit(m.floor, .9); roomLit(m.rug, .9); roomLit(m.chairLeather, 1.1); roomLit(m.leather, .5); roomLit(m.woodSatin, .8); roomLit(m.under, .8); roomLit(m.brassUnder, .4);

  const fl = add(new THREE.PlaneGeometry(2 * X, ZF - ZB).rotateX(-Math.PI / 2).translate(0, F, (ZF + ZB) / 2), m.floor); fl.name = 'floor';
  add(new THREE.PlaneGeometry(4.1, 3.1).rotateX(-Math.PI / 2).translate(0, F + .006, 0), m.rug);
  add(new THREE.PlaneGeometry(2 * X, ZF - ZB).rotateX(Math.PI / 2).translate(0, TOP, (ZF + ZB) / 2), P({ color: 0x191513, roughness: .9, envMapIntensity: .3 }));

  // panelled walls: field, stiles, rails, raised centre
  const wall = (len: number, place: (q: THREE.BufferGeometry) => THREE.BufferGeometry, n: number) => {
    const parts: THREE.BufferGeometry[] = [box(len, TOP - F, .02, 0, (TOP + F) / 2, -.01)], w = len / n;
    for (let i = 0; i <= n; i++) parts.push(bevelBox(.085, TOP - F, .03, .006, -len / 2 + i * w, (TOP + F) / 2, .012));
    for (const [y, h] of [[F + .09, .18], [F + .92, .10], [TOP - .10, .2]]) parts.push(bevelBox(len, h, .034, .007, 0, y, .014));
    for (let i = 0; i < n; i++) { const x = -len / 2 + (i + .5) * w; parts.push(bevelBox(w - .20, .50, .022, .009, x, F + .52, .006)); parts.push(bevelBox(w - .20, TOP - F - 1.36, .022, .009, x, (F + 1.03 + TOP - .24) / 2, .006)); }
    parts.push(bevelBox(len, .03, .06, .008, 0, F + .985, .02));
    return place(boxUV(merge(parts), 1.1, .42));
  };
  const side = 1.75;
  add(merge([
    wall(X - side + .0, (q) => q.translate(-(X + side) / 2, 0, ZB), 2), wall(X - side, (q) => q.translate((X + side) / 2, 0, ZB), 2),
    wall(ZF - ZB, (q) => q.rotateY(Math.PI / 2).translate(-X, 0, (ZF + ZB) / 2), 6), wall(ZF - ZB, (q) => q.rotateY(-Math.PI / 2).translate(X, 0, (ZF + ZB) / 2), 6),
    wall(2 * X, (q) => q.rotateY(Math.PI).translate(0, 0, ZF), 6),
  ]), panel);

  // window wall: bronze mullions, night city
  { const ps: THREE.BufferGeometry[] = [box(2 * side, .10, .12, 0, F + .05, ZB), box(2 * side, .20, .12, 0, TOP - .1, ZB), box(2 * side, .025, .05, 0, F + .62, ZB)]; for (let i = 0; i <= 4; i++) ps.push(box(i % 4 ? .035 : .07, TOP - F, .08, -side + i * side / 2, (TOP + F) / 2, ZB)); add(merge(ps), P({ color: 0x2a211a, metalness: .7, roughness: .4, envMapIntensity: .5 })); }
  const cityT = cityTexture(hi ? 2048 : 1024), city = add(new THREE.PlaneGeometry(15, 7.5).translate(0, -.75, -8.6), new THREE.MeshBasicMaterial({ map: cityT, color: new THREE.Color(.50, .50, .58) }), false, false); city.name = 'city';
  // velvet curtains
  { const vel = P({ color: 0x34131a, roughness: .85, side: THREE.DoubleSide, envMapIntensity: .3 });
    const cg: THREE.BufferGeometry[] = []; for (const s of [-1, 1]) { const q = new THREE.PlaneGeometry(.62, TOP - F, 90, 4), p = q.getAttribute('position') as THREE.BufferAttribute; for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i); p.setZ(i, .038 * Math.sin(x * 62 + .5 * Math.sin(y * 1.4)) + .012 * Math.sin(x * 131 + y)); } q.computeVertexNormals(); q.translate(s * (side - .20), (TOP + F) / 2, ZB + .16); cg.push(q); } add(merge(cg), vel); }

  // table lamps on consoles
  const shade = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.9, 1.45, .56), side: THREE.DoubleSide }), glow = new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 5.2, 2.2) });
  const console_: THREE.BufferGeometry[] = [], metal: THREE.BufferGeometry[] = [], shades: THREE.BufferGeometry[] = [];
  for (const l of LAMPS.slice(0, 2)) {
    const [x, , z] = l.p; console_.push(bevelBox(.95, .04, .36, .006, x, F + .74, z), bevelBox(.86, .11, .32, .006, x, F + .665, z), ...[-.42, .42].map((d) => box(.04, .62, .3, x + d, F + .31, z)));
    metal.push(lathe([[.0001, F + .762], [.075, F + .762], [.07, F + .78], [.02, F + .80], [.034, F + .86], [.05, F + .92], [.034, F + .985], [.012, F + 1.01], [.010, F + 1.12]], 36).translate(x, 0, z)); shades.push(lathe([[.155, .20], [.105, .415]], 48).translate(x, 0, z));
  }
  for (const l of LAMPS.slice(2, 6)) { const [x, y, z] = l.p, s = Math.sign(x); metal.push(bevelBox(.02, .30, .08, .004, x + s * .13, y, z), lathe([[.012, -.12], [.03, -.115], [.012, -.09]], 20).translate(x + s * .045, y, z)); shades.push(new THREE.CylinderGeometry(.038, .038, .22, 28, 1, true).translate(x + s * .045, y + .02, z)); }
  add(boxUV(merge(console_), .8, .3, false), panel); add(merge(metal), brass); add(merge(shades), shade, false, false);

  // left: bookcase; right: lit back bar
  const shelfWood: THREE.BufferGeometry[] = [], strip: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) { const x = s * (X - .17), z = -1.95, w = 1.25; for (const y of [F + .5, F + .86, F + 1.22, F + 1.58, F + 1.96]) shelfWood.push(box(.33, .028, w, x, y, z)); for (const d of [-w / 2, w / 2]) shelfWood.push(box(.33, 2.0, .035, x, F + 1.0, z + d)); shelfWood.push(box(.02, 2.0, w, x + s * .15, F + 1, z), bevelBox(.36, .46, w, .006, x, F + .25, z)); if (s > 0) for (const y of [F + .84, F + 1.2, F + 1.56, F + 1.94]) strip.push(box(.012, .006, w - .08, x + .12, y, z)); }
  add(boxUV(merge(shelfWood), .9, .3, false), panel); add(merge(strip), glow, false, false);
  let sd = 5; const R = () => (sd = (sd * 16807) % 2147483647) / 2147483647, o = new THREE.Object3D(), col = new THREE.Color();
  { const n = 150, b = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), P({ roughness: .65, envMapIntensity: .4 }), n); let k = 0; for (const y of [F + .514, F + .874, F + 1.234, F + 1.594]) { let z = -2.54; while (z < -1.36 && k < n) { const w = .022 + R() * .03, h = .2 + R() * .1; o.position.set(-X + .17 + .02, y + h / 2, z + w / 2); o.scale.set(.2, h, w * .95); o.rotation.set(0, 0, 0); o.updateMatrix(); b.setMatrixAt(k, o.matrix); b.setColorAt(k, col.set(['#2c100d', '#11182a', '#14241b', '#3a2a17', '#1c120e', '#46392a', '#2a1a12'][Math.floor(R() * 7)])); k++; z += w; } } b.count = k; b.frustumCulled = false; g.add(b); }
  { const bg = lathe([[.0001, 0], [.036, 0], [.038, .01], [.038, .15], [.030, .18], [.012, .205], [.011, .26], [.014, .262], [.014, .28], [.0001, .28]], 24), n = 36, b = new THREE.InstancedMesh(bg, P({ roughness: .07, metalness: .35, envMapIntensity: 1.8 }), n); for (let k = 0; k < n; k++) { const row = Math.floor(k / 9); o.position.set(X - .19, F + [.514, .874, 1.234, 1.594][row], -2.46 + (k % 9) * .128 + R() * .02); o.scale.set(.9 + R() * .3, .8 + R() * .25, .9 + R() * .3); o.rotation.set(0, R() * 6, 0); o.updateMatrix(); b.setMatrixAt(k, o.matrix); b.setColorAt(k, col.set(['#4a1f04', '#081c10', '#6b3808', '#8a7a55', '#200802', '#080f1e'][Math.floor(R() * 6)])); } b.frustumCulled = false; g.add(b); }

  // pendant: spun brass dome with an opal diffuser. This is the light you see in every reflection.
  const opal = new THREE.MeshBasicMaterial({ color: new THREE.Color(11, 8.6, 5.9) }), pend = new THREE.Group(); pend.name = 'pendant'; g.add(pend);
  { const dome = lathe([[.012, .30], [.03, .27], [.10, .235], [.20, .16], [.262, .05], [.27, 0], [.264, 0], [.255, .05], [.19, .15], [.0001, .225]], 72); const k = new THREE.Mesh(dome, brass); const d = new THREE.Mesh(new THREE.CircleGeometry(.25, 64).rotateX(Math.PI / 2).translate(0, .02, 0), opal); const rod = new THREE.Mesh(new THREE.CylinderGeometry(.007, .007, TOP - LAMP.y - .28), brass); rod.position.y = (TOP - LAMP.y + .28) / 2; pend.add(k, d, rod); pend.position.set(LAMP.x, LAMP.y, LAMP.z); }

  // chairs
  const shell = chairShell(), cush = cushion(), legs = merge([[-.2, -.18], [.2, -.18], [-.2, .2], [.2, .2]].map(([x, z]) => new THREE.CylinderGeometry(.016, .009, .30, 12).translate(x, F + .15, z))), chairs = new THREE.Group(); g.add(chairs);
  const setSeats = (max: number, mine: boolean) => {
    chairs.clear();
    for (let s = mine ? 1 : 0; s < max; s++) { const q = seatLayout(s, max), c = new THREE.Group(); for (const [geo, mat] of [[shell, m.chairLeather], [cush, m.chairLeather], [legs, brass]] as const) { const k = new THREE.Mesh(geo, mat); k.castShadow = mat !== brass; k.receiveShadow = true; c.add(k); } c.position.set(q.chair.x, 0, q.chair.z); c.rotation.y = q.yaw + Math.sin(s * 5.1) * .06; chairs.add(c); }
  };
  return { group: g, setSeats, capture(on) { opal.color.set(0xffffff); if (on) opal.color.setRGB(2.6, 2.05, 1.4); else opal.color.setRGB(11, 8.6, 5.9); }, dispose() { g.traverse((q) => { (q as THREE.Mesh).geometry?.dispose(); }); shell.dispose(); cush.dispose(); legs.dispose(); cityT.dispose(); white.dispose(); } };
}
