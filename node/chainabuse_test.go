package node

import (
	"testing"

	"github.com/sandisamp/blockchain-tut/chain"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

// A third player who keeps sitting down and standing up must not stop the others from being dealt.
func TestSeatChurnDoesNotStopTheDeal(t *testing.T) {
	s := newSim(t, 51)
	s.seat(1, 2000*coin, 1, 2)
	for i := 0; s.c.Table(1).HandNo == 0; i++ {
		if i > 300 {
			t.Fatal("no hand was dealt in 30 s of churn")
		}
		var p types.Payload = &types.JoinTable{Table: 1, Seat: 3, BuyIn: 2000 * coin}
		if i%2 == 1 {
			p = &types.LeaveTable{Table: 1}
		}
		_, _ = s.c.SubmitWith(tkey(3), p, s.now)
		s.step(100)
	}
}

// Sitting out and coming back within one block must not push the next hand away for ever.
func TestSitOutPairsDoNotStallHeadsUp(t *testing.T) {
	s := newSim(t, 52)
	s.seat(3, 2000*coin, 1, 2)
	for i := 0; s.c.Table(3).HandNo == 0; i++ {
		if i > 60 {
			t.Fatal("no hand was dealt in 60 s")
		}
		_, _ = s.c.SubmitWith(tkey(2), &types.SetSitOut{Table: 3, Out: true}, s.now)
		_, _ = s.c.SubmitWith(tkey(2), &types.SetSitOut{Table: 3}, s.now)
		s.step(500)
		s.step(500)
	}
}

// Every account is stored for ever and makes each later block dearer, so none come for free.
func TestAccountsAreNotFree(t *testing.T) {
	s := newSim(t, 53)
	s.fails(tkey(99), &types.SetName{Name: "Nobody"})
	s.fails(tkey(1), &types.Transfer{To: tkey(98).Addr, Amount: 1})
	s.must(tkey(1), &types.Transfer{To: tkey(98).Addr, Amount: chain.MinNewAccount})
	s.must(tkey(1), &types.Transfer{To: tkey(98).Addr, Amount: 1}) // known by now
	s.fails(tkey(1), &types.Transfer{To: tkey(1).Addr, Amount: coin})
}

// The chain holds 500 tables. Filling them all must cost real chips.
func TestTableSlotsAreNotFree(t *testing.T) {
	s := newSim(t, 54)
	tiny := &types.CreateTable{Name: "x", SmallBlind: 1, BigBlind: 1, MaxSeats: 2, MinBuyIn: 2, MaxBuyIn: 2, TurnMs: 5000}
	s.must(tkey(1), &types.Transfer{To: tkey(98).Addr, Amount: chain.MinTableHolding - 1})
	s.fails(tkey(98), tiny)
	s.must(tkey(1), &types.Transfer{To: tkey(98).Addr, Amount: 1})
	s.must(tkey(98), tiny)
	s.fails(tkey(98), &types.Transfer{To: tkey(1).Addr, Amount: 1}) // the same chips must not open tables for others
}

// A dealer with very many tables must not run into the per-account limit for players.
func TestDealerIsNotCappedLikeAPlayer(t *testing.T) {
	s := newSim(t, 55)
	s.dealing = false
	var ids []uint64
	for i := byte(0); i < 40; i++ {
		owner := tkey(100 + i)
		s.must(tkey(1+i%2), &types.Transfer{To: owner.Addr, Amount: 2000 * coin})
		s.step(150)
		s.must(owner, &types.CreateTable{Name: "x", SmallBlind: coin, BigBlind: coin, MaxSeats: 2, MinBuyIn: 2 * coin, MaxBuyIn: 9 * coin, TurnMs: 60_000})
		s.step(150)
		ids = append(ids, s.c.Tables()[len(s.c.Tables())-1].ID)
	}
	for _, id := range ids {
		s.seat(id, 5*coin, 1, 2)
		s.step(150)
	}
	s.step(3000)
	s.d.Step(s.c, s.now, func(*poker.Table) bool { return true }, func() uint64 { return 0 })
	s.step(150)
	for _, id := range ids {
		if s.c.Table(id).HandNo != 1 {
			t.Fatalf("table %d was not dealt with the others", id)
		}
	}
}
