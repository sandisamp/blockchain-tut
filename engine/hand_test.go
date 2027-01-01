package engine

import (
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strings"
	"testing"
)

const board5 = "2c 7d 9h Js 3d" // no straight or flush with the hands used below

// game drives a hand with 5/10 blinds; stacks go to seats 0,1,2...
type game struct {
	*Hand
	t *testing.T
}

func start(t *testing.T, button int, stacks ...uint64) game {
	t.Helper()
	var in []PlayerIn
	for i, s := range stacks {
		in = append(in, PlayerIn{Seat: i, Stack: s})
	}
	h, err := NewHand(Config{SmallBlind: 5, BigBlind: 10, Button: button}, in)
	if err != nil {
		t.Fatal(err)
	}
	return game{h, t}
}

func (g game) do(seat int, k ActionKind, amount uint64) {
	g.t.Helper()
	if err := g.Apply(seat, Action{Kind: k, Amount: amount}); err != nil {
		g.t.Fatal(err)
	}
}
func (g game) fold(seat int)             { g.t.Helper(); g.do(seat, Fold, 0) }
func (g game) check(seat int)            { g.t.Helper(); g.do(seat, Check, 0) }
func (g game) call(seat int)             { g.t.Helper(); g.do(seat, Call, 0) }
func (g game) raise(seat int, to uint64) { g.t.Helper(); g.do(seat, Raise, to) }
func (g game) reject(seat int, a Action) {
	g.t.Helper()
	g.rejects(func() error { return g.Apply(seat, a) })
}
func (g game) deal(s string) { g.t.Helper(); g.ok(g.DealBoard(cards(s))) }
func (g game) ok(err error) {
	g.t.Helper()
	if err != nil {
		g.t.Fatal(err)
	}
}

// rejects checks that f fails and leaves the state alone.
func (g game) rejects(f func() error) {
	g.t.Helper()
	before := *g.Hand.clone()
	if f() == nil {
		g.t.Fatal("expected an error")
	}
	if !reflect.DeepEqual(before, *g.Hand) {
		g.t.Fatal("state changed on error")
	}
}

func (g game) turn(phase Phase, street Street, toAct int) {
	g.t.Helper()
	if g.Phase != phase || g.Street != street || g.ToAct != toAct {
		g.t.Fatalf("phase %d street %d toAct %d, want %d %d %d", g.Phase, g.Street, g.ToAct, phase, street, toAct)
	}
}

func (g game) legal(want Legal) {
	g.t.Helper()
	if got := g.LegalActions(g.ToAct); got != want {
		g.t.Fatalf("seat %d legal %+v, want %+v", g.ToAct, got, want)
	}
}

func (g game) stacks(want ...uint64) {
	g.t.Helper()
	var got []uint64
	for _, p := range g.Players {
		got = append(got, p.Stack)
	}
	if !slices.Equal(got, want) {
		g.t.Fatalf("stacks %v, want %v", got, want)
	}
}

func (g game) pots(want ...Pot) {
	g.t.Helper()
	if got := g.Pots(); !reflect.DeepEqual(got, want) {
		g.t.Fatalf("pots %v, want %v", got, want)
	}
}

// runout deals the rest of board5 and shows the hands, given for the live seats in order.
func (g game) runout(hands ...string) {
	g.t.Helper()
	all := cards(board5)
	for g.Phase == PhaseAwaitBoard {
		g.ok(g.DealBoard(all[len(g.Board) : len(g.Board)+g.NeedBoard()]))
	}
	g.turn(PhaseShowdown, River, -1)
	g.ok(g.Showdown(g.holes(hands...)))
	g.turn(PhaseComplete, River, -1)
}

func (g game) holes(hands ...string) map[int][2]Card {
	g.t.Helper()
	live := g.Live()
	if len(live) != len(hands) {
		g.t.Fatalf("live %v, have %d hands", live, len(hands))
	}
	m := map[int][2]Card{}
	for i, s := range live {
		m[s] = [2]Card(cards(hands[i]))
	}
	return m
}

func TestHeadsUpOrder(t *testing.T) {
	g := start(t, 1, 100, 100)
	if g.SBSeat != 1 || g.BBSeat != 0 {
		t.Fatal("button must be the small blind")
	}
	g.turn(PhaseBetting, Preflop, 1)
	g.legal(Legal{CallAmount: 5, CanRaise: true, MinRaiseTo: 20, MaxRaiseTo: 100})
	g.call(1)
	g.turn(PhaseBetting, Preflop, 0) // big blind option
	g.legal(Legal{CanCheck: true, CanRaise: true, MinRaiseTo: 20, MaxRaiseTo: 100})
	g.check(0)
	g.turn(PhaseAwaitBoard, Preflop, -1)
	g.deal("2c 7d 9h")
	g.turn(PhaseBetting, Flop, 0) // button last after the flop
	g.legal(Legal{CanCheck: true, CanRaise: true, MinRaiseTo: 10, MaxRaiseTo: 90})
	g.check(0)
	g.raise(1, 10)
	g.call(0)
	g.deal("Js")
	g.check(0)
	g.check(1)
	g.deal("3d")
	g.turn(PhaseBetting, River, 0)
	g.check(0)
	g.check(1)
	g.runout("Ah As", "Kh Ks")
	g.stacks(120, 80)
	want := []Payout{{Seat: 0, Amount: 40, HandName: "Pair of Aces", Best: cards("As Ah Js 9h 7d")}}
	if !reflect.DeepEqual(g.Payouts, want) {
		t.Fatalf("payouts %v", g.Payouts)
	}
}

func TestThreeHandedOrder(t *testing.T) {
	h, err := NewHand(Config{SmallBlind: 5, BigBlind: 10, Button: 7}, []PlayerIn{{7, 100}, {2, 100}, {4, 100}}) // unordered, gaps
	if err != nil {
		t.Fatal(err)
	}
	g := game{h, t}
	if g.SBSeat != 2 || g.BBSeat != 4 {
		t.Fatal("wrong blinds", g.SBSeat, g.BBSeat)
	}
	g.turn(PhaseBetting, Preflop, 7)
	g.call(7)
	g.call(2)
	g.raise(4, 30) // big blind uses the option
	g.call(7)
	g.fold(2)
	g.deal("2c 7d 9h")
	g.turn(PhaseBetting, Flop, 4) // first live seat left of the button
	g.pots(Pot{70, []int{4, 7}})
}

func TestEverybodyFolds(t *testing.T) {
	g := start(t, 0, 100, 100, 100)
	g.fold(0)
	g.ok(g.ForceFold(1))
	g.turn(PhaseComplete, Preflop, -1)
	g.stacks(100, 95, 105)
	want := []Payout{{Seat: 2, Amount: 10, Best: []Card{}}} // 5 of the big blind was uncalled
	if !reflect.DeepEqual(g.Payouts, want) {
		t.Fatalf("payouts %+v", g.Payouts)
	}
	g.rejects(func() error { return g.ForceFold(2) })
	g.rejects(func() error { return g.DealBoard(cards("2c 7d 9h")) })
	g.rejects(func() error { return g.Showdown(nil) })

	g = start(t, 0, 100, 100, 100)
	g.raise(0, 40)
	g.fold(1)
	g.call(2)
	g.deal("2c 7d 9h")
	g.raise(2, 60) // all-in
	g.fold(0)
	g.turn(PhaseComplete, Flop, -1)
	g.stacks(60, 95, 145)
	if g.Payouts[0].Amount != 85 {
		t.Fatal(g.Payouts)
	}
}

func TestShortBlinds(t *testing.T) {
	t.Run("short BB, full bet is still 10", func(t *testing.T) {
		g := start(t, 0, 100, 100, 3)
		if g.CurrentBet != 10 {
			t.Fatal(g.CurrentBet)
		}
		g.legal(Legal{CallAmount: 10, CanRaise: true, MinRaiseTo: 20, MaxRaiseTo: 100})
		g.call(0)
		g.call(1)
		g.pots(Pot{9, []int{0, 1, 2}}, Pot{14, []int{0, 1}})
		g.deal("2c 7d 9h")
		g.turn(PhaseBetting, Flop, 1)
	})
	t.Run("short BB, folded to SB who already covers", func(t *testing.T) {
		g := start(t, 0, 100, 100, 3)
		g.fold(0)
		g.turn(PhaseAwaitBoard, Preflop, -1)
		g.stacks(100, 97, 0) // 2 back
		g.runout("Kh Ks", "Ah As")
		g.stacks(100, 97, 6)
	})
	t.Run("short BB, SB must still call when it does not cover", func(t *testing.T) {
		g := start(t, 0, 100, 100, 8)
		g.fold(0)
		g.turn(PhaseBetting, Preflop, 1)
		g.legal(Legal{CallAmount: 5})
		g.call(1)
		g.stacks(100, 92, 0)
		g.runout("Ah As", "Kh Ks")
		g.stacks(100, 108, 0)
	})
	t.Run("heads-up SB all-in for less", func(t *testing.T) {
		g := start(t, 0, 4, 100)
		g.turn(PhaseAwaitBoard, Preflop, -1)
		g.stacks(0, 96)
		g.runout("Ah As", "Kh Ks")
		g.stacks(8, 96)
	})
	t.Run("heads-up SB exactly all-in", func(t *testing.T) {
		g := start(t, 0, 5, 100)
		g.turn(PhaseAwaitBoard, Preflop, -1)
		g.pots(Pot{10, []int{0, 1}})
	})
	t.Run("heads-up BB short", func(t *testing.T) {
		g := start(t, 0, 100, 2)
		g.turn(PhaseAwaitBoard, Preflop, -1)
		g.stacks(98, 0)
	})
	t.Run("both blinds short", func(t *testing.T) {
		g := start(t, 0, 100, 2, 3)
		g.legal(Legal{CallAmount: 10}) // nobody left to raise against
		g.call(0)
		g.turn(PhaseAwaitBoard, Preflop, -1)
		g.stacks(97, 0, 0)
		g.pots(Pot{6, []int{0, 1, 2}}, Pot{2, []int{0, 2}})
	})
	t.Run("walk to a short BB collects the bigger small blind", func(t *testing.T) {
		g := start(t, 0, 100, 100, 100, 3)
		g.fold(3) // UTG has 3 chips
		g.fold(0)
		g.fold(1)
		g.stacks(100, 95, 105, 3)
	})
	t.Run("everybody all-in from the blinds", func(t *testing.T) {
		g := start(t, 0, 1, 1)
		g.turn(PhaseAwaitBoard, Preflop, -1)
		g.runout("Ah Kh", "Ac Kc")
		g.stacks(1, 1)
	})
}

func TestMinRaise(t *testing.T) {
	g := start(t, 0, 1000, 1000, 1000)
	g.reject(0, Action{Raise, 19})
	g.reject(0, Action{Raise, 10})
	g.reject(0, Action{Raise, 0})
	g.reject(0, Action{Raise, 1001})
	g.reject(0, Action{Raise, math.MaxUint64})
	g.reject(0, Action{Kind: Check})
	g.reject(0, Action{Kind: 4})
	g.reject(1, Action{Kind: Fold})
	g.reject(-1, Action{Kind: Fold})
	if g.LegalActions(1) != (Legal{}) || g.LegalActions(-1) != (Legal{}) {
		t.Fatal("legal actions out of turn")
	}
	g.raise(0, 35) // +25
	g.legal(Legal{CallAmount: 30, CanRaise: true, MinRaiseTo: 60, MaxRaiseTo: 1000})
	g.reject(1, Action{Raise, 59})
	g.raise(1, 100) // +65
	g.legal(Legal{CallAmount: 90, CanRaise: true, MinRaiseTo: 165, MaxRaiseTo: 1000})
	g.call(2)
	g.legal(Legal{CallAmount: 65, CanRaise: true, MinRaiseTo: 165, MaxRaiseTo: 1000})
	g.call(0)
	g.deal("2c 7d 9h")
	g.legal(Legal{CanCheck: true, CanRaise: true, MinRaiseTo: 10, MaxRaiseTo: 900}) // reset
	g.reject(1, Action{Kind: Call})
	g.reject(1, Action{Raise, 9})
}

func TestIncompleteRaiseDoesNotReopen(t *testing.T) {
	g := start(t, 3, 1000, 1000, 1000, 1000, 150)
	// seats: 3 button, 4 SB (150), 0 BB, 1 UTG, 2
	g.raise(1, 100) // +90
	g.call(2)
	g.fold(3)
	g.raise(4, 150) // all-in, +50 only
	if g.MinRaise != 90 || g.CurrentBet != 150 {
		t.Fatal(g.MinRaise, g.CurrentBet)
	}
	g.legal(Legal{CallAmount: 140, CanRaise: true, MinRaiseTo: 240, MaxRaiseTo: 1000}) // BB has not acted
	g.call(0)
	g.legal(Legal{CallAmount: 50})
	g.reject(1, Action{Raise, 240})
	g.reject(1, Action{Raise, 1000})
	g.call(1)
	g.legal(Legal{CallAmount: 50})
	g.fold(2)
	g.turn(PhaseAwaitBoard, Preflop, -1)
	g.pots(Pot{550, []int{0, 1, 4}}) // seat 2's 100 is dead money
}

func TestCumulativeShortAllInsReopen(t *testing.T) {
	g := start(t, 0, 1000, 150, 220, 1000) // seat 3 UTG
	g.raise(3, 100)                        // +90
	g.call(0)
	g.raise(1, 150) // short +50
	g.raise(2, 220) // short +70, but 120 in total for seats 3 and 0
	g.legal(Legal{CallAmount: 120, CanRaise: true, MinRaiseTo: 310, MaxRaiseTo: 1000})
	g.call(3)
	g.legal(Legal{CallAmount: 120, CanRaise: true, MinRaiseTo: 310, MaxRaiseTo: 1000})
	g.raise(0, 400)
	g.legal(Legal{CallAmount: 180, CanRaise: true, MinRaiseTo: 580, MaxRaiseTo: 1000})
}

func TestFullRaiseAfterShortAllInReopens(t *testing.T) {
	g := start(t, 0, 1000, 1000, 130, 1000)
	g.raise(3, 100)
	g.fold(0)
	g.call(1)
	g.raise(2, 130) // short
	g.legal(Legal{CallAmount: 30})
	g.call(3)
	g.legal(Legal{CallAmount: 30})
	g.call(1)
	g.turn(PhaseAwaitBoard, Preflop, -1)

	g = start(t, 0, 1000, 130, 1000, 1000)
	g.raise(3, 100)
	g.fold(0)
	g.raise(1, 130) // short
	g.raise(2, 220) // full raise by a player who had not acted
	g.legal(Legal{CallAmount: 120, CanRaise: true, MinRaiseTo: 310, MaxRaiseTo: 1000})
}

func TestShortAllInOpeningBet(t *testing.T) {
	g := start(t, 0, 1000, 1000, 14)
	g.call(0)
	g.call(1)
	g.check(2)
	g.deal("2c 7d 9h")
	g.check(1)
	g.legal(Legal{CanCheck: true, CanRaise: true, MinRaiseTo: 4, MaxRaiseTo: 4}) // all-in only
	g.reject(2, Action{Raise, 3})
	g.reject(2, Action{Raise, 5})
	g.raise(2, 4)
	g.legal(Legal{CallAmount: 4, CanRaise: true, MinRaiseTo: 14, MaxRaiseTo: 990})
	g.call(0)
	g.legal(Legal{CallAmount: 4}) // checked before, not reopened
}

func TestUncalledBetReturned(t *testing.T) {
	g := start(t, 0, 1000, 300)
	g.raise(0, 1000)
	g.legal(Legal{CallAmount: 290}) // all-in call only
	g.reject(1, Action{Raise, 300})
	g.call(1)
	g.turn(PhaseAwaitBoard, Preflop, -1)
	g.stacks(700, 0)
	if g.Players[0].AllIn || !g.Players[1].AllIn {
		t.Fatal("only the short stack stays all-in")
	}
	g.pots(Pot{600, []int{0, 1}})
	g.runout("Kh Ks", "Ah As")
	g.stacks(700, 600)
	if len(g.Payouts) != 1 || g.Payouts[0].Amount != 600 {
		t.Fatal(g.Payouts)
	}
}

func TestSidePots(t *testing.T) {
	setup := func() game {
		g := start(t, 0, 500, 50, 120, 500, 500)
		g.raise(3, 180)
		g.raise(4, 350)
		g.raise(0, 500)
		g.call(1) // 50 all-in
		g.call(2) // 120 all-in
		g.call(3)
		g.fold(4) // 350 dead
		return g
	}
	g := setup()
	g.pots(Pot{250, []int{0, 1, 2, 3}}, Pot{280, []int{0, 2, 3}}, Pot{990, []int{0, 3}})
	g.runout("Qh Qs", "Ah As", "Kh Ks", "Th Ts")
	if len(g.Payouts) != 3 {
		t.Fatal(g.Payouts)
	}
	g.stacks(990, 250, 280, 0, 150)

	g = setup() // the best hand holds the most chips and takes everything, in one payout
	g.runout("Ah As", "Kh Ks", "Qh Qs", "Th Ts")
	if len(g.Payouts) != 1 || g.Payouts[0].Amount != 1520 {
		t.Fatal(g.Payouts)
	}
	g.stacks(1520, 0, 0, 0, 150)

	g = setup() // split side pot
	g.runout("Ah Qs", "Kh Ks", "Th Ts", "Ac Qd")
	g.stacks(495, 250, 280, 495, 150)
}

func TestOddChips(t *testing.T) {
	// Seat 1 (SB) folds 5 dead: pot 25 between seats 2 and 0, button 0.
	g := start(t, 0, 100, 100, 100)
	g.call(0)
	g.fold(1)
	g.check(2)
	for _, c := range []string{"2c 7d 9h", "Js", "3d"} {
		g.deal(c)
		g.check(2)
		g.check(0)
	}
	g.runout("Ah Kh", "As Ks")
	g.stacks(102, 95, 103) // seat 2 is first left of the button
	if g.Payouts[0].Seat != 0 || g.Payouts[1].Seat != 2 {
		t.Fatal("payouts must be in seat order")
	}

	// Three-way tie with 2 odd chips; the button is last in line.
	g = start(t, 1, 11, 11, 11, 11, 11)
	// Small blind 2, big blind 3, first to act 4.
	g.fold(4)
	g.raise(0, 11)
	g.call(1)
	g.fold(2) // 5 dead
	g.call(3)
	g.runout("Ah Kh", "As Ks", "Ac Kc") // 38 = 13+13+12
	g.stacks(13, 12, 6, 13, 11)
}

func TestBoardPlaysAndSharedPots(t *testing.T) {
	g := start(t, 0, 100, 100)
	g.raise(0, 100)
	g.call(1)
	g.deal("As Ks Qs")
	g.turn(PhaseAwaitBoard, Flop, -1)
	g.deal("Js")
	g.turn(PhaseAwaitBoard, Turn, -1)
	g.deal("Ts")
	g.turn(PhaseShowdown, River, -1)
	g.ok(g.Showdown(g.holes("2c 3c", "4h 4d")))
	g.stacks(100, 100)
	if g.Payouts[0].HandName != "Royal Flush" {
		t.Fatal(g.Payouts)
	}
}

func TestCardValidation(t *testing.T) {
	g := start(t, 0, 100, 100, 100)
	g.rejects(func() error { return g.DealBoard(cards("2c 7d 9h")) }) // betting
	g.raise(0, 100)
	g.fold(1)
	g.call(2)
	for _, bad := range [][]Card{nil, cards("2c 7d"), cards("2c 7d 9h Js"), cards("2c 7d 2c"), {0, 1, 52}} {
		g.rejects(func() error { return g.DealBoard(bad) })
	}
	g.rejects(func() error { return g.Showdown(g.holes("Ah As", "Kh Ks")) }) // too early
	g.deal("2c 7d 9h")
	g.rejects(func() error { return g.DealBoard(cards("7d")) })
	g.rejects(func() error { return g.DealBoard(cards("Js 3d")) })
	g.deal("Js")
	g.deal("3d")
	a, k := [2]Card(cards("Ah As")), [2]Card(cards("Kh Ks"))
	for _, bad := range []map[int][2]Card{
		nil,
		{0: a},
		{0: a, 1: k},                             // folded instead of live
		{0: a, 1: [2]Card(cards("5c 5d")), 2: k}, // folded extra
		{0: a, 2: a},
		{0: a, 2: [2]Card(cards("Kh Kh"))},
		{0: a, 2: [2]Card(cards("Kh 2c"))}, // on the board
		{0: a, 2: {1, 99}},
	} {
		g.rejects(func() error { return g.Showdown(bad) })
	}
	g.ok(g.Showdown(map[int][2]Card{0: a, 2: k}))
}

func TestNewHandValidation(t *testing.T) {
	two := []PlayerIn{{0, 100}, {1, 100}}
	for name, c := range map[string]struct {
		cfg Config
		in  []PlayerIn
	}{
		"no players":       {Config{SmallBlind: 5, BigBlind: 10, Button: 0}, nil},
		"one player":       {Config{SmallBlind: 5, BigBlind: 10, Button: 0}, two[:1]},
		"zero small blind": {Config{SmallBlind: 0, BigBlind: 10, Button: 0}, two},
		"blinds reversed":  {Config{SmallBlind: 10, BigBlind: 5, Button: 0}, two},
		"button not dealt": {Config{SmallBlind: 5, BigBlind: 10, Button: 2}, two},
		"zero stack":       {Config{SmallBlind: 5, BigBlind: 10, Button: 0}, []PlayerIn{{0, 100}, {1, 0}}},
		"duplicate seat":   {Config{SmallBlind: 5, BigBlind: 10, Button: 0}, []PlayerIn{{0, 100}, {0, 100}}},
		"negative seat":    {Config{SmallBlind: 5, BigBlind: 10, Button: 0}, []PlayerIn{{0, 100}, {-1, 100}}},
		"huge seat":        {Config{SmallBlind: 5, BigBlind: 10, Button: 0}, []PlayerIn{{0, 100}, {MaxPlayers, 100}}},
		"overflow":         {Config{SmallBlind: 5, BigBlind: 10, Button: 0}, []PlayerIn{{0, math.MaxUint64}, {1, 1}}},
		"too many":         {Config{SmallBlind: 5, BigBlind: 10, Button: 0}, make([]PlayerIn, MaxPlayers+1)},
	} {
		if h, err := NewHand(c.cfg, c.in); err == nil || h != nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestHugeAmounts(t *testing.T) {
	const half = math.MaxUint64 / 2
	h, err := NewHand(Config{SmallBlind: 1, BigBlind: math.MaxUint64, Button: 0}, []PlayerIn{{0, half}, {1, half + 1}})
	if err != nil {
		t.Fatal(err)
	}
	g := game{h, t}
	g.legal(Legal{CallAmount: half - 1})
	g.call(0)
	g.runout("Ah As", "Kh Ks")
	g.stacks(math.MaxUint64-1, 1)

	h, err = NewHand(Config{SmallBlind: 1, BigBlind: 2, Button: 0}, []PlayerIn{{0, half}, {1, half + 1}})
	if err != nil {
		t.Fatal(err)
	}
	g = game{h, t}
	g.raise(0, half-1)
	g.legal(Legal{CallAmount: half - 3, CanRaise: true, MinRaiseTo: half + 1, MaxRaiseTo: half + 1})
	g.raise(1, half+1)
	g.call(0)
	g.stacks(0, 1)
}

func TestNilAndCorruptHands(t *testing.T) {
	empty := &Hand{}
	for _, h := range []*Hand{nil, empty} {
		if h.Apply(0, Action{}) == nil || h.DealBoard(nil) == nil || h.Showdown(nil) == nil || h.ForceFold(0) == nil || h.LegalActions(0) != (Legal{}) {
			t.Fatal("corrupt hand accepted")
		}
	}
	if len(empty.Pots()) != 0 || len(empty.Live()) != 0 || empty.NeedBoard() != 0 {
		t.Fatal("empty hand")
	}
}

func TestJSONShape(t *testing.T) {
	g := start(t, 0, 100, 100)
	b, _ := json.Marshal(g.Hand)
	if !strings.Contains(string(b), `"board":[]`) || !strings.Contains(string(b), `"payouts":[]`) {
		t.Fatalf("empty lists must be []: %s", b)
	}
	g.raise(0, 100)
	g.call(1)
	g.runout("Ah As", "Kh Ks")
	b, _ = json.Marshal(g.Hand)
	// Numbers, not the base64 that encoding/json uses for plain byte slices.
	if !strings.Contains(string(b), `"board":[0,18,33,48,14]`) || !strings.Contains(string(b), `"best":[51,38,48,33,18]`) {
		t.Fatalf("cards must be numbers: %s", b)
	}
}
