import { Component, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { audio } from '../audio/audio';
import { cardName } from './cards';
import { Btn, IconBtn } from './common';
import { Dialogs } from './Dialogs';
import { Dock } from './Dock';
import { Drawers, useFairness } from './Drawers';
import { big, chips, clean, who } from './format';
import { captureInvite, exitTable, restoreSession, standUp, startNetwork } from './game';
import { roomPassword } from '../wallet/room';
import { Gate } from './Gate';
import { I, Mark, Wordmark } from './icons';
import { Lobby } from './Lobby';
import { loadScene, switchView } from './sceneHost';
import { changeSettings, dismiss, inLiveHand, myHole, set, useMySeat, useStore, type Drawer } from './store';
import { Banner, PhoneCards, TableHud } from './TableHud';
import { usePhone } from '../phone';

let started = false;

export function App() {
  const host = useRef<HTMLDivElement>(null);
  const ready = useStore((s) => s.sceneReady), session = useStore((s) => s.session), tableId = useStore((s) => s.tableId);
  const settings = useStore((s) => s.settings), notice = useStore((s) => s.sceneNotice), drawer = useStore((s) => s.drawer);
  useEffect(() => {
    if (started) return;
    started = true;
    audio.arm(); captureInvite(); addEventListener('hashchange', captureInvite); restoreSession(); startNetwork(); void loadScene(host.current!);
  }, []);
  useEffect(() => audio.configure(settings), [settings]);
  const inside = session === 'open';
  const phone = usePhone(null);
  return (
    <Guard>
      <div ref={host} className="stage" />
      {ready && !notice && (
        <div className={`ui ${tableId === null ? 'at-lobby' : 'at-table'} ${drawer ? 'has-drawer' : ''}`} style={phone ? { '--dock-w': `${phone.dockW}px`, '--dock-h': `${phone.dockH}px` } as CSSProperties : undefined}>
          {tableId === null && <div className="scrim" aria-hidden="true" />}
          {inside && tableId !== null && <><TableHud /><PhoneCards /><Banner /></>}
          {inside && <TopBar />}
          {!inside && <div className="corner"><ViewSwitch /></div>}
          {!inside ? <Gate /> : tableId === null ? <Lobby /> : <><Dock /><TableStatus /></>}
          {inside && <Drawers />}
          <Dialogs />
        </div>
      )}
      <Loading />
      <Toasts />
      <Offline />
      <Announcer />
    </Guard>
  );
}

function Loading() {
  const ready = useStore((s) => s.sceneReady), progress = useStore((s) => s.progress), notice = useStore((s) => s.sceneNotice);
  const [gone, setGone] = useState(false);
  const leave = ready && !notice;
  useEffect(() => { if (leave) { const t = setTimeout(() => setGone(true), 900); return () => clearTimeout(t); } }, [leave]);
  if (gone) return null;
  return (
    <div className={`loading ${leave ? 'out' : ''}`} role="status" aria-label={ready ? undefined : 'Loading the table'}>
      <Mark progress={progress} size={132} /><Wordmark />
      {!ready && <Btn tone="quiet" className="flat-now" onClick={() => void switchView('2d')}>Use the 2D table</Btn>}
      {notice && <div className="load-notice"><p>{notice}</p><Btn tone="brass" onClick={() => set({ sceneNotice: null })}>Play on the 2D table</Btn></div>}
    </div>
  );
}

/** Always on screen: 3D needs a graphics card, and not every machine has one. */
function ViewSwitch() {
  const phone = !!usePhone(null);
  const mode = useStore((s) => s.sceneMode), loading = useStore((s) => s.sceneLoading);
  const to = (loading ?? mode) === '2d' ? '3d' : '2d';
  return (
    <button type="button" className="view-switch" aria-label={loading ? undefined : `Switch to the ${to === '2d' ? '2D' : '3D'} table`} onClick={() => void switchView(to)} title={to === '2d' ? 'Switch to the 2D table: runs on any machine' : 'Switch to the 3D table: needs a graphics card'}>
      {loading ? <><span className="spin" aria-hidden="true" />{!phone && 'Loading '}{loading === '3d' ? '3D' : '2D'}</> : <>{to === '2d' ? '2D' : '3D'}{!phone && ' table'}</>}
    </button>
  );
}

const toggle = (d: Drawer) => set((s) => ({ drawer: s.drawer === d ? null : d }));

/** Phones have no room for a row of icons, so everything but the essentials sits in one menu. */
function PhoneMenu() {
  const s = useStore();
  const me = useMySeat();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('pointerdown', away); addEventListener('keydown', esc);
    return () => { removeEventListener('pointerdown', away); removeEventListener('keydown', esc); };
  }, [open]);
  const t = s.table, atTable = s.tableId !== null;
  const item = (icon: ReactNode, label: string, run: () => void, extra?: ReactNode, off = false) => <button type="button" disabled={off} onClick={() => { setOpen(false); run(); }}>{icon}<span>{label}</span>{extra}</button>;
  const seated = atTable && me && !me.leaving;
  return (
    <div className="phone-menu" ref={box}>
      <IconBtn label={`Menu${s.vault?.backedUp ? '' : ', recovery key not saved'}`} aria-expanded={open} onClick={() => setOpen(!open)}><I.menu />{!s.vault?.backedUp && <i className="dot" aria-hidden="true" />}</IconBtn>
      {open && (
        <div className="menu-list">
          {seated && !me.sittingOut && item(<I.eye />, 'Stand up and watch', () => void standUp())}
          {seated && item(<I.plus />, 'Add chips', () => set({ dialog: { kind: 'topup' } }), null, inLiveHand(t, me) || big(me.stack) >= big(t?.maxBuyIn))}
          {atTable && t?.room && roomPassword(t.room) && item(<I.copy />, 'Invite players', () => set({ dialog: { kind: 'invite' } }))}
          {item(<I.history />, atTable ? 'Hand history' : 'Private game history', () => set({ drawer: 'history' }))}
          {item(<I.chain />, 'The chain', () => set({ drawer: 'explorer' }))}
          {item(s.settings.muted ? <I.mute /> : <I.sound />, s.settings.muted ? 'Turn sound on' : 'Mute', () => changeSettings({ muted: !s.settings.muted }))}
          {item(<I.help />, 'Help and odds', () => set({ drawer: 'help' }))}
          {item(<I.settings />, 'Settings', () => set({ drawer: 'settings' }))}
          {item(<I.user />, 'Account', () => set({ drawer: 'account' }), <b className="num">{s.account ? chips(s.account.balance) : '–'}</b>)}
        </div>
      )}
    </div>
  );
}

function TopBar() {
  const phone = !!usePhone(null);
  const s = useStore();
  const me = useMySeat();
  const { state } = useFairness();
  const t = s.table;
  const pressed = (d: Drawer) => ({ 'aria-pressed': s.drawer === d, onClick: () => toggle(d) });
  const busyHand = inLiveHand(t, me);
  return (
    <header className="topbar">
      <div className="top-left">
        {s.tableId === null ? <Wordmark /> : (
          <>
            {me ? <IconBtn label="Leave table" onClick={() => set({ dialog: { kind: 'leave' } })}><I.leave /></IconBtn> : <IconBtn label="Back to the lobby" onClick={exitTable}><I.back /></IconBtn>}
            <div className="table-title"><b>{t?.room && <span className="lock"><I.lock /><span className="sr">Private room. </span></span>}{t ? clean(t.name, 32) || `Table ${t.id}` : 'Opening table'}</b>{t && <span className="num">{chips(t.smallBlind)} / {chips(t.bigBlind)}{t.hand ? <i>Hand {t.hand.handNo.toLocaleString('en')}</i> : null}</span>}</div>
            {!phone && me && !me.leaving && <div className="seat-tools">
              {!me.sittingOut && <button type="button" title="Give up your seat and keep watching" onClick={() => void standUp()}>Stand up</button>}
              <button type="button" disabled={busyHand || big(me.stack) >= big(t?.maxBuyIn)} onClick={() => set({ dialog: { kind: 'topup' } })}>Add chips</button>
            </div>}
            {!phone && t?.room && roomPassword(t.room) && <div className="seat-tools"><button type="button" onClick={() => set({ dialog: { kind: 'invite' } })}>Invite</button></div>}
          </>
        )}
      </div>
      <nav className="top-right" aria-label="Panels">
        <ViewSwitch />
        {s.tableId !== null && <>
          <IconBtn label={state === 'verified' ? 'Fair dealing: cards verified' : 'Fair dealing'} className={`fair ${state}`} {...pressed('fairness')}>{state === 'verified' ? <I.shieldOk /> : <I.shield />}</IconBtn>
        </>}
        {!phone && <>
        <IconBtn label={s.tableId !== null ? 'Hand history' : 'Private game history'} {...pressed('history')}><I.history /></IconBtn>
        <IconBtn label="Help and odds" {...pressed('help')}><I.help /></IconBtn>
        <IconBtn label="The chain" {...pressed('explorer')}><I.chain /></IconBtn>
        <IconBtn label={s.settings.muted ? 'Turn sound on' : 'Mute'} onClick={() => changeSettings({ muted: !s.settings.muted })}>{s.settings.muted ? <I.mute /> : <I.sound />}</IconBtn>
        <IconBtn label="Settings" {...pressed('settings')}><I.settings /></IconBtn>
        </>}
        {(!phone || s.tableId === null) && <button type="button" className="acct" {...pressed('account')} aria-label={`Account, balance ${chips(s.account?.balance)} p2pCHIP${s.vault?.backedUp ? '' : ', recovery key not saved'}`}>
          <span className="acct-who">{s.account?.name || s.vault?.name ? clean(s.account?.name || s.vault?.name, 16) : who('', s.vault?.address ?? '')}</span>
          <b className="num">{s.account ? chips(s.account.balance) : '–'}</b>
          {!s.vault?.backedUp && !phone && <i className="dot" aria-hidden="true" />}
        </button>}
        {phone && <PhoneMenu />}
      </nav>
      {s.settingUp && <div className="setup" role="status"><span className="spin" aria-hidden="true" />{s.settingUp}</div>}
    </header>
  );
}

function TableStatus() {
  const t = useStore((s) => s.table);
  return t ? null : <div className="opening" role="status"><span className="spin" aria-hidden="true" /></div>;
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return <div className="toasts" aria-live="polite">{toasts.map((t) => <button type="button" key={t.id} className={`toast ${t.tone}`} onClick={() => dismiss(t.id)}>{t.text}</button>)}</div>;
}

function Offline() {
  const down = useStore((s) => s.conn !== 'open'), ever = useStore((s) => s.everConnected), atTable = useStore((s) => s.tableId !== null), ready = useStore((s) => s.sceneReady);
  const [show, setShow] = useState(false);
  useEffect(() => { if (!down) { setShow(false); return; } const t = setTimeout(() => setShow(true), 1200); return () => clearTimeout(t); }, [down]);
  if (!show || !ready) return null;
  return <div className={`offline ${atTable ? 'full' : ''}`} role="alert"><div><span className="spin" aria-hidden="true" />{ever ? 'Reconnecting' : 'Reaching the node'}</div></div>;
}

/** Speaks turns and results, and marks the tab when it is my turn. */
function Announcer() {
  const [msg, setMsg] = useState('');
  const t = useStore((s) => s.table), hole = useStore(myHole), revealed = useStore((s) => s.revealed);
  const me = useMySeat();
  const h = t?.hand;
  const mine = !!h && !!me && h.phase === 'betting' && h.toAct === me.seat;
  useEffect(() => {
    document.title = mine ? 'Your turn · p2pCHIP' : 'p2pCHIP';
    if (mine && h.legal) setMsg(`Your turn. ${h.legal.canCheck ? 'You can check.' : `${chips(h.legal.callAmount)} to call.`}${hole ? ` You hold ${hole.cards.map(cardName).join(' and ')}.` : ''}`);
  }, [mine, h?.handNo, h?.seq]);
  useEffect(() => {
    if (!t || !h || h.phase !== 'complete' || revealed !== h.handNo) return;
    setMsg(h.payouts.map((p) => { const s = t.seats[p.seat]; const you = p.seat === me?.seat; return `${you ? 'You win' : `${s ? who(s.name, s.address) : `Seat ${p.seat + 1}`} wins`} ${chips(p.amount)}${p.handName ? ` with ${clean(p.handName, 60)}` : ''}.`; }).join(' '));
  }, [revealed]);
  return <div className="sr" role="status" aria-live="assertive">{msg}</div>;
}

class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <div className="loading"><Mark size={110} /><div className="load-notice" role="alert"><p>Something broke on this page. Your chips are safe on the chain.</p><Btn tone="brass" onClick={() => location.reload()}>Reload</Btn></div></div>;
  }
}
