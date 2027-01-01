// Shared client contract. Mirrors docs/PROTOCOL.md. Amounts are decimal strings of base units.
export type Amount = string;
export interface Account { address: string; name: string; balance: Amount; escrow: Amount; nonce: number; nextNonce: number; faucetReadyAtMs: number }
export interface TableSummary { id: number; name: string; smallBlind: Amount; bigBlind: Amount; maxSeats: number; minBuyIn: Amount; maxBuyIn: Amount; turnMs: number; seated: number; handNo: number; creator: string; /** set for private tables */ room?: { key: string; salt: string } | null }
export interface Seat { seat: number; address: string; name: string; stack: Amount; sittingOut: boolean; leaving: boolean; isBot: boolean }
export type LastAction = { kind: 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'sb' | 'bb' | 'post'; amount: Amount };
export interface HandPlayer { seat: number; stack: Amount; streetBet: Amount; committed: Amount; folded: boolean; allIn: boolean; lastAction: LastAction | null }
export interface Legal { canCheck: boolean; callAmount: Amount; canRaise: boolean; minRaiseTo: Amount; maxRaiseTo: Amount }
export interface Hand {
  handNo: number; seq: number;
  phase: 'betting' | 'awaitBoard' | 'showdown' | 'complete'; street: 'preflop' | 'flop' | 'turn' | 'river';
  button: number; sbSeat: number; bbSeat: number; board: number[]; toAct: number; deadlineMs: number;
  currentBet: Amount; minRaise: Amount; players: HandPlayer[];
  pots: { amount: Amount; eligible: number[] }[]; legal: Legal | null;
  payouts: { seat: number; amount: Amount; handName: string; best: number[] }[];
  shown: Record<string, [number, number]>; commitments: string[];
}
export interface Table extends TableSummary { clockMs: number; nextHandAtMs: number; seats: (Seat | null)[]; hand: Hand | null }

// ---- 3D scene contract: implemented in src/scene/index.ts, consumed by src/ui ----
export interface ScreenAnchor { x: number; y: number; visible: boolean; scale: number }
export type Quality = 'low' | 'medium' | 'high' | 'ultra';
export interface SceneSnapshot {
  table: Table | null;          // null = idle/attract mode (slow cinematic camera drift behind the lobby)
  mySeat: number;               // -1 when spectating. The camera sits at this seat (or a default view)
  hole: [number, number] | null;// my hole cards for the current hand
}
export interface PokerScene {
  ready: Promise<void>;                       // resolves when assets are loaded and first frame drawn
  onProgress(cb: (fraction: number) => void): void;
  update(s: SceneSnapshot): void;             // idempotent; diffs against the previous snapshot and animates
  /** Screen anchor (CSS px) above a table seat for DOM nameplates; call per frame via onFrame. */
  seatAnchor(seat: number): ScreenAnchor;
  betAnchor(seat: number): ScreenAnchor;      // near the chips a seat has bet this street
  potAnchor(): ScreenAnchor;
  onFrame(cb: () => void): () => void;        // after each render; returns unsubscribe
  onSound(cb: (e: 'card' | 'chips' | 'chipsBig' | 'check' | 'fold' | 'win' | 'turn' | 'shuffle') => void): void;
  peek(on: boolean): void;                    // lift my hole cards toward the camera
  setQuality(q: Quality): void; getQuality(): Quality;
  resize(): void; dispose(): void;
}
export type CreateScene = (canvas: HTMLCanvasElement, opts?: { quality?: Quality }) => PokerScene;
