// createScene: owns the renderer, the frame loop and the mapping from table coordinates to CSS pixels.
import * as THREE from 'three';
import type { CreateScene, PokerScene, Quality, SceneSnapshot, ScreenAnchor } from '../types';
import { Baker } from './bake';
import { driftView, frameRegion, frameSeat, type Framing } from './camera';
import { currentPhone } from '../phone';
import { loadCardFont } from './cardart';
import { toView, type View } from './diff';
import { Director, type Sound } from './director';
import { CHIP_H, LAMP, POT, seatLayout, slotOf } from './layout';
import { buildMats } from './mats';
import { ChipField, Deck } from './pieces';
import { installSoftShadows, Pipeline, SHADOW } from './post';
import { GPU_SCALES, governScale, guessQuality, TIERS, type Tier } from './quality';
import { buildRoom } from './room';
import { buildButton, buildTable } from './table';

export interface SceneDebug { skipAccumulation?: boolean; view?: { pos: [number, number, number]; look: [number, number, number]; fov: number }; time?: number; still?: number; manual?: boolean; fps?: number }
const LIGHT_R = .19;

interface World {
  tier: Tier; scene: THREE.Scene; cam: THREE.PerspectiveCamera; key: THREE.SpotLight; cue: THREE.SpotLight; post: Pipeline;
  dir: Director; deck: Deck; pendant?: THREE.Object3D; dispose(): void;
}
const times: [string, number][] = [];
const pause = () => new Promise<void>((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
const halton = (i: number, b: number) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };

async function buildWorld(renderer: THREE.WebGLRenderer, tier: Tier, size: { w: number; h: number }, progress: (f: number) => void, sound: (s: Sound) => void, alive: () => boolean): Promise<World | null> {
  let step = 0; const total = 15, tick = async () => { progress(Math.min(.97, ++step / total)); times.push([`${step}:${renderer.info.programs?.length}`, Math.round(performance.now())]); await pause(); };
  const aniso = Math.min(tier.aniso, renderer.capabilities.getMaxAnisotropy());
  await loadCardFont(); await tick();
  const baker = new Baker(renderer, aniso), mats = await buildMats(baker, tier.hiTex, tick);
  if (!alive()) { baker.dispose(); return null; }
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x040406);
  const cam = new THREE.PerspectiveCamera(41, size.w / size.h, .06, 14);
  const deck = new Deck(mats, tier, baker); await tick();
  const table = buildTable(mats, deck.backTex); await tick();
  const room = buildRoom(mats, tier.hiTex); await tick();
  const chips = new ChipField(mats, tier); for (const d of [3, 4, 5, 6]) { chips.prewarm(d); await pause(); }
  const button = buildButton(mats.brass, aniso); button.visible = false;
  // A black stand-in with the same shape as the real environment, so no shader is compiled twice.
  const cubeRT = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }), pm = new THREE.PMREMGenerator(renderer), stub = pm.fromCubemap(cubeRT.texture);
  scene.environment = stub.texture;
  scene.add(room.group, table.group, deck.group, chips.group, button); await tick();

  const key = new THREE.SpotLight(new THREE.Color(1, .80, .565), 7.4, 0, SHADOW.fov * Math.PI / 360, .88, 2);
  key.position.set(LAMP.x, LAMP.y, LAMP.z); key.target.position.set(0, 0, -.02); key.castShadow = true;
  key.shadow.mapSize.set(tier.shadow, tier.shadow); key.shadow.camera.near = SHADOW.near; key.shadow.camera.far = SHADOW.far; key.shadow.bias = -.0011; key.shadow.normalBias = .0006; key.shadow.radius = LIGHT_R; key.shadow.autoUpdate = false; key.shadow.intensity = tier.taps;
  const cue = new THREE.SpotLight(new THREE.Color(1, .72, .38), 0, 0, .30, 1, 2); cue.position.set(0, 1.1, 0);
  const rim = new THREE.DirectionalLight(new THREE.Color(.42, .58, 1), .10); rim.position.set(-.8, 1.1, -2.4);
  scene.add(key, key.target, cue, cue.target, rim);
  table.setLayout(6, true); room.setSeats(6, true);

  // One capture of the room from the middle of the table lights everything on it.
  const hidden = [deck.group, chips.group, button]; for (const h of hidden) h.visible = false;
  const cube = new THREE.CubeCamera(.03, 14, cubeRT);
  cube.position.set(0, .11, 0); scene.add(cube); key.shadow.needsUpdate = true; room.capture(true); cube.update(renderer, scene); room.capture(false); scene.remove(cube);
  const env = pm.fromCubemap(cubeRT.texture); pm.dispose(); cubeRT.dispose(); stub.dispose();
  scene.environment = env.texture; scene.environmentIntensity = 1; for (const h of hidden) h.visible = true; await tick();
  const dir = new Director(deck, chips, button, sound, (max, mine) => { table.setLayout(max, mine); room.setSeats(max, mine); });
  const post = new Pipeline(renderer, scene, cam, tier, size.w, size.h);
  const linear = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType }); renderer.setRenderTarget(linear); // compile for the HDR buffer, not for the screen
  const compiled = renderer.compileAsync(scene, cam).catch(() => undefined); renderer.setRenderTarget(null); await compiled; linear.dispose(); await tick();
  times.push(['done', performance.now()]);
  return {
    tier, scene, cam, key, cue, post, dir, deck, pendant: room.group.getObjectByName('pendant'),
    dispose() {
      post.dispose(); chips.dispose(); deck.dispose(); table.dispose(); room.dispose(); baker.dispose(); env.dispose(); key.shadow.dispose();
      const seen = new Set<THREE.Material>(); scene.traverse((o) => { (o as THREE.Mesh).geometry?.dispose(); const m = (o as THREE.Mesh).material; if (m) for (const k of Array.isArray(m) ? m : [m]) seen.add(k); }); for (const m of seen) { for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose(); m.dispose(); }
    },
  };
}

/** A still life for the lobby: a hand in progress with nobody waiting on us. */
const U = 1000000n;
const IDLE: View = {
  tableId: -1, max: 6, mySeat: -1, handNo: 1, bb: 100n * U, board: [51, 24, 47, 9, 33], pot: 6400n * U, button: 4, active: -1, complete: false, street: 'river', hole: null, wins: [],
  seats: [9200n, 14350n, 7800n, 21000n, 5600n, 11875n].map((s, i) => ({ occupied: true, stack: s * U, bet: [0n, 1200n, 0n, 1200n, 0n, 0n][i] * U, swept: 0n, dealt: true, folded: i === 2 || i === 4, shown: null, checkSeq: '' })),
};

export const createScene = ((canvas: HTMLCanvasElement, opts: { quality?: Quality; debug?: SceneDebug } = {}): PokerScene & { onSettled(cb: () => void): () => void } => {
  const dbg = opts.debug ?? {};
  installSoftShadows();
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, depth: false, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.BasicShadowMap; renderer.toneMapping = THREE.NoToneMapping; renderer.info.autoReset = false;
  const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info'), gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  let quality: Quality = opts.quality ?? guessQuality(gpu, /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent), navigator.hardwareConcurrency || 4);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const progressCbs = new Set<(f: number) => void>(), frameCbs = new Set<() => void>(), soundCbs = new Set<(e: Sound) => void>();
  let world: World | null = null, building = 0, disposed = false, lost = false, snapshot: SceneSnapshot = { table: null, mySeat: -1, hole: null }, view: View | null = null;
  let cssW = 1, cssH = 1, scaleIdx = 0, raf = 0, last = 0, frame = 0, rest = 0, dirty = true, clock = dbg.time ?? 0, ms = 14, slow = 0, cueLevel = 0, cueSeat = -1;
  const mouse = { x: 0, y: 0, sx: 0, sy: 0 }, vp = new THREE.Matrix4(), cur: Framing = { pos: new THREE.Vector3(0, .9, 1.6), look: new THREE.Vector3(), fov: 41, shift: 0, shiftX: 0 }; let framed = false;
  const settledCbs = new Set<() => void>();
  const emit = (s: Sound) => { if (!document.hidden) for (const c of soundCbs) c(s); };
  let ok!: () => void, bad!: (e: unknown) => void; const ready = new Promise<void>((a, b) => { ok = a; bad = b; }); ready.catch(() => undefined);

  const size = () => { const t = world?.tier ?? TIERS[quality], k = Math.min(t.dpr, devicePixelRatio || 1) * GPU_SCALES[scaleIdx], cap = Math.sqrt(Math.min(1, 5.2e6 / (cssW * cssH * k * k))); return { w: Math.max(2, Math.round(cssW * k * cap)), h: Math.max(2, Math.round(cssH * k * cap)) }; };
  const applySize = () => { const s = size(); renderer.setPixelRatio(1); renderer.setSize(s.w, s.h, false); world?.post.setSize(s.w, s.h); dirty = true; };
  const measure = () => { const r = canvas.getBoundingClientRect(); cssW = Math.max(2, r.width || innerWidth); cssH = Math.max(2, r.height || innerHeight); };

  const rebuild = async () => {
    const id = ++building, tier = TIERS[quality]; measure();
    const k = Math.min(tier.dpr, devicePixelRatio || 1);
    const w = await buildWorld(renderer, tier, { w: Math.round(cssW * k), h: Math.round(cssH * k) }, (f) => { for (const c of progressCbs) c(f); }, emit, () => id === building && !disposed);
    if (!w) return; if (id !== building || disposed) { w.dispose(); return; }
    world?.dispose(); world = w; w.dir.onSettled = () => { for (const c of settledCbs) c(); }; w.dir.update(view ?? IDLE, false); w.key.shadow.needsUpdate = true; framed = false; applySize(); renderFrame(1 / 60);
    for (const c of progressCbs) c(1); ok();
  };

  const target = (): Framing => {
    if (dbg.view) return { pos: new THREE.Vector3(...dbg.view.pos), look: new THREE.Vector3(...dbg.view.look), fov: dbg.view.fov, shift: 0 };
    return view ? frameSeatCached() : driftView(clock, cssW / cssH);
  };
  let fk = '', fv: Framing | null = null;
  const frameSeatCached = () => { const k = `${cssW}x${cssH}:${view!.max}:${view!.mySeat >= 0}`; if (k !== fk) { fk = k; const ph = currentPhone('3d'); fv = ph ? frameRegion(cssW, cssH, ph.region) : frameSeat(cssW, cssH, view!.max, view!.mySeat >= 0); } return fv!; };

  function moveCamera(dt: number): boolean {
    const w = world!, calm = reduced.matches || !!dbg.view, tgt = target(); let moved = false;
    if (!view && !calm && dbg.time === undefined) { clock += Math.min(dt, .1); moved = true; }
    const px = calm ? 0 : mouse.x, py = calm ? 0 : mouse.y, e = 1 - Math.exp(-dt * 5.5);
    const dx = px - mouse.sx, dy = py - mouse.sy; if (Math.abs(dx) + Math.abs(dy) > .0025) { mouse.sx += dx * e; mouse.sy += dy * e; moved = true; }
    if (!framed) { cur.pos.copy(tgt.pos); cur.look.copy(tgt.look); cur.fov = tgt.fov; cur.shift = tgt.shift; cur.shiftX = tgt.shiftX ?? 0; framed = true; moved = true; w.post.reset(); }
    else { const d = cur.pos.distanceTo(tgt.pos) + cur.look.distanceTo(tgt.look) + Math.abs(cur.shift - tgt.shift) + Math.abs(cur.shiftX! - (tgt.shiftX ?? 0)); if (d > .0008) { const q = reduced.matches ? 1 : 1 - Math.exp(-dt * 2.4); cur.pos.lerp(tgt.pos, q); cur.look.lerp(tgt.look, q); cur.fov += (tgt.fov - cur.fov) * q; cur.shift += (tgt.shift - cur.shift) * q; cur.shiftX! += ((tgt.shiftX ?? 0) - cur.shiftX!) * q; moved = true; } }
    if (!moved && !dirty) return false;
    if (w.pendant) w.pendant.visible = !(view && cssW < cssH && currentPhone('3d')); // it would hang between the upright phone view and the table
    const c = w.cam, k = view ? 1 : .5; c.position.copy(cur.pos); c.position.x += mouse.sx * .075 * k; c.position.y -= mouse.sy * .045 * k; c.fov = cur.fov; c.aspect = cssW / cssH; c.lookAt(cur.look.x + mouse.sx * .018 * k, cur.look.y, cur.look.z);
    c.updateMatrixWorld(); return moved;
  }
  /** Projection with vertical lens shift, sub-pixel jitter and, at rest, an offset on the lens. */
  function project(jx: number, jy: number, lx: number, ly: number, focus: number) {
    const c = world!.cam; c.updateProjectionMatrix(); const m = c.projectionMatrix.elements; m[9] -= cur.shift; m[8] += jx - (cur.shiftX ?? 0); m[9] += jy;
    if (lx || ly) { m[8] += -lx / focus * m[0]; m[9] += -ly / focus * m[5]; m[12] = -lx * m[0]; m[13] = -ly * m[5]; } // off-axis, focal plane fixed
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
  }

  function renderFrame(dt: number) {
    const w = world!; renderer.info.reset(); frame++;
    const camMoved = moveCamera(dt), moved = w.dir.tick(dt);
    // the seat to act gets a little more light; the winner a little more still
    const seat = w.dir.winner >= 0 ? w.dir.winner : w.dir.active, want = seat >= 0 ? (w.dir.winner >= 0 ? 1.5 : 1) : 0; let lit = false;
    if (seat !== cueSeat) { cueLevel = Math.max(0, cueLevel - dt * 5); lit = true; if (cueLevel === 0) { cueSeat = seat; if (seat >= 0 && w.dir.seats[seat]) { const p = w.dir.seats[seat].lay; w.cue.position.set(p.light.x * .75, 1.12, p.light.z * .75); w.cue.target.position.set(p.light.x, 0, p.light.z); w.cue.target.updateMatrixWorld(); } } }
    else if (cueLevel !== want) { cueLevel += Math.sign(want - cueLevel) * Math.min(Math.abs(want - cueLevel), dt * 3.2); lit = true; }
    w.cue.intensity = cueLevel * 1.9;

    const changed = camMoved || moved || lit || dirty; dirty = false; rest = changed ? 0 : rest + 1;
    const t = w.tier, still = dbg.still ?? t.still, settle = 7, n = rest - settle; // n > 0: running mean
    if (rest > 0 && (t.temporal ? n > still : rest > 1)) { for (const c of frameCbs) c(); return false; }
    const acc = t.temporal && n > 0 && !dbg.skipAccumulation;
    // light: shape the real area by moving the lamp while at rest, by filter width otherwise
    const mixA = acc ? Math.min(1, n / 10) : 0, a = n * 2.3999632, rr = Math.sqrt(halton(Math.max(1, n), 2)) * LIGHT_R * mixA;
    w.key.position.set(LAMP.x + (acc ? Math.cos(a) * rr : 0), LAMP.y, LAMP.z + (acc ? Math.sin(a) * rr : 0)); w.key.shadow.radius = LIGHT_R * Math.sqrt(1 - mixA * mixA * .96); const phase = t.temporal ? halton((frame % 64) + 1, 2) * .98 : 0; w.key.shadow.intensity = t.taps + phase;
    if (moved || acc || frame < 4 || changed) w.key.shadow.needsUpdate = true;
    const s = renderer.getDrawingBufferSize(new THREE.Vector2()), jn = (acc ? n : frame % 16) + 1, jx = t.temporal ? (halton(jn, 2) * 2 - 1) / s.x : 0, jy = t.temporal ? (halton(jn, 3) * 2 - 1) / s.y : 0;
    const focus = w.cam.position.distanceTo(cur.look), lr = acc ? Math.sqrt(halton(n, 3)) * .0032 * mixA : 0, la = n * 2.3999632 * 1.7;
    project(0, 0, 0, 0, focus); vp.multiplyMatrices(w.cam.projectionMatrix, w.cam.matrixWorldInverse); project(jx, jy, Math.cos(la) * lr, Math.sin(la) * lr, focus);
    w.post.render(phase, vp, dbg.skipAccumulation ? 0 : acc ? n + 6 : 0, focus + .55, reduced.matches ? 7 : (frame % 97) * 3.1);
    for (const c of frameCbs) c();
    return true;
  }

  function loop(now: number) {
    raf = requestAnimationFrame(loop); if (dbg.fps && now - last < 1000 / dbg.fps) return; if (!world || lost || document.hidden || dbg.manual) { last = now; return; }
    const raw = now - last; last = now; const drew = renderFrame(Math.max(.001, raw / 1000));
    if (drew) { ms += (Math.min(raw, 250) - ms) * .06; if (++slow > (ms > 60 ? 12 : 90)) { slow = 0; const i = governScale(scaleIdx, ms); if (i !== scaleIdx) { scaleIdx = i; ms = 15; applySize(); } } }
  }

  const v3 = new THREE.Vector3();
  const anchor = (x: number, y: number, z: number): ScreenAnchor => {
    v3.set(x, y, z); const d = world ? v3.distanceTo(world.cam.position) : 1.6; v3.applyMatrix4(vp);
    return { x: (v3.x * .5 + .5) * cssW, y: (.5 - v3.y * .5) * cssH, visible: !!world && v3.z < 1 && Math.abs(v3.x) < 1.15 && Math.abs(v3.y) < 1.15, scale: 1.6 / d };
  };
  const lay = (seat: number) => { const max = view?.max ?? 6; return seatLayout(slotOf(seat, view?.mySeat ?? -1, max), max); };

  const onMove = (e: PointerEvent) => { if (e.pointerType === 'touch') return; mouse.x = Math.max(-1, Math.min(1, e.clientX / innerWidth * 2 - 1)); mouse.y = Math.max(-1, Math.min(1, e.clientY / innerHeight * 2 - 1)); };
  const onHidden = () => { if (!document.hidden) { world?.dir.finish(); dirty = true; last = performance.now(); ms = 14; slow = 0; } };
  const onLost = (e: Event) => { e.preventDefault(); lost = true; }, onRestored = () => { lost = false; world = null; void rebuild(); };
  const api: PokerScene & { onSettled(cb: () => void): () => void } = {
    /** Fired when every queued animation has played (or was skipped) and the table shows the newest snapshot. */
    onSettled(cb) { settledCbs.add(cb); return () => settledCbs.delete(cb); },
    ready,
    onProgress(cb) { progressCbs.add(cb); },
    update(s) { snapshot = s; const nv = toView(snapshot), was = view; view = nv; if (!world) return; if (!nv) { if (was) world.dir.snap(IDLE); } else world.dir.update(nv, !!was && !document.hidden && !reduced.matches); if (!!was !== !!nv) world.dir.view = nv; },
    seatAnchor(seat) { const a = lay(seat).anchor, p = anchor(a.x, a.y, a.z), m = Math.min(96, cssW * .12); p.x = Math.max(m, Math.min(cssW - m, p.x)); return p; }, // a nameplate always fits
    betAnchor(seat) { const b = lay(seat).bet; return anchor(b.x, .02, b.z); },
    potAnchor() { return anchor(POT.x, CHIP_H * 9 + .02, POT.z); },
    onFrame(cb) { frameCbs.add(cb); return () => frameCbs.delete(cb); },
    onSound(cb) { soundCbs.add(cb); },
    peek(on) { world?.dir.peek(on); },
    setQuality(q) { if (q === quality) return; quality = q; scaleIdx = 0; void rebuild(); }, getQuality: () => quality,
    resize() { const was = cssW / cssH; measure(); fk = ''; if (Math.abs(cssW / cssH - was) > .3) framed = false; applySize(); },
    dispose() { disposed = true; building++; cancelAnimationFrame(raf); removeEventListener('pointermove', onMove); document.removeEventListener('visibilitychange', onHidden); canvas.removeEventListener('webglcontextlost', onLost); canvas.removeEventListener('webglcontextrestored', onRestored); world?.dispose(); world = null; frameCbs.clear(); progressCbs.clear(); soundCbs.clear(); renderer.dispose(); },
  };
  addEventListener('pointermove', onMove, { passive: true }); document.addEventListener('visibilitychange', onHidden); canvas.addEventListener('webglcontextlost', onLost); canvas.addEventListener('webglcontextrestored', onRestored);
  rebuild().catch((e) => { console.error(e); bad(e); }); raf = requestAnimationFrame(loop);
  Object.assign(api, { debug: { gpu, info: () => ({ ...renderer.info.render, programs: renderer.info.programs?.length, tex: renderer.info.memory.textures, geo: renderer.info.memory.geometries, rest, frame, size: size() }), setView: (v: SceneDebug['view']) => { dbg.view = v; framed = false; dirty = true; }, times, step: (dt: number) => world && renderFrame(dt), finish: () => world?.dir.finish(), dir: () => world?.dir } });
  return api;
}) satisfies CreateScene;
