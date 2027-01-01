import { useEffect, useMemo, useState } from 'react';
import type { Account, TableSummary } from '../types';
import { api } from '../net/api';
import { decodeAddress, encodeRecoveryKey } from '../wallet/codec';
import { inviteLink, MIN_ROOM_PASSWORD, roomPassword, suggestPassword } from '../wallet/room';
import { OwnerCode } from './Gate';
import { Amount, Btn, CopyBtn, Field, Modal, Password, Toggle, useSubmit } from './common';
import { big, chips, clampBig, clean, parseChips, shortAddress, who } from './format';
import { claimOwner, createTable, defaultBuyIn, forgetAccount, join, leaveTable, markBackedUp, rename, revealSeed, topUp, transfer, unlockRoom, validName } from './game';
import { handPlayer, inLiveHand, set, toast, useMySeat, useStore } from './store';

const done = () => set({ dialog: null });

export function Dialogs() {
  const d = useStore((s) => s.dialog);
  switch (d?.kind) {
    case 'buyin': return <BuyIn table={d.table} seat={d.seat} />;
    case 'topup': return <TopUp />;
    case 'createTable': return <CreateTable />;
    case 'room': return <Room table={d.table} then={d.then} seat={d.seat} />;
    case 'invite': return <Invite />;
    case 'transfer': return <Transfer first={d.to} />;
    case 'claimOwner': return <ClaimOwner />;
    case 'recovery': return <Recovery />;
    case 'rename': return <Rename />;
    case 'leave': return <Leave />;
    case 'forget': return <Forget />;
    default: return null;
  }
}

function AmountSlider({ lo, hi, step, value, onChange, bb }: { lo: bigint; hi: bigint; step: bigint; value: bigint; onChange(v: bigint): void; bb: bigint }) {
  const [text, setText] = useState<string | null>(null);
  const n = hi > lo ? Number((hi - lo) / step) + 1 : 0;
  const pos = value >= hi ? n : Number((value - lo) / step);
  return (
    <div className="amount-slider">
      <div className="amount-line">
        <input className="num" aria-label="Amount" inputMode="decimal" value={text ?? chips(value, 6)} onFocus={() => setText(chips(value, 6).replace(/,/g, ''))}
          onChange={(e) => { setText(e.target.value); const v = parseChips(e.target.value); if (v !== null) onChange(clampBig(v, lo, hi)); }} onBlur={() => setText(null)} />
        <span>p2pCHIP</span><span className="bb num">{chips((value * 1_000_000n) / (bb || 1n), 1)} big blinds</span>
      </div>
      <input type="range" className="slider" min={0} max={n} value={pos} disabled={n === 0} aria-label="Amount" aria-valuetext={chips(value)} style={{ '--v': `${n ? (pos / n) * 100 : 100}%` } as React.CSSProperties}
        onChange={(e) => { const i = Number(e.target.value); onChange(i >= n ? hi : lo + step * BigInt(i)); }} />
      <div className="ends num"><button type="button" onClick={() => onChange(lo)}>{chips(lo)}</button><button type="button" onClick={() => onChange(hi)}>{chips(hi)}</button></div>
    </div>
  );
}

function BuyIn({ table, seat: first }: { table: TableSummary; seat: number }) {
  const balance = big(useStore((s) => s.account?.balance));
  const live = useStore((s) => (s.table?.id === table.id ? s.table : null));
  const [taken, setTaken] = useState<string[] | null>(null);
  useEffect(() => { if (!live) void api.table(table.id).then((t) => setTaken(t?.seats.map((s) => (s ? who(s.name, s.address) : '')) ?? null)).catch(() => undefined); }, []);
  const seats = live ? live.seats.map((s) => (s ? who(s.name, s.address) : '')) : taken ?? Array.from({ length: table.maxSeats }, () => '');
  const [seat, setSeat] = useState(first);
  const lo = big(table.minBuyIn), hi = clampBig(balance, 0n, big(table.maxBuyIn));
  const [v, setV] = useState(() => defaultBuyIn(table, balance));
  const poor = balance < lo;
  const R = 41;
  return (
    <Modal title={clean(table.name, 32) || `Table ${table.id}`}>
      <p className="lede num">Blinds {chips(table.smallBlind)} / {chips(table.bigBlind)}</p>
      <div className="seat-map" role="radiogroup" aria-label="Seat">
        <div className="oval" />
        {seats.map((n, i) => {
          const a = Math.PI / 2 + (i / seats.length) * Math.PI * 2;
          return (
            <button type="button" key={i} role="radio" aria-checked={seat === i} disabled={!!n} title={n || undefined} aria-label={n ? `Seat ${i + 1}, ${n}` : `Seat ${i + 1}`} className={n ? 'taken' : ''}
              style={{ left: `${50 + Math.cos(a) * R}%`, top: `${50 + Math.sin(a) * R}%` }} onClick={() => setSeat(seat === i ? -1 : i)}>{n ? n.charAt(0).toUpperCase() : i + 1}</button>
          );
        })}
        <span className="seat-choice">{seat < 0 ? 'Any open seat' : `Seat ${seat + 1}`}</span>
      </div>
      {poor ? <p className="error">You need {chips(lo - balance)} more p2pCHIP for the minimum buy-in.</p>
        : <AmountSlider lo={lo} hi={hi} step={big(table.bigBlind)} value={v} onChange={setV} bb={big(table.bigBlind)} />}
      <footer><span className="dimmer">Balance <Amount v={balance} /></span><Btn tone="brass" className="big" disabled={poor || (seat >= 0 && !!seats[seat])} onClick={() => void join(table.id, seat, v)}>Sit down</Btn></footer>
    </Modal>
  );
}

function TopUp() {
  const balance = big(useStore((s) => s.account?.balance));
  const t = useStore((s) => s.table);
  const me = useMySeat();
  const room = t && me ? big(t.maxBuyIn) - big(me.stack) : 0n;
  const hi = clampBig(room, 0n, balance);
  const rebuy = !!me && big(me.stack) === 0n; // the chain wants a full buy-in after busting
  const lo = clampBig(big(rebuy ? t?.minBuyIn : t?.bigBlind), 0n, hi);
  const short = rebuy && hi < big(t?.minBuyIn);
  const [v, setV] = useState(hi);
  const busy = inLiveHand(t, me);
  const s = useSubmit(async () => { await topUp(clampBig(v, lo, hi)); toast(`${chips(clampBig(v, lo, hi))} added to your stack.`, 'good'); done(); });
  return (
    <Modal title="Add chips">
      {hi <= 0n ? <p className="lede">{room <= 0n ? 'Your stack is already at the table maximum.' : 'Your wallet is empty.'}</p>
        : <AmountSlider lo={lo} hi={hi} step={big(t?.bigBlind) || 1n} value={clampBig(v, lo, hi)} onChange={setV} bb={big(t?.bigBlind)} />}
      {short && hi > 0n && <p className="error">Your wallet holds less than the minimum buy-in.</p>}
      {busy && <p className="lede">Chips can be added once this hand is over.</p>}
      {s.error && <p className="error" role="alert">{s.error}</p>}
      <footer><span className="dimmer">Balance <Amount v={balance} /></span><Btn tone="brass" className="big" busy={s.busy} disabled={hi <= 0n || busy || short} onClick={s.run}>Add chips</Btn></footer>
    </Modal>
  );
}

const STAKES: [number, number][] = [[5, 10], [25, 50], [50, 100], [100, 200], [250, 500]];
function CreateTable() {
  const [name, setName] = useState(''); const [stake, setStake] = useState(1); const [max, setMax] = useState(6); const [turn, setTurn] = useState(20);
  const [secret, setSecret] = useState(false); const [pw, setPw] = useState(suggestPassword);
  const [sb, bb] = STAKES[stake]!.map((x) => BigInt(x) * 1_000_000n) as [bigint, bigint];
  const s = useSubmit(() => createTable({ name: name.trim(), smallBlind: sb, bigBlind: bb, maxSeats: max, minBuyIn: bb * 40n, maxBuyIn: bb * 200n, turnMs: turn * 1000 }, secret ? pw : null));
  const weak = secret && pw.trim().length < MIN_ROOM_PASSWORD;
  const Pick = <T extends number>({ label, options, value, on, show }: { label: string; options: T[]; value: T; on(v: T): void; show?(v: T): string }) => (
    <div className="field"><span className="label" id={`p-${label}`}>{label}</span><div className="seg" role="radiogroup" aria-labelledby={`p-${label}`}>
      {options.map((o) => <button type="button" key={o} role="radio" aria-checked={o === value} onClick={() => on(o)}>{show ? show(o) : o}</button>)}
    </div></div>
  );
  return (
    <Modal title="Open a table">
      <form onSubmit={(e) => { e.preventDefault(); s.run(); }}>
        <Field label="Table name">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={32} autoFocus />}</Field>
        {Pick({ label: 'Blinds', options: STAKES.map((_, i) => i), value: stake, on: setStake, show: (i) => STAKES[i]!.join(' / ') })}
        {Pick({ label: 'Seats', options: [2, 3, 4, 5, 6], value: max, on: setMax })}
        {Pick({ label: 'Time to act', options: [10, 20, 30, 60], value: turn, on: setTurn, show: (x) => `${x} s` })}
        <Toggle label="Private room" checked={secret} onChange={setSecret} />
        {secret && <Field label="Room password" hint="Only people with this password can sit down or watch" error={weak ? `At least ${MIN_ROOM_PASSWORD} characters` : null}>
          {(id, d) => <input id={id} aria-describedby={d} className="mono" value={pw} onChange={(e) => setPw(e.target.value)} maxLength={64} spellCheck={false} autoComplete="off" />}
        </Field>}
        {s.error && <p className="error" role="alert">{s.error}</p>}
        <footer><span className="dimmer num">Buy-in {chips(bb * 40n)} – {chips(bb * 200n)}</span><Btn tone="brass" type="submit" className="big" busy={s.busy} disabled={!name.trim() || weak}>{secret ? 'Open room' : 'Open table'}</Btn></footer>
      </form>
    </Modal>
  );
}

function Room({ table, then, seat }: { table: TableSummary; then: 'watch' | 'join'; seat: number }) {
  const [pw, setPw] = useState('');
  const s = useSubmit(() => unlockRoom(table, pw, then, seat));
  return (
    <Modal title={clean(table.name, 32) || `Table ${table.id}`}>
      <form onSubmit={(e) => { e.preventDefault(); s.run(); }}>
        <Field label="Room password" hint="Ask the host for it" error={s.error}>
          {(id, d) => <input id={id} aria-describedby={d} className="mono" value={pw} onChange={(e) => { setPw(e.target.value); s.clear(); }} maxLength={64} spellCheck={false} autoComplete="off" autoFocus />}
        </Field>
        <footer><span /><Btn tone="brass" type="submit" className="big" busy={s.busy} disabled={!pw.trim()}>Enter</Btn></footer>
      </form>
    </Modal>
  );
}

function Invite() {
  const t = useStore((s) => s.table) ?? null;
  const id = useStore((s) => s.tableId), tables = useStore((s) => s.tables);
  const password = roomPassword(t?.room ?? tables?.find((x) => x.id === id)?.room);
  if (!password || id === null) return null;
  const link = inviteLink(id, password);
  return (
    <Modal title="Invite players">
      <p className="lede">Send the link, or tell people the password. Either one lets them in.</p>
      <div className="share"><span className="label">Link</span><code className="mono">{link}</code><CopyBtn text={link} label="Copy link" /></div>
      <div className="share"><span className="label">Password</span><code className="mono">{password}</code><CopyBtn text={password} label="Copy password" /></div>
      <p className="dimmer small">Bets and results are still recorded on the public chain, under player names. Cards that are not shown down stay secret.</p>
      <footer><span /><Btn tone="brass" className="big" onClick={done}>Done</Btn></footer>
    </Modal>
  );
}

function ClaimOwner() {
  const [email, setEmail] = useState(''); const [code, setCode] = useState('');
  const s = useSubmit(async () => { await claimOwner(email, code); done(); });
  return (
    <Modal title="Owner setup"><form onSubmit={(e) => { e.preventDefault(); s.run(); }}>
      <p className="lede">This makes the account you have open the owner of the game. It can be done once.</p>
      <Field label="Owner email">{(id) => <input id={id} type="email" value={email} onChange={(e) => { setEmail(e.target.value); s.clear(); }} autoComplete="email" spellCheck={false} autoFocus />}</Field>
      <OwnerCode value={code} onChange={(v) => { setCode(v); s.clear(); }} />
      {s.error && <p className="error" role="alert">{s.error}</p>}
      <footer><span /><Btn tone="brass" type="submit" className="big" busy={s.busy} disabled={!email.trim() || !code.trim()}>Become owner</Btn></footer>
    </form></Modal>
  );
}

function Transfer({ first = '' }: { first?: string }) {
  const account = useStore((s) => s.account);
  const balance = big(account?.balance);
  const [to, setTo] = useState(first); const [text, setText] = useState('');
  const [target, setTarget] = useState<Account | null>(null);
  const amount = parseChips(text);
  const over = amount !== null && amount > balance;
  const find = useSubmit(async () => {
    const q = to.trim();
    let acc: Account | null;
    if (/^p2p[0-9a-f]{20,}$/i.test(q)) { decodeAddress(q); acc = await api.account(q); }
    else { acc = validName(q) ? await api.byName(q) : null; if (!acc) throw new Error(`No player is called ${clean(q, 20)}.`); decodeAddress(acc.address); }
    if (acc.address === account?.address) throw new Error('That is your own account.');
    setTarget(acc);
  });
  const pay = useSubmit(async () => { await transfer(target!.address, amount!); toast(`Sent ${chips(amount, 6)} p2pCHIP to ${who(target!.name, target!.address)}.`, 'good'); done(); });
  if (target && amount) {
    return (
      <Modal title="Confirm transfer">
        <p className="confirm-amount num">{chips(amount, 6)} <span>p2pCHIP</span></p>
        <dl className="facts"><dt>To</dt><dd>{clean(target.name, 16) || 'Unnamed account'}</dd><dt>Address</dt><dd className="mono wrap">{target.address}</dd><dt>Left in wallet</dt><dd className="num">{chips(balance - amount, 6)}</dd></dl>
        <p className="lede">Transfers cannot be undone.</p>
        {pay.error && <p className="error" role="alert">{pay.error}</p>}
        <footer><Btn onClick={() => setTarget(null)} disabled={pay.busy}>Back</Btn><Btn tone="brass" className="big" busy={pay.busy} onClick={pay.run}>Send</Btn></footer>
      </Modal>
    );
  }
  return (
    <Modal title="Send p2pCHIP">
      <form onSubmit={(e) => { e.preventDefault(); find.run(); }}>
        <Field label="Player name or address" error={find.error}>{(id, d) => <input id={id} aria-describedby={d} value={to} onChange={(e) => { setTo(e.target.value); find.clear(); }} spellCheck={false} autoComplete="off" autoFocus />}</Field>
        <Field label="Amount" hint={<>Balance <Amount v={balance} decimals={6} /></>} error={over ? 'That is more than your balance' : text && amount === null ? 'Enter a number with up to 6 decimals' : null}>
          {(id, d) => <input id={id} aria-describedby={d} className="num" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />}
        </Field>
        <footer><span /><Btn tone="brass" type="submit" className="big" busy={find.busy} disabled={!to.trim() || !amount || over}>Continue</Btn></footer>
      </form>
    </Modal>
  );
}

function Recovery() {
  const [pw, setPw] = useState(''); const [key, setKey] = useState<string | null>(null);
  const s = useSubmit(async () => { const seed = await revealSeed(pw); setKey(encodeRecoveryKey(seed)); seed.fill(0); setPw(''); });
  const groups = useMemo(() => key?.match(/.{6}/g) ?? [], [key]);
  return (
    <Modal title="Recovery key">
      <p className="lede">Anyone with this key controls your account and chips. Keep it offline.</p>
      {key ? (
        <>
          <div className="key-grid mono" aria-label="Recovery key">{groups.map((g, i) => <span key={i}>{g}</span>)}</div>
          <footer><span className="row"><CopyBtn text={key} label="Copy recovery key" /><span className="dimmer">Copy</span></span><Btn tone="brass" className="big" onClick={() => { markBackedUp(); done(); }}>I have saved it</Btn></footer>
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); s.run(); }}>
          <Password label="Password" value={pw} onChange={(v) => { setPw(v); s.clear(); }} error={s.error} autoFocus />
          <footer><span /><Btn tone="brass" type="submit" className="big" busy={s.busy} disabled={!pw}>Show key</Btn></footer>
        </form>
      )}
    </Modal>
  );
}

function Rename() {
  const [name, setName] = useState(useStore.getState().account?.name ?? '');
  const s = useSubmit(async () => { await rename(name); done(); });
  return (
    <Modal title="Player name"><form onSubmit={(e) => { e.preventDefault(); s.run(); }}>
      <Field label="Name" hint="3 to 16 letters, digits or underscores" error={s.error}>{(id, d) => <input id={id} aria-describedby={d} value={name} maxLength={16} onChange={(e) => { setName(e.target.value); s.clear(); }} spellCheck={false} autoFocus />}</Field>
      <footer><span /><Btn tone="brass" type="submit" className="big" busy={s.busy} disabled={!validName(name)}>Save name</Btn></footer>
    </form></Modal>
  );
}

function Leave() {
  const t = useStore((s) => s.table);
  const me = useMySeat();
  const p = handPlayer(t, me);
  const live = inLiveHand(t, me) && !p?.folded;
  return (
    <Modal title="Leave the table?">
      <p className="lede">{live ? 'You are still in this hand. It will be folded on your turn, then your stack returns to your wallet.' : 'Your stack returns to your wallet.'}</p>
      <footer><Btn onClick={done}>Stay</Btn><Btn tone={live ? 'danger' : 'brass'} className="big" onClick={() => void leaveTable()}>Leave table</Btn></footer>
    </Modal>
  );
}

function Forget() {
  const vault = useStore((s) => s.vault);
  const [ok, setOk] = useState(false);
  if (!vault) return null;
  return (
    <Modal title="Remove this account?">
      <p className="lede">This deletes the key for {vault.name || shortAddress(vault.address)} from this browser. {vault.backedUp ? 'You will need your recovery key to use it again.' : 'You have not saved its recovery key, so its chips would be lost for good.'}</p>
      <label className="check"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />{vault.backedUp ? 'I have the recovery key' : 'I understand that I lose access to it'}</label>
      <footer><Btn onClick={done}>Keep it</Btn><Btn tone="danger" className="big" disabled={!ok} onClick={() => { forgetAccount(); done(); }}>Remove account</Btn></footer>
    </Modal>
  );
}
