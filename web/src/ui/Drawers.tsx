import { useEffect, useState } from 'react';
import type { Account, Quality } from '../types';
import { api, type BlockInfo } from '../net/api';
import { chainNow } from '../net/clock';
import { Amount, Btn, CopyBtn, IconBtn, MiniCard, Toggle } from './common';
import { ago, big, chips, clean, short, shortAddress, shortHash, UNIT, who } from './format';
import { claimFaucet, lock, proveHole, refreshBlocks, refreshStatus } from './game';
import { HelpPane } from './Help';
import { History } from './History';
import { I } from './icons';
import { getScene, switchView } from './sceneHost';
import { changeSettings, myHole, set, useIsOwner, useStore, type Drawer } from './store';

const TITLES: Record<Drawer, string> = { account: 'Account', explorer: 'The chain', history: 'History', fairness: 'Fair dealing', settings: 'Settings', help: 'Help' };

export function Drawers() {
  const d = useStore((s) => s.drawer);
  useEffect(() => {
    if (!d) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) set({ drawer: null }); };
    addEventListener('keydown', esc); return () => removeEventListener('keydown', esc);
  }, [d]);
  if (!d) return null;
  return (
    <aside className="drawer" aria-label={TITLES[d]} key={d}>
      <header><h2>{TITLES[d]}</h2><IconBtn label="Close" onClick={() => set({ drawer: null })}><I.close /></IconBtn></header>
      <div className="drawer-body">{d === 'account' ? <AccountPane /> : d === 'explorer' ? <Explorer /> : d === 'history' ? <History /> : d === 'fairness' ? <FairnessPane /> : d === 'help' ? <HelpPane /> : <SettingsPane />}</div>
    </aside>
  );
}

function AccountPane() {
  const a = useStore((s) => s.account), vault = useStore((s) => s.vault);
  const owner = useIsOwner(), unowned = useStore((s) => s.status?.owner === '');
  const [busy, setBusy] = useState(false);
  if (!vault) return null;
  const total = big(a?.balance) + big(a?.escrow);
  const wait = Math.ceil(((a?.faucetReadyAtMs ?? 0) - chainNow()) / 1000);
  return (
    <>
      <div className="acct-name"><b>{who(a?.name || vault.name, vault.address)}{owner && <span className="badge">Owner</span>}</b><Btn tone="quiet" onClick={() => set({ dialog: { kind: 'rename' } })}>Rename</Btn></div>
      <p className="acct-balance num">{a ? chips(a.balance) : '–'}<span>p2pCHIP</span></p>
      {big(a?.escrow) > 0n && <p className="dimmer"><Amount v={a?.escrow} /> in play at tables</p>}
      <div className="row"><Btn tone="brass" onClick={() => set({ dialog: { kind: 'transfer' } })} disabled={big(a?.balance) === 0n}>Send</Btn>
        {a && !owner && !unowned && total < 100n * UNIT && <Btn busy={busy} disabled={wait > 0} onClick={() => { setBusy(true); void claimFaucet().finally(() => setBusy(false)); }}>{wait > 0 ? `Claim in ${wait} s` : 'Claim 10,000 p2pCHIP'}</Btn>}</div>
      {owner && <Players />}
      {unowned && <section className="pane"><h3>Game owner</h3><p>Nobody owns this game yet. Starting chips and bots arrive once the owner has set up.</p><Btn onClick={() => set({ dialog: { kind: 'claimOwner' } })}>Owner setup</Btn></section>}
      <section className="pane"><h3>Address</h3><div className="addr"><code>{vault.address}</code><CopyBtn text={vault.address} label="Copy address" /></div></section>
      <section className={`pane ${vault.backedUp ? '' : 'urge'}`}><h3>Recovery key</h3>
        <p>{vault.backedUp ? 'Saved. You can view it again with your password.' : 'This browser holds the only copy of your key. Save it now, or a cleared browser loses the account.'}</p>
        <Btn tone={vault.backedUp ? 'plain' : 'brass'} onClick={() => set({ dialog: { kind: 'recovery' } })}>{vault.backedUp ? 'Show key' : 'Save recovery key'}</Btn></section>
      <div className="row end"><Btn tone="quiet" onClick={lock}>Lock</Btn><Btn tone="quiet" onClick={() => set({ dialog: { kind: 'forget' } })}>Remove from this browser</Btn></div>
    </>
  );
}

/** The owner's list of people, to hand out chips from the owner's wallet. */
function Players() {
  const [list, setList] = useState<Account[] | null>(null); const [q, setQ] = useState('');
  const mine = useStore((s) => s.account?.balance); // moves when someone signs up or is paid
  useEffect(() => { api.players().then(setList).catch(() => setList((l) => l ?? [])); }, [mine]);
  const found = list?.filter((a) => `${a.name} ${a.address}`.toLowerCase().includes(q.trim().toLowerCase())) ?? [];
  return (
    <section className="pane"><h3>Give chips to players</h3>
      <p>New players get their first 10,000 p2pCHIP from your wallet automatically.</p>
      {!!list?.length && <input className="find" aria-label="Find a player" placeholder="Find a player" value={q} onChange={(e) => setQ(e.target.value)} spellCheck={false} />}
      {list && !found.length && <p className="dimmer">{list.length ? 'No player matches.' : 'Nobody has signed up yet.'}</p>}
      <ul className="people">{found.slice(0, 100).map((a) => <li key={a.address}><span className="rname">{who(a.name, a.address)}</span><b className="num">{chips(big(a.balance) + big(a.escrow), 0)}</b><Btn onClick={() => set({ dialog: { kind: 'transfer', to: a.address } })}>Give</Btn></li>)}</ul>
    </section>
  );
}

type Row = { kind: 'block'; b: BlockInfo } | { kind: 'quiet'; from: number; to: number };
function compact(blocks: BlockInfo[]): Row[] {
  const out: Row[] = [];
  for (const b of blocks) {
    const last = out.at(-1);
    if (b.txs?.length) out.push({ kind: 'block', b });
    else if (last?.kind === 'quiet') last.from = b.height;
    else out.push({ kind: 'quiet', from: b.height, to: b.height });
  }
  return out;
}
const n = (x: number | undefined) => (x === undefined ? '–' : x.toLocaleString('en'));

function Explorer() {
  const blocks = useStore((s) => s.blocks), st = useStore((s) => s.status);
  const [tab, setTab] = useState<'blocks' | 'players'>('blocks');
  const [rich, setRich] = useState<Account[] | null>(null);
  const me = useStore((s) => s.vault?.address);
  const root = clean(st?.stateRoot ?? blocks[0]?.stateRoot, 64);
  useEffect(() => { refreshBlocks(true); refreshStatus(true); }, []);
  useEffect(() => { if (tab === 'players') api.richlist().then(setRich).catch(() => setRich([])); }, [tab, st?.height && Math.floor(st.height / 10)]);
  return (
    <>
      <dl className="stats">
        <div><dt>Height</dt><dd className="num">{n(st?.height)}</dd></div>
        <div><dt>Supply</dt><dd className="num">{st ? short(st.supply) : '–'}</dd></div>
        <div><dt>For new players</dt><dd className="num">{st ? short(st.faucetRemaining) : '–'}</dd></div>
        <div><dt>State root</dt><dd className="mono" title={root}>{root ? root.slice(0, 10) : '–'}</dd></div>
      </dl>
      <div className="seg" role="tablist">{(['blocks', 'players'] as const).map((x) => <button type="button" key={x} role="tab" aria-selected={tab === x} onClick={() => setTab(x)}>{x === 'blocks' ? 'Blocks' : 'Richest players'}</button>)}</div>
      {tab === 'blocks' ? (
        <ol className="blocks">
          {compact(blocks).map((r) => r.kind === 'quiet'
            ? <li key={`q${r.from}`} className="quiet num">{r.from === r.to ? `${n(r.to)} empty` : `${n(r.from)} – ${n(r.to)} empty`}</li>
            : <li key={r.b.height}><div className="bhead"><b className="num">{n(r.b.height)}</b><code title={clean(r.b.hash, 64)}>{shortHash(r.b.hash)}</code><time className="num">{ago(r.b.timestampMs)}</time></div>
              {r.b.txs!.map((t) => <p key={t.hash}><b>{t.fromName ? clean(t.fromName, 16) : shortAddress(clean(t.from, 60))}</b> {clean(t.summary, 160) || clean(t.typeName, 24)}</p>)}</li>)}
        </ol>
      ) : (
        <ol className="rich">{rich?.map((a, i) => <li key={a.address} className={a.address === me ? 'self' : ''}><span className="num">{i + 1}</span><span className="rname">{who(a.name, a.address)}</span><b className="num">{chips(big(a.balance) + big(a.escrow), 0)}</b></li>)}</ol>
      )}
    </>
  );
}

export function useFairness() {
  const t = useStore((s) => s.table), hole = useStore(myHole);
  return { t, ...proveHole(hole, t) };
}
function FairnessPane() {
  const { t, state, proofs } = useFairness();
  const h = t?.hand;
  return (
    <>
      <div className={`seal ${state}`}>{state === 'verified' ? <I.shieldOk /> : <I.shield />}<div>
        <b>{state === 'verified' ? 'Your cards are verified' : state === 'mismatch' ? 'Your cards do not match the chain' : 'Nothing to check yet'}</b>
        <p>{state === 'verified' ? 'They match what the dealer locked on the chain before the betting.' : state === 'mismatch' ? 'The dealer sent cards it did not commit to. Stop playing at this node.' : 'Your cards are checked as soon as they are dealt.'}</p></div></div>
      {proofs.map((p) => <div className="proof" key={p.index}><MiniCard card={p.card} /><code title={p.commitment}>{p.commitment.slice(0, 26)}…</code><span className={p.ok ? 'ok' : 'no'}>{p.ok ? <I.check /> : <I.close />}<span className="sr">{p.ok ? 'matches' : 'does not match'}</span></span></div>)}
      {h && h.commitments.length > 0 && (
        <section className="pane"><h3 className="num">Locked cards, hand {n(h.handNo)}</h3>
          <ol className="commits mono">{h.commitments.map((c, i) => <li key={i}><span className="num">{i + 1}</span>{clean(c, 64).slice(0, 34)}…</li>)}</ol></section>
      )}
      <p className="dimmer small">In this version the node deals, so its operator can see the cards. They cannot change them once the hand has begun.</p>
    </>
  );
}

const QUALITIES: Quality[] = ['low', 'medium', 'high', 'ultra'];
function SettingsPane() {
  const s = useStore((x) => x.settings), mode = useStore((x) => x.sceneMode), signedIn = useStore((x) => x.session === 'open');
  const signal = useStore((x) => x.sceneLoading);
  const q = s.quality ?? getScene()?.getQuality() ?? 'medium';
  return (
    <>
      <div className="field"><span className="label" id="v-l">Table view</span>
        <div className="seg" role="radiogroup" aria-labelledby="v-l">{(['2d', '3d'] as const).map((x) => <button type="button" key={x} role="radio" aria-checked={x === (signal ?? mode)} onClick={() => void switchView(x)}>{x.toUpperCase()}</button>)}</div></div>
      <div className="field"><span className="label" id="q-l">Picture quality</span>
        <div className="seg" role="radiogroup" aria-labelledby="q-l">{QUALITIES.map((x) => <button type="button" key={x} role="radio" aria-checked={x === q} disabled={mode === '2d'} onClick={() => { getScene()?.setQuality(x); changeSettings({ quality: x }); }}>{x[0]!.toUpperCase() + x.slice(1)}</button>)}</div></div>
      <div className="field"><label htmlFor="vol">Volume</label>
        <input id="vol" type="range" className="slider" min={0} max={100} value={Math.round(s.volume * 100)} style={{ '--v': `${s.volume * 100}%` } as React.CSSProperties} onChange={(e) => changeSettings({ volume: Number(e.target.value) / 100, muted: false })} /></div>
      <Toggle label="Sound" checked={!s.muted} onChange={(v) => changeSettings({ muted: !v })} />
      <Toggle label="Room ambience" checked={s.ambience} onChange={(ambience) => changeSettings({ ambience })} />
      <section className="pane keys"><h3>Keys</h3><dl><dt><kbd>F</kbd></dt><dd>Fold</dd><dt><kbd>C</kbd></dt><dd>Check or call</dd><dt><kbd>R</kbd></dt><dd>Raise, again to confirm</dd><dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Change the raise</dd><dt><kbd>Space</kbd></dt><dd>Peek at your cards</dd></dl></section>
      {signedIn && <div className="row end"><Btn tone="quiet" onClick={lock}>Lock account</Btn></div>}
    </>
  );
}
