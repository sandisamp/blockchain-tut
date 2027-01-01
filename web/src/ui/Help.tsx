import { useMemo } from 'react';
import { MiniCard } from './common';
import { describeHand } from './cards';
import { HANDS, odds, percent } from './odds';
import { handPlayer, myHole, useMySeat, useStore } from './store';

export function HelpPane() {
  const t = useStore((s) => s.table), hole = useStore(myHole), me = useMySeat();
  const h = t?.hand, mine = handPlayer(t, me);
  const live = !!h && !!hole && !!mine && !mine.folded && h.phase !== 'complete';
  const opponents = live ? h.players.filter((p) => !p.folded && p.seat !== mine.seat).length : 0;
  const key = live && opponents > 0 ? [hole.cards, h.board, opponents].join('|') : '';
  const o = useMemo(() => (key ? odds(hole!.cards, h!.board, opponents) : null), [key]);
  const now = live && h.board.length >= 3 ? describeHand(hole.cards, h.board) : null;
  return (
    <>
      <section className="odds" aria-label="Your chances">
        {o && live ? (
          <>
            <div className="odds-cards"><span>{hole.cards.map((c) => <MiniCard key={c} card={c} />)}</span><b>{now ?? describeHand(hole.cards, [])}</b></div>
            <dl className="stats odds-stats">
              <div><dt>Win</dt><dd className="num">{percent(o.win)}</dd></div>
              <div><dt>Split</dt><dd className="num">{percent(o.tie)}</dd></div>
              <div><dt>Lose</dt><dd className="num">{percent(o.lose)}</dd></div>
            </dl>
            <p className="dimmer small">Against {opponents} {opponents === 1 ? 'opponent' : 'opponents'} with unknown cards, if everyone stays to the end. Estimated in your browser from your cards and the board only.</p>
          </>
        ) : <p className="dimmer">{mine?.folded && h?.phase !== 'complete' ? 'You folded this hand. Your chances come back with the next one.' : 'Your chances of winning show here while you are in a hand.'}</p>}
      </section>
      <section className="pane"><h3>Hands, best to worst</h3>
        {o && <p className="dimmer small">The percentage is how often you finish with that hand.</p>}
        <ol className="ranks">{HANDS.map((x) => (
          <li key={x.cat}>
            <div><b>{x.name}</b><small>{x.what}</small></div>
            {o && <span className="num" aria-label={`You finish with this ${percent(o.makes[x.cat]!)} of the time`}>{percent(o.makes[x.cat]!)}</span>}
            <span className="ranks-cards">{x.cards.map((c) => <MiniCard key={c} card={c} />)}</span>
          </li>))}</ol>
        <p className="dimmer small">Your best five of seven cards count. If two players have the same kind of hand, the higher cards win. Suits never break a tie.</p>
      </section>
    </>
  );
}
