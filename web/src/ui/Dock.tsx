// Bottom centre: who I am, what I hold, and what I can do.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Hand, Legal, Seat, Table } from '../types';
import { chainNow } from '../net/clock';
import { describeHand } from './cards';
import { raisePresets } from './betting';
import { Amount, Btn, useFrame } from './common';
import { big, chips, clampBig, parseChips, who } from './format';
import { act, openBuyIn, sitOut } from './game';
import { getScene } from './sceneHost';
import { Medallion, stackOf, turnLeft } from './TableHud';
import { actionKey, handPlayer, inLiveHand, myHole, set, useMySeat, useStore, type PreAction } from './store';

const typing = (e: KeyboardEvent): boolean => {
  const el = e.target as HTMLElement;
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type !== 'range' && el.type !== 'checkbox');
};
const blocked = (e: KeyboardEvent): boolean => e.ctrlKey || e.metaKey || e.altKey || !!document.querySelector('dialog[open]');

function usePeek(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || blocked(e) || typing(e) || (e.target as HTMLElement).closest('button,a,label,input')) return;
      e.preventDefault(); if (!e.repeat) getScene()?.peek(true);
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') getScene()?.peek(false); };
    const off = () => getScene()?.peek(false);
    addEventListener('keydown', down); addEventListener('keyup', up); addEventListener('blur', off);
    return () => { removeEventListener('keydown', down); removeEventListener('keyup', up); removeEventListener('blur', off); off(); };
  }, [on]);
}

export function Dock() {
  const t = useStore((s) => s.table);
  const me = useMySeat();
  const hole = useStore(myHole);
  const revealed = useStore((s) => !!s.table?.hand && s.revealed === s.table.hand.handNo);
  const leaving = useStore((s) => s.leaving);
  const joining = useStore((s) => s.joining);
  const signedIn = useStore((s) => s.session === 'open');
  const [shownBoard, setShownBoard] = useState<number[]>([]);
  usePeek(!!hole);

  // The label waits for the board cards to land before it names the new hand.
  const board = t?.hand?.board;
  const boardKey = `${t?.hand?.handNo}:${board?.join()}`;
  useEffect(() => {
    const b = board ?? [];
    if (b.length === 0) { setShownBoard([]); return; }
    const timer = setTimeout(() => setShownBoard(b), 900);
    return () => clearTimeout(timer);
  }, [boardKey]);

  if (!t) return null;
  if (!me) {
    const full = t.seats.every(Boolean);
    return (
      <section className="dock slim" aria-label="Table">
        <span className="dock-note">{joining ? 'Taking your seat' : full ? 'Watching. The table is full.' : 'Watching'}</span>
        {!joining && !full && signedIn && <Btn tone="brass" onClick={() => openBuyIn(t, -1)}>Take a seat</Btn>}
      </section>
    );
  }
  const h = t.hand;
  const p = handPlayer(t, me);
  const myTurn = h?.phase === 'betting' && h.toAct === me.seat && !!h.legal;
  const label = hole && p && !p.folded ? describeHand(hole.cards, shownBoard.length && h ? shownBoard.slice(0, h.board.length) : []) : null;
  return (
    <section className={`dock ${myTurn ? 'turn' : ''}`} aria-label="Your seat">
      {myTurn && <TurnLine t={t} />}
      <div className="me">
        <Medallion letter={(me.name || 'Y').charAt(0).toUpperCase()} timing={myTurn} table={t} dealer={h?.button === me.seat} />
        <div className="me-text">
          <span className="me-stack num">{chips(stackOf(t, me, revealed))}</span>
          <span className={`me-hand ${label ? '' : 'dimmer'}`}>{label ?? who(me.name, me.address)}</span>
        </div>
      </div>
      <div className="act">{myTurn && h.legal ? <Actions key={actionKey(t)} t={t} h={h} legal={h.legal} /> : <Waiting t={t} h={h} me={me} leaving={leaving || me.leaving} />}</div>
    </section>
  );
}

function TurnLine({ t }: { t: Table }) {
  const ref = useRef<HTMLDivElement>(null);
  useFrame(() => { if (ref.current) { const { ms, frac } = turnLeft(t); ref.current.style.transform = `scaleX(${frac.toFixed(4)})`; ref.current.classList.toggle('hot', ms < 5000); } });
  return <div className="turn-line" aria-hidden="true"><div ref={ref} /></div>;
}

const Key = ({ k }: { k: string }) => <kbd aria-hidden="true">{k}</kbd>;
const CURVE = 1000;

function Actions({ t, h, legal }: { t: Table; h: Hand; legal: Legal }) {
  const sent = useStore((s) => s.sent === actionKey(t));
  const online = useStore((s) => s.conn === 'open');
  const lo = big(legal.minRaiseTo), hi = big(legal.maxRaiseTo), call = big(legal.callAmount), bb = big(t.bigBlind);
  const presets = useMemo(() => raisePresets(h), [h]);
  const [to, setTo] = useState(lo);
  const [text, setText] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const [foldAsk, setFoldAsk] = useState(false);
  const off = sent || !online;
  const valid = legal.canRaise && to >= lo && to <= hi;
  const allInCall = !legal.canCheck && h.players.find((p) => p.seat === h.toAct)?.stack === legal.callAmount;

  const choose = (v: bigint) => { setTo(clampBig(v, lo, hi)); setText(null); setArmed(true); };
  const raise = () => { if (valid && !off) void act('raise', to); };
  const checkCall = () => { if (!off) void act(legal.canCheck ? 'check' : 'call'); };
  // Folding when checking is free is nearly always a slip, so it takes two presses.
  const fold = () => { if (off) return; if (legal.canCheck && !foldAsk) { setFoldAsk(true); setTimeout(() => setFoldAsk(false), 2500); return; } void act('fold'); };

  // Hands resting on the keyboard as the turn arrives should not act by accident.
  const born = useRef(performance.now());
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    if (e.repeat && !e.key.startsWith('Arrow')) return;
    if (blocked(e) || performance.now() - born.current < 200) return;
    const onButton = (e.target as HTMLElement).closest?.('button');
    if (typing(e)) return;
    const k = e.key.toLowerCase();
    if (k === 'f') fold();
    else if (k === 'c') checkCall();
    else if (k === 'r' && legal.canRaise) { if (armed) raise(); else setArmed(true); }
    else if (k === 'enter' && armed && !onButton) raise();
    else if ((k === 'arrowup' || k === 'arrowright') && legal.canRaise) choose(to + bb);
    else if ((k === 'arrowdown' || k === 'arrowleft') && legal.canRaise) choose(to - bb);
    else return;
    e.preventDefault();
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, []);

  // The slider is quadratic: fine steps near the minimum, where most raises live.
  const range = hi - lo;
  const pos = range > 0n ? Math.round(Math.sqrt(Number(((clampBig(to, lo, hi) - lo) * 1_000_000n) / range) / 1e6) * CURVE) : CURVE;
  const slide = (v: number) => {
    if (v >= CURVE) { choose(hi); return; }
    const raw = lo + (range * BigInt(v) * BigInt(v)) / BigInt(CURVE * CURVE);
    const step = big(t.smallBlind) || 1n;
    choose(v === 0 ? lo : raw - (raw % step));
  };
  const word = big(h.currentBet) > 0n ? 'Raise to' : 'Bet';
  return (
    <>
      {legal.canRaise && (
        <div className="sizing">
          <div className="presets" role="group" aria-label="Raise size">
            {presets.map((p) => <button type="button" key={p.label} aria-label={p.name} aria-pressed={to === p.to && armed} disabled={off} onClick={() => choose(p.to)}>{p.label}</button>)}
          </div>
          <input type="range" className="slider" min={0} max={CURVE} value={pos} disabled={off || range === 0n} style={{ '--v': `${pos / 10}%` } as React.CSSProperties} onChange={(e) => slide(Number(e.target.value))} aria-label="Raise to" aria-valuetext={chips(to)} />
          <input className="amount num" inputMode="decimal" aria-label="Raise to amount" disabled={off} value={text ?? chips(to)} aria-invalid={!valid}
            onFocus={(e) => { setText(chips(to).replace(/,/g, '')); const el = e.target; requestAnimationFrame(() => el.select()); }}
            onChange={(e) => { setText(e.target.value); const v = parseChips(e.target.value); setArmed(true); setTo(v ?? 0n); }}
            onBlur={() => choose(to)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); raise(); } else if (e.key === 'Escape') e.currentTarget.blur(); }} />
        </div>
      )}
      <div className="choices">
        <Btn tone="quiet" className="c-fold" onClick={fold} disabled={off}>{foldAsk ? 'Fold anyway?' : 'Fold'}<Key k="F" /></Btn>
        <Btn className="c-call" onClick={checkCall} disabled={off}>{legal.canCheck ? 'Check' : <>{allInCall ? 'All in' : 'Call'} <Amount v={call} /></>}<Key k="C" /></Btn>
        {legal.canRaise && <Btn tone="brass" className={`c-raise ${armed ? 'armed' : ''}`} onClick={raise} disabled={off || !valid} busy={sent}>{to === hi ? 'All in' : word} <Amount v={to} /><Key k="R" /></Btn>}
      </div>
    </>
  );
}

const PRE: { id: PreAction; label: string }[] = [{ id: 'checkFold', label: 'Check or fold' }, { id: 'callAny', label: 'Call any' }];

function Waiting({ t, h, me, leaving }: { t: Table; h: Hand | null; me: Seat; leaving: boolean }) {
  const { sittingOut } = me, stack = big(me.stack);
  const pre = useStore((s) => s.pre);
  const settled = useStore((s) => !h || h.phase !== 'complete' || s.revealed === h.handNo);
  const p = handPlayer(t, me);
  const live = inLiveHand(t, me);
  const playing = live && p && !p.folded;
  const actor = h && h.toAct >= 0 ? t.seats[h.toAct] : null;
  if (playing && !p.allIn && h?.phase === 'betting' && !leaving) {
    return (
      <div className="wait">
        <span className="dock-note">{actor ? <>Waiting for <b>{who(actor.name, actor.address)}</b></> : 'Waiting'}</span>
        <div className="pre" role="group" aria-label="Act in advance">
          {PRE.map((x) => <button type="button" key={x.id} aria-pressed={pre === x.id} onClick={() => set({ pre: pre === x.id ? null : x.id })}><i aria-hidden="true" />{x.label}</button>)}
        </div>
      </div>
    );
  }
  if (leaving) return <div className="wait"><span className="dock-note">{live ? 'Leaving after this hand' : 'Leaving the table'}</span></div>;
  if (!live && stack === 0n && settled) return <div className="wait"><span className="dock-note">Out of chips. Add more now to keep your seat</span><Btn tone="brass" onClick={() => set({ dialog: { kind: 'topup' } })}>Add chips</Btn></div>;
  if (sittingOut) return <div className="wait"><span className="dock-note">{live ? 'You leave your seat after this hand' : 'Leaving your seat'}</span><Btn tone="brass" onClick={() => void sitOut(false)} disabled={stack === 0n && !live}>Keep my seat</Btn></div>;
  return (
    <div className="wait"><span className="dock-note">
      {playing ? (p.allIn && h?.phase !== 'complete' ? 'You are all in' : 'Dealing')
        : live ? <>You folded{actor && <span className="dimmer">. {who(actor.name, actor.address)} to act</span>}</>
          : <Countdown t={t} />}
    </span></div>
  );
}

function Countdown({ t }: { t: Table }) {
  const ref = useRef<HTMLSpanElement>(null);
  const ready = t.seats.filter((s) => s && !s.sittingOut && !s.leaving && big(s.stack) > 0n).length;
  const words = () => {
    if (ready < 2) return 'Waiting for another player';
    const s = Math.ceil((t.nextHandAtMs - chainNow()) / 1000); // may lie in the past
    return s > 0 ? `Next hand in ${s}` : t.hand && t.hand.phase !== 'complete' ? 'You join the next hand' : 'Dealing the next hand';
  };
  useFrame(() => { const el = ref.current; if (el) { const w = words(); if (el.textContent !== w) el.textContent = w; } });
  return <span ref={ref}>{words()}</span>;
}
