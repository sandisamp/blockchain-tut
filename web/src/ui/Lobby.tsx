import type { TableSummary } from '../types';
import { Btn, IconBtn } from './common';
import { I } from './icons';
import { big, chips, clean, short } from './format';
import { bestTable, enterTable, openBuyIn, quickSeat } from './game';
import { set, useStore } from './store';

export function Lobby() {
  const tables = useStore((s) => s.tables);
  const mine = useStore((s) => s.mySeats);
  const balance = big(useStore((s) => s.account?.balance));
  const status = useStore((s) => s.status);
  const conn = useStore((s) => s.conn);
  const rows = [...(tables ?? [])].sort((a, b) => Number(mine.includes(b.id)) - Number(mine.includes(a.id)) || Math.min(b.seated, 1) - Math.min(a.seated, 1) || Number(big(a.bigBlind) - big(b.bigBlind)) || a.id - b.id);
  return (
    <main className="lobby">
      <header className="lobby-head">
        <h1>Tables</h1>
        <div className="row">
          <Btn tone="brass" onClick={() => void quickSeat()} disabled={!tables || !bestTable(tables, balance)}>Quick seat</Btn>
          <Btn onClick={() => set({ dialog: { kind: 'createTable' } })}>Open a table</Btn>
        </div>
      </header>
      <div className="table-list" role="list" aria-busy={!tables}>
        {!tables && [0, 1, 2].map((i) => <div key={i} className="trow ghost" />)}
        {tables?.length === 0 && <p className="empty">No tables yet. Open the first one.</p>}
        {rows.map((t) => <Row key={t.id} t={t} mine={mine.includes(t.id)} balance={balance} />)}
      </div>
      <footer className="ticker">
        <button type="button" onClick={() => set({ drawer: 'explorer' })}>
          <span className={`pulse ${conn}`} key={status?.height} aria-hidden="true" />
          {conn === 'open' ? <>Block <b className="num">{status ? status.height.toLocaleString('en') : '–'}</b></> : 'Reaching the node'}
        </button>
        {status && <span>Supply <b className="num">{short(status.supply)}</b></span>}
      </footer>
    </main>
  );
}

function Row({ t, mine, balance }: { t: TableSummary; mine: boolean; balance: bigint }) {
  const full = t.seated >= t.maxSeats;
  const name = clean(t.name, 32) || `Table ${t.id}`;
  return (
    <div className={`trow ${mine ? 'mine' : ''}`} role="listitem">
      <button type="button" className="trow-main" onClick={() => enterTable(t.id)} aria-label={`Watch ${name}, blinds ${chips(t.smallBlind)} and ${chips(t.bigBlind)}, ${t.seated} of ${t.maxSeats} seated`}>
        <span className="tname">{t.room && <span className="lock" title="Private room"><I.lock /><span className="sr">Private. </span></span>}{name}</span>
        <span className="tstakes num">{chips(t.smallBlind)} / {chips(t.bigBlind)}</span>
        <span className="tbuy num">{chips(t.minBuyIn)} – {chips(t.maxBuyIn)}<small>buy-in</small></span>
        <span className="pips" aria-hidden="true">{Array.from({ length: Math.min(t.maxSeats, 10) }, (_, i) => <i key={i} className={i < t.seated ? 'on' : ''} />)}</span>
      </button>
      {!mine && !full && <IconBtn label={`Watch ${name}`} className="watch" onClick={() => enterTable(t.id)}><I.eye /></IconBtn>}
      {mine
        ? <Btn tone="brass" onClick={() => enterTable(t.id)}>Return</Btn>
        : full ? <Btn onClick={() => enterTable(t.id)}>Watch</Btn>
          : <Btn onClick={() => openBuyIn(t, -1)} disabled={big(t.minBuyIn) > balance} title={big(t.minBuyIn) > balance ? 'Your balance is below the minimum buy-in' : undefined}>Join</Btn>}
    </div>
  );
}
