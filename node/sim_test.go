package node

import (
	"errors"
	"math/rand/v2"
	"testing"

	"github.com/sandisamp/blockchain-tut/chain"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/engine"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

const coin = chain.Coin

// sim is a node without networking, driven by a fake clock.
type sim struct {
	t        *testing.T
	dir      string
	gen      *chain.Genesis
	c        *chain.Chain
	d        *Dealer
	proposer *crypto.Key
	dkey     *crypto.Key
	bots     *Bots
	rooms    *rooms
	now      uint64
	dealing  bool
	onBlock  func(*types.Block)
	rng      *rand.Rand
}

func tkey(n byte) *crypto.Key { return crypto.KeyFromSeed([32]byte{n, 7}) }

func newSim(t *testing.T, seed uint64) *sim {
	s := &sim{t: t, dir: t.TempDir(), proposer: tkey(200), dkey: tkey(201), now: 1_700_000_000_000, dealing: true,
		rng: rand.New(rand.NewPCG(seed, 5))}
	var accts []chain.GenesisAccount
	for i := byte(1); i <= 6; i++ {
		accts = append(accts, chain.GenesisAccount{Address: tkey(i).Addr, Amount: 100_000 * coin})
	}
	s.gen = chain.NewGenesis("sim", s.now, s.proposer.Pub, s.dkey.Pub, accts)
	s.gen.OwnerKey, s.gen.Bots = tkey(210).Pub, botAccounts(botKeys([32]byte{3}))
	s.open(4)
	s.must(tkey(211), claimFor("sim", tkey(210), tkey(211)))
	s.step(1000)
	t.Cleanup(func() { s.c.Close() })
	return s
}

func claimFor(chainID string, claimKey, who *crypto.Key) *types.ClaimOwner {
	return &types.ClaimOwner{Proof: claimKey.Sign(crypto.OwnerClaimHash(chainID, who.Addr))}
}

func (s *sim) open(bots int) {
	s.t.Helper()
	var err error
	if s.rooms, err = openRooms(s.dir, s.gen.Hash()); err != nil {
		s.t.Fatal(err)
	}
	c, err := chain.OpenJournal(s.dir, s.gen, s.rooms.record)
	if err != nil {
		s.t.Fatal(err)
	}
	s.c = c
	s.d = NewDealer(s.dkey, [32]byte{9}, s.gen.Hash())
	s.bots = newBots(c, s.d, botKeys([32]byte{3}), bots, s.rng)
}

func (s *sim) step(ms uint64) {
	s.t.Helper()
	s.now += ms
	if s.dealing {
		s.d.Step(s.c, s.now, func(*poker.Table) bool { return true }, func() uint64 { return 700 + s.rng.Uint64N(500) })
	}
	if s.now >= s.c.NextBlockAt() {
		b, err := s.c.Produce(s.proposer, s.now)
		if err != nil {
			s.t.Fatal(err)
		}
		if s.onBlock != nil {
			s.onBlock(b)
		}
	}
}

func (s *sim) must(k *crypto.Key, p types.Payload) {
	s.t.Helper()
	if _, err := s.c.SubmitWith(k, p, s.now); err != nil {
		s.t.Fatalf("%s: %v", p.Type(), err)
	}
}

func (s *sim) fails(k *crypto.Key, p types.Payload) {
	s.t.Helper()
	if _, err := s.c.SubmitWith(k, p, s.now); err == nil {
		s.t.Fatalf("%s accepted", p.Type())
	}
}

// until steps the clock until cond holds.
func (s *sim) until(what string, cond func(*poker.Table) bool, table uint64) *poker.Table {
	s.t.Helper()
	for range 20_000 {
		if t := s.c.Table(table); cond(t) {
			return t
		}
		s.step(50)
	}
	s.t.Fatalf("never happened: %s", what)
	return nil
}

func (s *sim) seat(table uint64, buyIn uint64, keys ...byte) {
	s.t.Helper()
	for i, k := range keys {
		s.must(tkey(k), &types.JoinTable{Table: table, Seat: uint8(i), BuyIn: buyIn})
	}
}

func betting(t *poker.Table) bool { return t.Hand.Live() && t.Hand.E.Phase == engine.PhaseBetting }
func phase(p engine.Phase) func(*poker.Table) bool {
	return func(t *poker.Table) bool { return t.Hand != nil && t.Hand.E.Phase == p }
}

func (s *sim) keyAt(t *poker.Table, seat int) *crypto.Key {
	for i := byte(1); i <= 6; i++ {
		if tkey(i).Addr == t.Seats[seat].Addr {
			return tkey(i)
		}
	}
	s.t.Fatal("unknown seat owner")
	return nil
}

// act lets the player whose turn it is do something.
func (s *sim) act(t *poker.Table, kind engine.ActionKind, amount uint64) {
	s.t.Helper()
	s.must(s.keyAt(t, t.Hand.E.ToAct), &types.Action{Table: t.ID, Hand: t.Hand.No, Seq: t.Hand.Seq, Kind: uint8(kind), Amount: amount})
	s.step(150)
}

func (s *sim) passive(t *poker.Table) {
	s.t.Helper()
	if t.Hand.E.LegalActions(t.Hand.E.ToAct).CanCheck {
		s.act(t, engine.Check, 0)
	} else {
		s.act(t, engine.Call, 0)
	}
}

func (s *sim) escrow(k byte) uint64 { a, _, _ := s.c.Account(tkey(k).Addr); return a.Escrow }
func (s *sim) wallet(k byte) uint64 { a, _, _ := s.c.Account(tkey(k).Addr); return a.Balance }

func TestTimeoutSitsOutThenRemoves(t *testing.T) {
	s := newSim(t, 1)
	s.seat(1, 2000*coin, 1, 2, 3)
	tb := s.until("betting", betting, 1)
	first := tb.Hand.E.ToAct
	deadline := tb.Hand.DeadlineMs
	tb = s.until("turn passes", func(t *poker.Table) bool { return t.Hand.E.ToAct != first }, 1)
	if clock := s.c.Info().Tip.ClockMs; clock < deadline || clock > deadline+300 {
		t.Fatalf("timed out at %d, deadline %d", clock, deadline)
	}
	k := tb.Hand.Index(first)
	if !tb.Hand.E.Players[k].Folded || !tb.Seats[first].SittingOut {
		t.Fatal("timeout facing a bet must fold and sit out")
	}
	// The other two check down; a timeout with a free check must not fold.
	for range 100 {
		tb = s.c.Table(1)
		if tb.Hand.E.Phase == engine.PhaseBetting {
			if tb.Hand.E.Street == engine.River {
				break
			}
			s.passive(tb)
		}
		s.step(50)
	}
	seat := tb.Hand.E.ToAct
	seq := tb.Hand.Seq
	tb = s.until("free check timeout", func(t *poker.Table) bool { return t.Hand.Seq != seq }, 1)
	if tb.Hand.E.Players[tb.Hand.Index(seat)].Folded || !tb.Seats[seat].SittingOut {
		t.Fatal("free check timeout")
	}
	owner := s.keyAt(tb, first)
	s.until("removed", func(t *poker.Table) bool { return t.Seats[first] == nil }, 1)
	if a, _, _ := s.c.Account(owner.Addr); a.Escrow != 0 {
		t.Fatal("not paid out on removal")
	}
	if err := s.c.Verify(); err != nil {
		t.Fatal(err)
	}
}

func TestDealerFailureRefunds(t *testing.T) {
	s := newSim(t, 2)
	s.seat(1, 2000*coin, 1, 2, 3)
	tb := s.until("betting", betting, 1)
	s.act(tb, engine.Raise, 500*coin)
	s.dealing = false
	for range 2 {
		s.act(s.c.Table(1), engine.Call, 0)
	}
	if tb = s.c.Table(1); tb.Hand.E.Phase != engine.PhaseAwaitBoard {
		t.Fatal("expected to wait for the flop")
	}
	s.must(s.keyAt(tb, 1), &types.LeaveTable{Table: 1}) // paid out by the refund
	start := s.c.Info().Tip.ClockMs
	tb = s.until("void", phase(engine.PhaseComplete), 1)
	if d := s.c.Info().Tip.ClockMs - start; d < 29_000 || d > 31_000 || !tb.Hand.Voided {
		t.Fatal("voided after", d)
	}
	for _, i := range []int{0, 2} {
		if tb.Seats[i].Stack != 2000*coin {
			t.Fatal("not refunded")
		}
	}
	if tb.Seats[1] != nil || s.wallet(2) != 100_000*coin {
		t.Fatal("leaving player not refunded")
	}
	s.dealing = true
	s.until("next hand", func(t *poker.Table) bool { return t.HandNo == 2 && betting(t) }, 1)
}

func TestBadRevealsRejected(t *testing.T) {
	s := newSim(t, 3)
	s.seat(3, 5000*coin, 1, 2)
	s.until("betting", betting, 3)
	s.dealing = false
	for range 2 {
		s.passive(s.c.Table(3))
	}
	tb := s.c.Table(3)
	good := s.d.payload(tb, 0).(*types.DealBoard)
	bad := func(f func(*types.DealBoard)) *types.DealBoard {
		c := *good
		c.Cards = append([]types.CardReveal{}, good.Cards...)
		f(&c)
		return &c
	}
	s.fails(s.dkey, bad(func(p *types.DealBoard) { p.Cards[0].Card = (p.Cards[0].Card + 1) % 52 }))
	s.fails(s.dkey, bad(func(p *types.DealBoard) { p.Cards[2].Salt[0] ^= 1 }))
	s.fails(s.dkey, bad(func(p *types.DealBoard) { p.Cards[0], p.Cards[1] = p.Cards[1], p.Cards[0] }))
	s.fails(s.dkey, bad(func(p *types.DealBoard) { p.Cards = p.Cards[:2] }))
	s.fails(s.dkey, bad(func(p *types.DealBoard) { p.Hand++ }))
	s.fails(tkey(1), good)
	s.must(s.dkey, good)
	s.fails(s.dkey, good) // already dealt
	s.step(150)

	// Validity also holds against a dealer that commits to nonsense: card 60, then duplicates.
	for hand, cards := range [][3]uint8{{60, 1, 2}, {5, 5, 6}} {
		tb = s.c.Table(3)
		if tb.Hand.Live() {
			s.act(tb, engine.Fold, 0)
		}
		s.until("gap", func(t *poker.Table) bool { return t.NextHandMs > 0 && s.c.ClockAt(s.now) >= t.NextHandMs }, 3)
		no := s.c.Table(3).HandNo + 1
		cm := make([]crypto.Hash, 9)
		p := &types.DealBoard{Table: 3, Hand: no}
		for i, c := range cards {
			cm[4+i] = crypto.CardCommitment(3, no, uint8(4+i), c, [32]byte{})
			p.Cards = append(p.Cards, types.CardReveal{Card: c})
		}
		s.fails(s.dkey, &types.DealStart{Table: 3, Hand: no, Commitments: cm[:8]})
		s.must(s.dkey, &types.DealStart{Table: 3, Hand: no, Commitments: cm})
		s.step(150)
		for range 2 {
			s.passive(s.c.Table(3))
		}
		if s.c.Table(3).Hand.E.Phase != engine.PhaseAwaitBoard {
			t.Fatal("setup", hand)
		}
		s.fails(s.dkey, p)
		s.until("void", phase(engine.PhaseComplete), 3)
	}
}

func TestLeaving(t *testing.T) {
	s := newSim(t, 4)
	s.seat(1, 2000*coin, 1, 2, 3)
	tb := s.until("betting", betting, 1)
	turn := tb.Hand.E.ToAct
	other := (turn + 1) % 3
	// Not their turn: stays in until the turn comes, then folds at once.
	s.must(s.keyAt(tb, other), &types.LeaveTable{Table: 1})
	s.fails(s.keyAt(tb, other), &types.TopUp{Table: 1, Amount: coin})
	s.step(150)
	if tb = s.c.Table(1); tb.Hand.E.Players[other].Folded || !tb.Seats[other].Leaving {
		t.Fatal("folded too early")
	}
	s.act(tb, engine.Raise, 100*coin)
	if tb = s.c.Table(1); !tb.Hand.E.Players[other].Folded || tb.Hand.E.ToAct != (turn+2)%3 {
		t.Fatal("leaving player was not folded on their turn")
	}
	// On their turn: folds immediately, which ends the hand and pays both leavers.
	s.must(s.keyAt(tb, tb.Hand.E.ToAct), &types.LeaveTable{Table: 1})
	s.step(150)
	if tb = s.c.Table(1); tb.Hand.Live() || tb.Seated() != 1 || tb.Seats[turn].Stack <= 2000*coin {
		t.Fatal("hand should be over")
	}
	// Alone and between hands: immediate payout.
	s.must(s.keyAt(tb, turn), &types.LeaveTable{Table: 1})
	s.step(150)
	if s.wallet(1)+s.wallet(2)+s.wallet(3) != 300_000*coin {
		t.Fatal("chips lost")
	}
}

func TestAllInLeaverIsNotFolded(t *testing.T) {
	s := newSim(t, 5)
	s.seat(3, 2000*coin, 1, 2)
	tb := s.until("betting", betting, 3)
	shover := tb.Hand.E.ToAct
	s.act(tb, engine.Raise, 2000*coin)
	s.must(s.keyAt(tb, shover), &types.LeaveTable{Table: 3})
	s.step(150)
	s.act(s.c.Table(3), engine.Call, 0)
	tb = s.until("showdown done", phase(engine.PhaseComplete), 3)
	if len(tb.Hand.Shown) != 2 || tb.Hand.E.Players[shover].Folded || tb.Seats[shover] != nil {
		t.Fatal("all-in leaver must be shown down, then paid out")
	}
	if s.wallet(1)+s.escrow(1)+s.wallet(2)+s.escrow(2) != 200_000*coin {
		t.Fatal("chips lost")
	}
}

func TestBustedRebuy(t *testing.T) {
	s := newSim(t, 6)
	s.seat(3, 2000*coin, 1, 2)
	var loser int
	for {
		tb := s.until("betting", betting, 3)
		s.act(tb, engine.Raise, tb.Hand.E.LegalActions(tb.Hand.E.ToAct).MaxRaiseTo)
		s.act(s.c.Table(3), engine.Call, 0)
		tb = s.until("complete", phase(engine.PhaseComplete), 3)
		if tb.Seats[0].Stack == 0 || tb.Seats[1].Stack == 0 {
			if tb.Seats[1].Stack == 0 {
				loser = 1
			}
			break
		}
	}
	tb := s.c.Table(3)
	if !tb.Seats[loser].SittingOut || tb.NextHandMs != 0 {
		t.Fatal("busted player must sit out")
	}
	k := s.keyAt(tb, loser)
	s.fails(k, &types.SetSitOut{Table: 3})
	s.fails(k, &types.TopUp{Table: 3, Amount: 10_001 * coin})
	s.must(k, &types.TopUp{Table: 3, Amount: 3000 * coin})
	s.until("dealt in again", betting, 3)
	s.fails(k, &types.TopUp{Table: 3, Amount: coin})
}

func TestEmptyTableDeleted(t *testing.T) {
	s := newSim(t, 7)
	s.must(tkey(1), &types.CreateTable{Name: "Gone", SmallBlind: 1, BigBlind: 2, MaxSeats: 2, MinBuyIn: 10, MaxBuyIn: 100, TurnMs: 5000})
	s.step(150)
	if s.c.Table(4) == nil {
		t.Fatal("no table")
	}
	for i := 0; i < 700 && s.c.Table(4) != nil; i++ {
		s.step(1000)
	}
	if a, _, _ := s.c.Account(tkey(1).Addr); s.c.Table(4) != nil || a.Tables != 0 || len(s.c.Tables()) != 3 {
		t.Fatal("empty table not cleaned up")
	}
	if err := s.c.Verify(); err != nil {
		t.Fatal(err)
	}
}

// The big one: bots and erratic humans on several tables, with dealer outages, restarts in
// mid-hand and a follower that re-executes everything.
func TestSimulation(t *testing.T) {
	steps := 24_000 // 20 minutes of chain time
	if testing.Short() {
		steps = 6000
	}
	s := newSim(t, 8)
	f, err := chain.Open(t.TempDir(), s.gen)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	for h := uint64(1); h <= s.c.Info().Tip.Height; h++ { // the owner's claim
		raw, err := s.c.RawBlock(h)
		if err := errors.Join(err, f.Import(raw, s.now)); err != nil {
			t.Fatal(err)
		}
	}
	var txs int
	var maxTables int
	s.onBlock = func(b *types.Block) {
		txs += len(b.Txs)
		if err := f.Import(b.Encode(), s.now); err != nil {
			t.Fatal(err)
		}
	}
	r := s.rng
	human := func(k *crypto.Key) {
		tables := s.c.Tables()
		maxTables = max(maxTables, len(tables))
		tb := tables[r.IntN(len(tables))]
		seat := tb.SeatOf(k.Addr)
		var p types.Payload
		switch x := r.IntN(100); {
		case x == 0:
			p = &types.LeaveTable{Table: tb.ID}
		case x == 1:
			p = &types.SetSitOut{Table: tb.ID, Out: r.IntN(3) == 0}
		case x == 2:
			p = &types.TopUp{Table: tb.ID, Amount: r.Uint64N(tb.MaxBuyIn)}
		case x == 3:
			p = &types.Transfer{To: tkey(byte(1 + r.IntN(6))).Addr, Amount: r.Uint64N(200 * coin)}
		case x == 4 && r.IntN(20) == 0:
			p = &types.CreateTable{Name: "Sim", SmallBlind: 3, BigBlind: 7, MaxSeats: uint8(2 + r.IntN(5)), MinBuyIn: 14, MaxBuyIn: 1001, TurnMs: 5000}
		case x < 8 && seat < 0:
			p = &types.JoinTable{Table: tb.ID, Seat: 255, BuyIn: tb.MinBuyIn + r.Uint64N(tb.MaxBuyIn-tb.MinBuyIn+1)}
		case x < 90 && seat >= 0 && betting(tb) && tb.Hand.E.ToAct == seat:
			a := &types.Action{Table: tb.ID, Hand: tb.Hand.No, Seq: tb.Hand.Seq, Kind: uint8(r.IntN(4))}
			if l := tb.Hand.E.LegalActions(seat); a.Kind == 3 && l.CanRaise {
				a.Amount = l.MinRaiseTo + r.Uint64N(l.MaxRaiseTo-l.MinRaiseTo+1)
			}
			p = a
		default:
			return
		}
		_, _ = s.c.SubmitWith(k, p, s.now) // many are invalid on purpose
	}
	for i := range steps {
		if i%6000 == 3000 { // dealer outage of 40 s
			s.dealing = false
		} else if i%6000 == 3800 {
			s.dealing = true
		}
		if i%5000 == 4999 { // restart, usually in the middle of a hand
			root := s.c.Info().Tip.StateRoot
			s.c.Close()
			s.open(4)
			if s.c.Info().Tip.StateRoot != root {
				t.Fatal("restart changed the state root")
			}
		}
		s.bots.Step(s.now)
		human(tkey(byte(1 + r.IntN(6))))
		s.step(50)
		if i%1000 == 0 {
			if err := s.c.Verify(); err != nil {
				t.Fatal(err)
			}
		}
	}
	a, b := s.c.Info().Tip, f.Info().Tip
	if a.Hash != b.Hash || a.StateRoot != b.StateRoot || f.Verify() != nil {
		t.Fatal("follower diverged")
	}
	var hands, voided uint64
	for _, tb := range s.c.Tables() {
		hands += tb.HandNo
		if tb.Hand != nil && tb.Hand.Voided {
			voided++
		}
	}
	t.Logf("height %d, %d txs, %d hands, up to %d tables", a.Height, txs, hands, maxTables)
	if hands < uint64(steps/600) {
		t.Fatal("too few hands were played:", hands)
	}
}

func TestDeck(t *testing.T) {
	d := NewDealer(tkey(1), [32]byte{1}, crypto.Hash{2})
	var first [52]int
	const n = 5200
	for h := uint64(0); h < n; h++ {
		deck := d.deck(1, h)
		var seen [52]bool
		for _, c := range deck {
			if seen[c] {
				t.Fatal("duplicate card")
			}
			seen[c] = true
		}
		first[deck[0]]++
	}
	var chi float64 // 51 degrees of freedom; 99.99% quantile is about 94
	for _, c := range first {
		chi += float64((c-n/52)*(c-n/52)) / (n / 52)
	}
	if chi > 94 {
		t.Fatal("first card is not uniform", chi)
	}
	if d.deck(1, 1) != NewDealer(tkey(9), [32]byte{1}, crypto.Hash{2}).deck(1, 1) || d.deck(1, 1) == d.deck(2, 1) ||
		d.deck(1, 1) == NewDealer(tkey(1), [32]byte{1}, crypto.Hash{3}).deck(1, 1) {
		t.Fatal("deck derivation")
	}
	tb := &poker.Table{ID: 1, Hand: &poker.Hand{No: 5, Addrs: []crypto.Address{tkey(2).Addr}, E: &engine.Hand{Players: []engine.Player{{Seat: 3}}}}}
	if _, _, _, ok := d.Hole(tb, tkey(3).Addr); ok {
		t.Fatal("hole cards given to a stranger")
	}
	if seat, _, _, ok := d.Hole(tb, tkey(2).Addr); !ok || seat != 3 {
		t.Fatal("owner refused")
	}
}
