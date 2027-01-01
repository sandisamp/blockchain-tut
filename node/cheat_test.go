package node

import (
	"strings"
	"testing"

	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/engine"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

// foldOut plays the current hand to its end with everybody folding when they can.
func (s *sim) foldOut(table uint64) {
	s.t.Helper()
	for s.c.Table(table).Hand.Live() {
		if tb := s.c.Table(table); betting(tb) {
			s.act(tb, engine.Fold, 0)
		} else {
			s.step(50)
		}
	}
}

func next(no uint64) func(*poker.Table) bool {
	return func(t *poker.Table) bool { return t.HandNo > no && betting(t) }
}

func TestMissedBlindsArePosted(t *testing.T) {
	s := newSim(t, 41)
	s.seat(1, 2000*coin, 1, 2, 3, 4)
	tb := s.until("first hand", betting, 1)
	for k := range tb.Hand.Last {
		if tb.Hand.Last[k].Kind == "post" {
			t.Fatal("nobody owes anything in the first hand")
		}
	}
	// The next big blind sits out for that hand and comes straight back.
	bb := (tb.Hand.E.BBSeat + 1) % 4
	dodger := s.keyAt(tb, bb)
	s.foldOut(1)
	s.step(2000)
	s.must(dodger, &types.SetSitOut{Table: 1, Out: true})
	// Back before the seat is freed, but after the deal.
	tb = s.until("hand without the dodger", next(1), 1)
	if tb.Hand.Index(bb) >= 0 {
		t.Fatal("still dealt in")
	}
	s.must(dodger, &types.SetSitOut{Table: 1})
	s.step(150)
	s.foldOut(1)
	tb = s.until("dodger is back", next(2), 1)
	k := tb.Hand.Index(bb)
	if k < 0 || tb.Hand.E.Players[k].Committed != tb.BigBlind {
		t.Fatal("came back without paying the missed big blind")
	}
	s.foldOut(1)
	tb = s.until("one hand later", next(3), 1)
	for _, l := range tb.Hand.Last {
		if l.Kind == "post" {
			t.Fatal("paid twice")
		}
	}
}

func TestWinningsStayOnTheTable(t *testing.T) {
	s := newSim(t, 42)
	s.seat(3, 4000*coin, 1, 2)
	tb := s.until("betting", betting, 3)
	s.act(tb, engine.Raise, 1000*coin)
	tb = s.c.Table(3)
	s.act(tb, engine.Fold, 0)
	tb = s.c.Table(3)
	w := tb.Hand.E.Payouts[0].Seat
	k, stack := s.keyAt(tb, w), tb.Seats[w].Stack
	s.must(k, &types.LeaveTable{Table: 3})
	s.fails(k, &types.JoinTable{Table: 3, Seat: uint8(w), BuyIn: 2000 * coin})
	s.must(k, &types.JoinTable{Table: 3, Seat: uint8(w), BuyIn: stack})
	// Leaving again without a hand does not wipe the record.
	s.must(k, &types.LeaveTable{Table: 3})
	s.fails(k, &types.JoinTable{Table: 3, Seat: uint8(w), BuyIn: 2000 * coin})
	for range poker.ReturnMs/5000 + 2 {
		s.step(5000)
	}
	s.must(k, &types.JoinTable{Table: 3, Seat: uint8(w), BuyIn: 2000 * coin})
}

func TestTogglingDoesNotHoldASeat(t *testing.T) {
	s := newSim(t, 43)
	s.seat(3, 2000*coin, 1)
	for i := 0; i < 10 && s.escrow(1) > 0; i++ {
		_, _ = s.c.SubmitWith(tkey(1), &types.SetSitOut{Table: 3, Out: i%2 == 0}, s.now)
		s.step(2500)
	}
	if s.escrow(1) != 0 {
		t.Fatal("seat held without playing")
	}
}

func TestBaitTables(t *testing.T) {
	s := newSim(t, 44)
	mk := func(name string) *types.CreateTable {
		return &types.CreateTable{Name: name, SmallBlind: coin, BigBlind: 2 * coin, MaxSeats: 2, MinBuyIn: 10 * coin, MaxBuyIn: 100 * coin, TurnMs: 5000}
	}
	s.fails(tkey(1), mk("the velvet r00m"))
	s.fails(tkey(99), mk("Free")) // no chips
	s.must(tkey(1), mk("Mine"))
}

func TestOnePlayerPerAddress(t *testing.T) {
	n, _, _ := startNode(t, Config{DataDir: t.TempDir(), TxRate: 100})
	claimNode(t, n)
	send := func(k *crypto.Key, ip string, p types.Payload) error {
		return n.submitFrom(types.NewTx(k, testChain, n.chain.NextNonce(k.Addr), p), ip)
	}
	for i := byte(1); i <= 10; i++ {
		if err := send(tkey(i), "203.0.113.5", &types.Faucet{}); err != nil {
			t.Fatal(err)
		}
	}
	if err := send(tkey(11), "203.0.113.5", &types.Faucet{}); err == nil || !strings.Contains(err.Error(), "your network") {
		t.Fatal("unlimited starting chips:", err)
	}
	join := func(table uint64) *types.JoinTable {
		return &types.JoinTable{Table: table, Seat: types.AnySeat, BuyIn: 2000 * coin}
	}
	for _, c := range []struct {
		k     byte
		ip    string
		table uint64
		ok    bool
	}{{1, "203.0.113.5", 1, true}, {2, "203.0.113.5", 1, false}, {2, "203.0.113.6", 1, true}, {3, "203.0.113.5", 3, true}, {4, "127.0.0.1", 1, true}} {
		if err := send(tkey(c.k), c.ip, join(c.table)); (err == nil) != c.ok {
			t.Fatalf("player %d from %s at table %d: %v", c.k, c.ip, c.table, err)
		}
	}
	eventually(t, "seated", func() bool { return n.chain.Table(1).SeatOf(tkey(1).Addr) >= 0 })
	if send(tkey(5), "203.0.113.5", join(1)) == nil {
		t.Fatal("second seat after the first was confirmed")
	}
}

func TestFloodDoesNotSilencePlayers(t *testing.T) {
	n, url, _ := startNode(t, Config{DataDir: t.TempDir(), TxRate: 1})
	claimNode(t, n)
	k := tkey(1)
	for i, p := range []types.Payload{&types.Faucet{}, &types.JoinTable{Table: 1, Seat: 0, BuyIn: 2000 * coin}} {
		if err := n.Submit(types.NewTx(k, testChain, uint64(i), p)); err != nil {
			t.Fatal(err)
		}
	}
	eventually(t, "seated", func() bool { a, _, _ := n.chain.Account(k.Addr); return a.Escrow > 0 })
	code := 0
	for range 20 {
		code, _ = postTx(t, url, []byte{1})
	}
	if code != 429 {
		t.Fatal("flood not limited")
	}
	if code, body := postTx(t, url, types.NewTx(k, testChain, 2, &types.LeaveTable{Table: 1}).Raw); code != 200 {
		t.Fatal("a flood from the same address silenced a player:", body)
	}
}

func TestChainsDoNotShareSignatures(t *testing.T) {
	var ids [2]string
	for i := range ids {
		n, err := New(Config{DataDir: t.TempDir()})
		if err != nil {
			t.Fatal(err)
		}
		ids[i] = n.chain.Genesis().ChainID
		n.Close()
	}
	if ids[0] == ids[1] {
		t.Fatal("two games share a chain id, so transactions can be replayed")
	}
}
