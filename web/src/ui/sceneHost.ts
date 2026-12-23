// Owns the one PokerScene. Falls back to the flat table when 3D cannot run.
import type { CreateScene, PokerScene, SceneSnapshot } from '../types';
import { audio } from '../audio/audio';
import { get, mySeatAt, myHole, set, useStore } from './store';

let scene: PokerScene | null = null;
const listeners = new Set<() => void>();

export const getScene = (): PokerScene | null => scene;
/** Runs after every rendered frame, whichever scene is active. */
export function onSceneFrame(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; }

const hasWebGL2 = (): boolean => {
  try { const gl = document.createElement('canvas').getContext('webgl2'); gl?.getExtension('WEBGL_lose_context')?.loseContext(); return !!gl; } catch { return false; }
};

async function start(host: HTMLElement, make: CreateScene): Promise<void> {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  host.replaceChildren(canvas);
  const s = make(canvas, get().settings.quality ? { quality: get().settings.quality! } : {});
  s.onProgress((progress) => set((st) => ({ progress: Math.max(st.progress, Math.min(1, progress)) })));
  s.onSound((e) => audio.play(e));
  s.onFrame(() => listeners.forEach((f) => f()));
  scene = s;
  push();
  try { await s.ready; } catch (e) { scene = null; s.dispose(); throw e; }
}

let last: SceneSnapshot = { table: null, mySeat: -1, hole: null };
function push(): void {
  const s = get();
  const hole = myHole(s)?.cards ?? null;
  const table = s.tableId === null ? null : s.table;
  const mySeat = mySeatAt(table, s.vault?.address)?.seat ?? -1;
  if (scene && last.table === table && last.mySeat === mySeat && last.hole === hole) return;
  last = { table, mySeat, hole };
  scene?.update(last);
}

export async function loadScene(host: HTMLElement): Promise<void> {
  const flat = async (notice: string | null) => {
    const { createFallbackScene } = await import('./FallbackScene');
    await start(host, createFallbackScene);
    set({ sceneMode: '2d', sceneNotice: notice, sceneReady: true, progress: 1 });
  };
  useStore.subscribe(push);
  addEventListener('resize', () => scene?.resize());
  if (new URLSearchParams(location.search).get('scene') === '2d') return flat(null);
  if (!hasWebGL2()) return flat('This browser cannot draw the 3D table because WebGL 2 is unavailable. You can play on the flat table.');
  try {
    const mod = Object.values(import.meta.glob<{ createScene: CreateScene }>('../scene/index.ts'))[0];
    if (!mod) throw new Error('3D scene missing');
    await start(host, (await mod()).createScene);
    set({ sceneMode: '3d', sceneReady: true, progress: 1 });
  } catch (e) {
    console.error('3D scene failed', e);
    await flat('The 3D table could not start on this device. You can play on the flat table.');
  }
}
