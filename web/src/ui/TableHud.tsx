// Everything pinned to the 3D table. Positions are written straight to the DOM each frame.
import { memo, useEffect, useRef, useState } from 'react';
import type { ScreenAnchor, Seat, Table } from '../types';
import { chainNow } from '../net/clock';
import { BOARD_GAP, currentPhone, usePhone } from '../phone';
import { RANK_CHARS, cardName, rankOf, suitOf } from './cards';
import { MiniCard, useFrame } from './common';
import { potTotal } from './betting';
import { big, chips, clean, short, who } from './format';
import { I, SuitIcon } from './icons';
import { getScene } from './sceneHost';
import { openBuyIn } from './game';
import { get, handPlayer, myHole, useMySeat, useStore, wasVoided } from './store';

const TAG: Record<string, string> = { fold: 'Fold', check: 'Check', call: 'Call', bet: 'Bet', raise: 'Raise', sb: 'Small blind', bb: 'Big blind', post: 'Posts blind' };
const monogram = (s: Seat): string => (clean(s.name, 16) || 'P').charAt(0).toUpperCase();

/** Chips a player can see behind them right now. Winnings appear once the result is revealed. */
export function stackOf(t: Table, seat: Seat, revealed: boolean): bigint {
  const p = handPlayer(t, seat);
  if (!p || !t.hand) return big(seat.stack);
  if (t.hand.phase !== 'complete') return big(p.stack);
  if (revealed) return big(seat.stack);
  const won = t.hand.payouts.filter((x) => x.seat === seat.seat).reduce((s, x) => s + big(x.amount), 0n);
  const now = big(p.stack);
  return now >= won ? now - won : now;
}

/** Seconds left and the share of the turn remaining, on the chain's clock. */
const SHORT_TURN = 5000; // what the chain allows a player who already timed out
let turn = { deadline: -1, total: 1 };
export function turnLeft(t: Table): { ms: number; frac: number } {
  const deadline = t.hand?.deadlineMs ?? 0, ms = Math.max(0, deadline - chainNow());
  if (turn.deadline !== deadline) turn = { deadline, total: ms <= SHORT_TURN + 200 && t.turnMs > 2 * SHORT_TURN && deadline - t.clockMs <= SHORT_TURN + 200 ? SHORT_TURN : t.turnMs || 1 };
  return { ms, frac: Math.min(1, ms / turn.total) };
}

export function Medallion({ letter, timing, table, dealer }: { letter: string; timing: boolean; table: Table; dealer: boolean }) {
  const ring = useRef<SVGCircleElement>(null), text = useRef<HTMLSpanElement>(null), box = useRef<HTMLSpanElement>(null);
  useFrame(() => {
    if (!timing || !ring.current) return;
    const { ms, frac } = turnLeft(table);
    ring.current.style.strokeDashoffset = String(1 - frac);
    const hot = ms < 5000;
    box.current!.classList.toggle('hot', hot);
    const label = ms < 10_000 ? String(Math.ceil(ms / 1000)) : letter;
    if (text.current!.textContent !== label) text.current!.textContent = label;
  });
  return (
    <span className={`medal ${timing ? 'timing' : ''}`} ref={box} aria-hidden="true">
      <svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="20" className="m-track" />{timing && <circle ref={ring} cx="22" cy="22" r="20" pathLength={1} className="m-ring" />}</svg>
      <span key={timing ? 't' : 'n'} ref={text}>{letter}</span>
      {dealer && <b className="dealer">D</b>}
    </span>
  );
}

const SHORT_TAG: Record<string, string> = { ...TAG, sb: 'Small', bb: 'Big', post: 'Post' };

const Plate = memo(function Plate({ t, seat, revealed, phone }: { t: Table; seat: Seat; revealed: boolean; phone: boolean }) {
  const h = t.hand;
  const p = handPlayer(t, seat);
  const done = h?.phase === 'complete';
  const acting = h?.toAct === seat.seat && h.phase === 'betting';
  const won = revealed && p ? (h?.payouts ?? []).filter((x) => x.seat === seat.seat).reduce((s, x) => s + big(x.amount), 0n) : 0n;
  const out = seat.sittingOut || !p;
  const allIn = !!p?.allIn && !done;
  const tag = won > 0n ? `+${chips(won)}` : p?.folded ? 'Fold' : seat.leaving ? 'Leaving' : seat.sittingOut ? 'Sitting out' : !done && p?.lastAction && !acting ? (phone ? `${SHORT_TAG[p.lastAction.kind]}${big(p.lastAction.amount) > 0n ? ` ${short(p.lastAction.amount)}` : ''}` : TAG[p.lastAction.kind]) : null;
  const cards = phone ? h?.shown[String(seat.seat)] : undefined; // too small to read on the table
  const name = who(seat.name, seat.address);
  return (
    <div className={`plate ${acting ? 'acting' : ''} ${p?.folded || out ? 'faded' : ''} ${won > 0n ? 'won' : ''} ${cards ? 'showing' : ''}`} role="group" aria-label={`${name}, ${chips(stackOf(t, seat, revealed))}${acting ? ', to act' : ''}${tag ? `, ${tag}` : ''}`}>
      <Medallion letter={monogram(seat)} timing={acting} table={t} dealer={h?.button === seat.seat} />
      <span className="plate-text">
        <span className="plate-name"><span>{name}</span>{seat.isBot && <em>Bot</em>}</span>
        <span className="plate-stack num">{allIn ? <b className="allin">All in</b> : short(stackOf(t, seat, revealed))}</span>
        {cards && <span className="plate-cards">{cards.map((c) => <MiniCard key={c} card={c} />)}</span>}
      </span>
      {tag && <span className={`tag ${won > 0n ? 'win' : p?.lastAction?.kind ?? ''} ${p?.folded ? 'fold' : ''}`} key={tag}>{tag}</span>}
    </div>
  );
});

const place = (el: HTMLElement | null, a: ScreenAnchor, scaled: boolean, pad?: { x: number; top: number; bottom: number }): void => {
  if (!el) return;
  const show = a.visible && Number.isFinite(a.x) && Number.isFinite(a.y);
  el.style.opacity = show ? '1' : '0';
  el.style.pointerEvents = show ? '' : 'none';
  if (!show) return;
  const s = scaled ? Math.min(1.12, Math.max(0.86, a.scale || 1)) : 1;
  const x = pad ? Math.min(innerWidth - pad.x, Math.max(pad.x, a.x)) : a.x;
  const y = pad ? Math.min(innerHeight - pad.bottom, Math.max(pad.top, a.y)) : a.y;
  el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) scale(${s.toFixed(3)})`;
};

export function TableHud() {
  const t = useStore((s) => s.table);
  const joining = useStore((s) => s.joining);
  const revealed = useStore((s) => !!s.table?.hand && s.revealed === s.table.hand.handNo);
  const me = useMySeat();
  const phone = !!usePhone(null);
  const seats = useRef<(HTMLDivElement | null)[]>([]), bets = useRef<(HTMLDivElement | null)[]>([]), pot = useRef<HTMLDivElement>(null);
  useFrame(() => {
    const scene = getScene();
    if (!scene) return;
    const ph = t && currentPhone(get().sceneMode ?? '2d');
    if (ph) {
      const spot = (p: { x: number; y: number }): ScreenAnchor => ({ ...p, visible: true, scale: 1 });
      const n = t.maxSeats, mine = me?.seat ?? -1;
      seats.current.forEach((el, i) => el && place(el, spot(ph.seat((((i - Math.max(0, mine)) % n) + n) % n, n)), false));
      bets.current.forEach((el, i) => el && place(el, { ...spot(ph.myBet), visible: i === mine }, false)); // the others' bets are on their plates
      place(pot.current, spot(ph.pot), false);
      return;
    }
    seats.current.forEach((el, i) => el && place(el, scene.seatAnchor(i), true, { x: 98, top: 84, bottom: 170 }));
    const mid = scene.potAnchor();
    let crowded = false;
    bets.current.forEach((el, i) => {
      if (!el) return;
      const a = scene.betAnchor(i);
      // The far seat bets right behind the pot label: read that amount beside its chips instead of under them.
      const near = a.visible && Math.abs(a.x - mid.x) < 130 && a.y < mid.y + 10 && mid.y - a.y < 50;
      crowded ||= near;
      place(el, near ? { ...a, x: a.x - 50, y: a.y - 24 } : a, false);
    });
    place(pot.current, crowded ? { ...mid, y: mid.y + 22 } : mid, false);
  });
  if (!t) return null;
  const h = t.hand, live = h && h.phase !== 'complete';
  const total = h ? potTotal(h) : 0n;
  const side = live && h.pots.length > 1 && h.players.some((p) => p.allIn) ? h.pots : [];
  return (
    <div className="pins">
      {t.seats.map((s, i) => (
        <div key={`s${i}`} className="pin" ref={(el) => { seats.current[i] = el; }}>
          {s ? (s.address !== me?.address && <Plate t={t} seat={s} revealed={revealed} phone={phone} />)
            : !me && !joining && <button type="button" className="sit" aria-label={`Sit in seat ${i + 1}`} onClick={() => openBuyIn(t, i)}><I.plus />Sit</button>}
        </div>
      ))}
      {live && h.players.map((p) => big(p.streetBet) > 0n && (
        <div key={`b${p.seat}`} className="pin" ref={(el) => { bets.current[p.seat] = el; }}><span className="bet num">{short(p.streetBet)}</span></div>
      ))}
      <div className="pin" ref={pot}>
        {live && total > 0n && (
          <div className="pot"><small>Pot</small> <b className="num">{chips(total)}</b>
            {side.length > 0 && <span className="sides">{side.map((x, i) => <span key={i}>{i === 0 ? 'Main' : `Side ${side.length > 2 ? i : ''}`} <b className="num">{short(x.amount)}</b></span>)}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

const BigCard = ({ card, w, dim }: { card: number; w: number; dim?: boolean }) => (
  <span className={`big-card ${suitOf(card) === 1 || suitOf(card) === 2 ? 'red' : ''} ${dim ? 'dim' : ''}`} style={{ width: w, height: w * 1.4, fontSize: w }} role="img" aria-label={cardName(card)}><b>{RANK_CHARS[rankOf(card)]}</b><SuitIcon suit={suitOf(card)} /></span>
);
/** On a phone the cards on the 3D table are too small to read, so they are repeated large. */
export function PhoneCards() {
  const mode = useStore((s) => s.sceneMode), t = useStore((s) => s.table), hole = useStore(myHole), me = useMySeat();
  const ph = usePhone(mode), h = t?.hand;
  const [seen, setSeen] = useState({ hand: -1, n: 0 }); // wait for the cards to land on the table
  const n = h?.board.length ?? 0, hand = h?.handNo ?? -1;
  useEffect(() => { const timer = setTimeout(() => setSeen({ hand, n }), n ? 700 : 0); return () => clearTimeout(timer); }, [hand, n]);
  if (!ph || mode !== '3d' || !h) return null;
  const board = seen.hand === hand ? h.board.slice(0, seen.n) : [], mine = hole?.cards ?? null, folded = !!(me && handPlayer(t, me)?.folded);
  return (
    <div className="phone-cards">
      <div style={{ left: ph.board.x, top: ph.board.y, gap: BOARD_GAP }} role="group" aria-label="Board">
        {Array.from({ length: 5 }, (_, i) => (board[i] === undefined ? <span key={`e${i}`} className="big-card empty" style={{ width: ph.board.w, height: ph.board.w * 1.4 }} /> : <BigCard key={board[i]} card={board[i]!} w={ph.board.w} />))}
      </div>
      {mine && <div style={{ left: ph.hole.x, top: ph.hole.y, gap: 4 }} role="group" aria-label="Your cards">{mine.map((c) => <BigCard key={c} card={c} w={ph.hole.w} dim={folded} />)}</div>}
    </div>
  );
}

export function Banner() {
  const t = useStore((s) => s.table);
  const revealed = useStore((s) => s.revealed);
  const me = useMySeat();
  const pin = useRef<HTMLDivElement>(null);
  // Takes the pot label's place above the board: the chips it announces were just there.
  useFrame(() => { const scene = getScene(); if (!scene) return; const ph = currentPhone(get().sceneMode ?? '2d'); place(pin.current, ph ? { ...ph.banner, visible: true, scale: 1 } : scene.potAnchor(), false); });
  const h = t?.hand;
  if (!t || !h || h.phase !== 'complete' || revealed !== h.handNo) return null;
  if (wasVoided(h)) return <div className="pin banner-pin" ref={pin}><div className="banner"><p className="banner-main">Hand cancelled</p><p className="banner-hand">All bets were returned</p></div></div>;
  if (h.payouts.length === 0) return null;
  const top = [...h.payouts].sort((a, b) => Number(big(b.amount) - big(a.amount)));
  const nameOf = (seat: number) => { if (seat === me?.seat) return 'You'; const s = t.seats[seat]; return s ? who(s.name, s.address) : `Seat ${seat + 1}`; };
  const w = top[0]!;
  const mine = me && top.some((p) => p.seat === me.seat);
  return (
    <div className="pin banner-pin" ref={pin}><div className={`banner ${mine ? 'mine' : ''}`} key={h.handNo}>
      <p className="banner-main">{top.length === 1
        ? <>{nameOf(w.seat)} {nameOf(w.seat) === 'You' ? 'win' : 'wins'} <b className="num">{chips(w.amount)}</b></>
        : top.map((p, i) => <span key={p.seat}>{i > 0 && ', '}{nameOf(p.seat)} <b className="num">{chips(p.amount)}</b></span>)}</p>
      {w.handName && <p className="banner-hand">{clean(w.handName, 60)}<span className="best">{w.best.slice(0, 5).map((c) => <MiniCard key={c} card={c} />)}</span></p>}
    </div></div>
  );
}
