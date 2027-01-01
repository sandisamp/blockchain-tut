import { create } from 'zustand';
import type { Account, Hand, HandPlayer, Quality, Seat, Table, TableSummary } from '../types';
import type { BlockInfo, ChainStatus } from '../net/api';
import type { ConnState, HoleMsg } from '../net/socket';
import type { Vault } from '../wallet/vault';
import type { LogHand } from './handLog';

export type Drawer = 'account' | 'explorer' | 'history' | 'fairness' | 'settings' | 'help';
export type Dialog =
  | { kind: 'buyin'; table: TableSummary; seat: number } | { kind: 'createTable' }
  | { kind: 'room'; table: TableSummary; then: 'watch' | 'join'; seat: number } | { kind: 'invite' } | { kind: 'transfer'; to?: string } | { kind: 'claimOwner' } | { kind: 'recovery' }
  | { kind: 'topup' } | { kind: 'leave' } | { kind: 'rename' } | { kind: 'forget' };
export interface Toast { id: number; tone: 'info' | 'good' | 'bad'; text: string }
export interface Settings { view: '2d' | '3d' | null; quality: Quality | null; volume: number; muted: boolean; ambience: boolean }
export type PreAction = 'checkFold' | 'callAny';

export interface State {
  progress: number; sceneReady: boolean; sceneMode: '3d' | '2d' | null; sceneNotice: string | null; sceneLoading: '2d' | '3d' | null;
  session: 'none' | 'locked' | 'open'; vault: Vault | null; settingUp: string | null;
  conn: ConnState; everConnected: boolean; authed: boolean;
  account: Account | null; status: ChainStatus | null; tables: TableSummary[] | null; mySeats: number[];
  blocks: BlockInfo[];
  tableId: number | null; table: Table | null; hole: HoleMsg | null; log: LogHand[];
  /** Hand whose result may be shown: lags the chain so the cards land first. */
  revealed: number;
  sent: string | null; pre: PreAction | null; leaving: boolean; joining: boolean;
  drawer: Drawer | null; dialog: Dialog | null; toasts: Toast[]; settings: Settings;
}

const SETTINGS_KEY = 'p2pchip.settings.v1';
const defaults: Settings = { view: null, quality: null, volume: 0.7, muted: false, ambience: false };
function loadSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<Settings>;
    return {
      view: s.view === '2d' || s.view === '3d' ? s.view : null,
      quality: ['low', 'medium', 'high', 'ultra'].includes(s.quality as string) ? s.quality! : null,
      volume: typeof s.volume === 'number' ? Math.min(1, Math.max(0, s.volume)) : defaults.volume,
      muted: s.muted === true, ambience: s.ambience === true,
    };
  } catch { return defaults; }
}

export const useStore = create<State>()(() => ({
  progress: 0, sceneReady: false, sceneMode: null, sceneNotice: null, sceneLoading: null,
  session: 'none', vault: null, settingUp: null,
  conn: 'connecting', everConnected: false, authed: false,
  account: null, status: null, tables: null, mySeats: [], blocks: [],
  tableId: null, table: null, hole: null, log: [], revealed: -1,
  sent: null, pre: null, leaving: false, joining: false,
  drawer: null, dialog: null, toasts: [], settings: loadSettings(),
}));
export const get = useStore.getState;
export const set = useStore.setState;

export function changeSettings(p: Partial<Settings>): void {
  const settings = { ...get().settings, ...p };
  set({ settings });
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* private mode */ }
}

let toastId = 0;
export function toast(text: string, tone: Toast['tone'] = 'info'): void {
  const id = ++toastId;
  set((s) => ({ toasts: [...s.toasts.filter((t) => t.text !== text).slice(-2), { id, tone, text }] }));
  setTimeout(() => dismiss(id), tone === 'bad' ? 7000 : 4200);
}
export const dismiss = (id: number): void => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));

export const mySeatAt = (t: Table | null, address: string | undefined): Seat | null => (address ? t?.seats.find((s) => s?.address === address) ?? null : null);
/** True when the open account owns the game. */
export const useIsOwner = (): boolean => useStore((s) => !!s.vault && s.status?.owner === s.vault.address);
export const useMySeat = (): Seat | null => useStore((s) => mySeatAt(s.table, s.vault?.address));
export const actionKey = (t: Table): string => `${t.id}:${t.hand?.handNo}:${t.hand?.seq}`;
/** My cards for the hand on the table, if they belong to it. */
export const myHole = (s: State): HoleMsg | null => (s.hole && s.hole.table === s.table?.id && s.hole.handNo === s.table.hand?.handNo ? s.hole : null);
/** The seat's part in the hand on show. Null when someone else played that hand from this seat. */
export function handPlayer(t: Table | null, seat: Seat | null | undefined): HandPlayer | null {
  const p = seat ? t?.hand?.players.find((x) => x.seat === seat.seat) : undefined;
  const address = (p as { address?: string } | undefined)?.address; // the node adds this to the documented fields
  return p && (address === undefined || address === seat!.address) ? p : null;
}
export const inLiveHand = (t: Table | null, seat: Seat | null | undefined): boolean => !!t?.hand && t.hand.phase !== 'complete' && !!handPlayer(t, seat);
/** The chain cancels a hand when the dealer goes missing; everyone gets their chips back. */
export const wasVoided = (h: Hand | null | undefined): boolean => (h as { voided?: boolean } | null | undefined)?.voided === true;
