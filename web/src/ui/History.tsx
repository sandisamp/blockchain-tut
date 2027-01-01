import { useEffect, useMemo, useRef, useState } from 'react';
import { Btn, MiniCard } from './common';
import { chips, clean } from './format';
import { roomHistory, roomList } from './game';
import type { LogLine } from './handLog';
import { roomSections, roomText, type RoomPage, type RoomSummary } from './roomLog';
import { toast, useStore } from './store';

const n = (x: number) => x.toLocaleString('en');
const day = (ms: number) => new Date(ms).toLocaleString('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const Lines = ({ lines }: { lines: LogLine[] }) => <>{lines.map((x, i) => <p key={i} className={`${x.strong ? 'strong' : ''} ${x.cards && !x.text.includes(' ') ? 'street' : ''}`}>{x.text}{x.cards && <span className="best">{x.cards.map((c) => <MiniCard key={c} card={c} />)}</span>}</p>)}</>;

export function History() {
  const table = useStore((s) => s.table), here = useStore((s) => s.tableId !== null);
  const [tab, setTab] = useState<'here' | 'private'>(here && !table?.room ? 'here' : 'private');
  const [open, setOpen] = useState<{ id: number; name: string } | null>(table?.room ? { id: table.id, name: table.name } : null);
  return (
    <>
      {here && !table?.room && <div className="seg" role="tablist">{(['here', 'private'] as const).map((x) => <button type="button" key={x} role="tab" aria-selected={tab === x} onClick={() => setTab(x)}>{x === 'here' ? 'This table' : 'Private games'}</button>)}</div>}
      {tab === 'here' && here && !table?.room ? <ThisTable /> : open ? <Game key={open.id} {...open} back={() => setOpen(null)} /> : <Games pick={setOpen} />}
    </>
  );
}

function ThisTable() {
  const log = useStore((s) => s.log);
  if (!log.length) return <p className="empty">Hands you watch or play show up here.</p>;
  return <div className="hands">{log.map((l) => <section className="hand" key={`${l.tableId}:${l.handNo}`}><h3 className="num">Hand {n(l.handNo)}</h3><Lines lines={l.lines} /></section>)}</div>;
}

function Games({ pick }: { pick(g: { id: number; name: string }): void }) {
  const authed = useStore((s) => s.authed);
  const [list, setList] = useState<RoomSummary[] | null>(null); const [failed, setFailed] = useState(false);
  useEffect(() => { if (authed) roomList().then(setList).catch(() => setFailed(true)); }, [authed]);
  if (!list) return <p className="empty">{failed ? 'The node did not answer. Close this panel and try again.' : 'Loading your private games'}</p>;
  if (!list.length) return <p className="empty">Private games you open or play in are kept here, each with its whole history.</p>;
  return <ul className="games">{list.map((g) => (
    <li key={g.id}><button type="button" onClick={() => pick({ id: g.id, name: g.name })}>
      <b>{clean(g.name, 32) || `Table ${g.id}`}{g.open && <span className="badge">Open</span>}</b>
      <span className="num">{chips(g.smallBlind)} / {chips(g.bigBlind)}, {n(g.hands)} {g.hands === 1 ? 'hand' : 'hands'}</span>
      <span className="num">{day(g.startedMs)}</span>
    </button></li>))}</ul>;
}

function Game({ id, name, back }: { id: number; name: string; back(): void }) {
  const [page, setPage] = useState<RoomPage | null>(null);
  const [state, setState] = useState<'ok' | 'denied' | 'failed'>('ok'); const [busy, setBusy] = useState(false);
  const cur = useRef<RoomPage | null>(null), running = useRef(false), again = useRef(false), alive = useRef(true);
  const put = (p: RoomPage) => { cur.current = p; if (alive.current) setPage(p); };
  const beat = useStore((s) => (s.table?.id === id ? `${s.table.hand?.handNo}:${s.table.hand?.seq}:${s.table.seats.map((x) => `${x?.address}${x?.stack}${x?.sittingOut}`).join()}` : ''));
  const authed = useStore((s) => s.authed);

  // Fetches whatever is new since the last line I have.
  async function latest(): Promise<void> {
    if (running.current) { again.current = true; return; }
    running.current = true;
    try {
      do {
        again.current = false;
        const have = cur.current;
        const got = await roomHistory(id, have ? { after: have.from + have.lines.length } : {});
        if (!got) { setState('denied'); return; }
        put(have ? { from: have.from, total: got.total, lines: [...have.lines, ...got.lines] } : got);
        if (cur.current!.from + cur.current!.lines.length < got.total) again.current = true;
      } while (again.current && alive.current);
      setState('ok');
    } catch { if (!cur.current) setState('failed'); } finally { running.current = false; }
  }
  async function earlier(): Promise<void> {
    const have = cur.current!;
    const got = await roomHistory(id, { before: have.from });
    if (!got) throw new Error('denied');
    const now = cur.current!; // new lines may have arrived at the end meanwhile
    put({ ...now, from: got.from, lines: [...got.lines, ...now.lines] });
  }
  const run = (f: () => Promise<void>) => { setBusy(true); f().catch(() => toast('The node did not send the history. Try again.', 'bad')).finally(() => { if (alive.current) setBusy(false); }); };
  const save = async () => {
    while (cur.current!.from > 0) await earlier();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([roomText(clean(name, 32), cur.current!.lines)], { type: 'text/plain' }));
    a.download = `${clean(name, 32).replace(/[^\w-]+/g, '_') || 'room'}-${id}.txt`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { void latest(); }, [beat, authed]);

  const sections = useMemo(() => roomSections(page?.lines ?? []).reverse(), [page]);
  return (
    <>
      <div className="game-head"><Btn tone="quiet" onClick={back}>All private games</Btn>{page && <Btn busy={busy} onClick={() => run(save)}>Save as text</Btn>}</div>
      <h3 className="game-name">{clean(name, 32) || `Table ${id}`}</h3>
      {state === 'denied' ? <p className="empty">Only people who played here, or who have the room password open in this tab, can read this history.</p>
        : !page ? <p className="empty">{state === 'failed' ? 'The node did not answer. Close this panel and try again.' : 'Loading the history'}</p>
          : <div className="hands">{sections.map((s) => <section className="hand" key={s.key}><h3 className="num">{s.hand ? `Hand ${n(s.hand)}` : 'Between hands'}<time>{day(s.timeMs)}</time></h3><Lines lines={s.lines} /></section>)}
            {page.from > 0 && <Btn busy={busy} onClick={() => run(earlier)}>Load earlier hands</Btn>}</div>}
    </>
  );
}
