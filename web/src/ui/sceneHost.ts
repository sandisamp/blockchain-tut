// Owns the one PokerScene. Falls back to the flat table when 3D cannot run.
import type { CreateScene, PokerScene, SceneSnapshot } from '../types';
import { audio } from '../audio/audio';
import { changeSettings, get, mySeatAt, myHole, set, toast, useStore } from './store';

let scene: PokerScene | null = null, pending: PokerScene | null = null, retire: (() => void) | null = null;
const listeners = new Set<() => void>();

export const getScene = (): PokerScene | null => scene;
/** Runs after every rendered frame, whichever scene is active. */
export function onSceneFrame(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

const hasWebGL2 = (): boolean => {
  try { const gl = document.createElement('canvas').getContext('webgl2'); gl?.getExtension('WEBGL_lose_context')?.loseContext(); return !!gl; } catch { return false; }
};

let last: SceneSnapshot = { table: null, mySeat: -1, hole: null };
function push(): void {
  const s = get();
  const hole = myHole(s)?.cards ?? null;
  const table = s.tableId === null ? null : s.table;
  const mySeat = mySeatAt(table, s.vault?.address)?.seat ?? -1;
  if (last.table === table && last.mySeat === mySeat && last.hole === hole) return;
  last = { table, mySeat, hole };
  scene?.update(last);
  pending?.update(last);
}

let host: HTMLElement, token = 0, dropPending: (() => void) | null = null;

/** Builds a scene next to the current one and swaps them once it has drawn. False if another request overtook it. */
async function start(make: CreateScene): Promise<boolean> {
  const mine = token;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.visibility = 'hidden';
  host.append(canvas);
  const quality = get().settings.quality;
  let s: PokerScene;
  try { s = make(canvas, quality ? { quality } : {}); } catch (e) { canvas.remove(); throw e; }
  const drop = () => { if (pending === s) pending = null; s.dispose(); canvas.remove(); };
  dropPending = drop; pending = s;
  s.onProgress((progress) => { if (!get().sceneReady) set((st) => ({ progress: Math.max(st.progress, Math.min(1, progress)) })); });
  s.onSound((e) => { if (scene === s) audio.play(e); });
  s.onFrame(() => { if (scene === s) listeners.forEach((f) => f()); });
  s.update(last);
  try { await s.ready; } catch (e) { if (mine === token) { dropPending = null; drop(); } throw e; }
  if (mine !== token) return false; // already dropped by whoever overtook
  retire?.();
  retire = drop; dropPending = null; pending = null; scene = s;
  canvas.style.visibility = '';
  s.resize();
  return true;
}

async function show(view: '2d' | '3d'): Promise<boolean> {
  token++; dropPending?.(); dropPending = null;
  if (get().sceneMode === view) { set({ sceneLoading: null }); return true; }
  set({ sceneLoading: view });
  const mine = token;
  try {
    let make: CreateScene;
    if (view === '2d') make = (await import('./FallbackScene')).createFallbackScene;
    else {
      const mod = Object.values(import.meta.glob<{ createScene: CreateScene }>('../scene/index.ts'))[0];
      if (!mod) throw new Error('3D scene missing');
      make = (await mod()).createScene;
    }
    if (mine !== token || !(await start(make))) return true;
    set({ sceneMode: view, sceneReady: true, progress: 1, sceneLoading: null });
    return true;
  } catch (e) {
    if (mine !== token) return true;
    console.error(`${view} scene failed`, e);
    set({ sceneLoading: null });
    return false;
  }
}

/** The player's own choice: remembered, and possible at any time, even while 3D is still loading. */
export async function switchView(view: '2d' | '3d'): Promise<void> {
  if (view === '3d' && !hasWebGL2()) { toast('This browser cannot draw the 3D table because WebGL 2 is unavailable.', 'bad'); return; }
  changeSettings({ view });
  if (!(await show(view))) { changeSettings({ view: '2d' }); toast('The 3D table could not start on this device.', 'bad'); }
}

const SOFTWARE = /swiftshader|llvmpipe|software|basic render|softpipe/i;
function gpuName(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return '';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch { return ''; }
}

export async function loadScene(el: HTMLElement): Promise<void> {
  host = el;
  useStore.subscribe(push);
  addEventListener('resize', () => scene?.resize());
  const asked = new URLSearchParams(location.search).get('scene');
  const choice = asked === '2d' || asked === '3d' ? asked : get().settings.view;
  if (choice === '2d') { await show('2d'); return; }
  if (!hasWebGL2()) {
    set({ sceneNotice: 'This browser cannot draw the 3D table because WebGL 2 is unavailable. You can play on the 2D table.' });
    await show('2d'); return;
  }
  if (!choice && SOFTWARE.test(gpuName())) {
    await show('2d');
    toast('No graphics card found, so the table is in 2D. You can switch at the top of the screen.');
    return;
  }
  if (!(await show('3d'))) {
    set({ sceneNotice: 'The 3D table could not start on this device. You can play on the 2D table.' });
    await show('2d');
  }
}
