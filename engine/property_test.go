package engine

import (
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"os"
	"reflect"
	"slices"
	"strconv"
	"testing"
)

// same compares hands without reflection (nil and empty slices are different on purpose).
func same(a, b *Hand) bool {
	x, y := *a, *b
	ok := slices.Equal(a.Players, b.Players) && slices.Equal(a.Board, b.Board) &&
		len(a.Payouts) == len(b.Payouts) && (a.Board == nil) == (b.Board == nil) && (a.Payouts == nil) == (b.Payouts == nil)
	if ok && len(a.Payouts) > 0 {
		ok = reflect.DeepEqual(a.Payouts, b.Payouts)
	}
	x.Players, y.Players, x.Board, y.Board, x.Payouts, y.Payouts = nil, nil, nil, nil, nil, nil
	return ok && reflect.DeepEqual(x, y)
}

func randomHand(rng *rand.Rand) (*Hand, uint64, error) {
	seats := rng.Perm(6)[:2+rng.IntN(5)]
	sb := uint64(1 + rng.IntN(5))
	cfg := Config{SmallBlind: sb, BigBlind: sb + rng.Uint64N(sb*2+1), Button: seats[rng.IntN(len(seats))]}
	var in []PlayerIn
	var total uint64
	for _, s := range seats {
		stack := 1 + rng.Uint64N([]uint64{3, 12, 60, 400}[rng.IntN(4)])
		in = append(in, PlayerIn{s, stack})
		total += stack
	}
	h, err := NewHand(cfg, in)
	return h, total, err
}

// invariants checks everything that must hold between any two steps.
func invariants(h *Hand, total uint64) error {
	var sum, pot, pots uint64
	for _, p := range h.Players {
		sum += p.Stack
		pot += p.Committed
	}
	for i, p := range h.Pots() {
		pots += p.Amount
		if p.Amount == 0 || len(p.Eligible) == 0 || !slices.IsSorted(p.Eligible) {
			return fmt.Errorf("bad pot %d: %v", i, p)
		}
	}
	if pots != pot {
		return fmt.Errorf("pots hold %d, committed %d", pots, pot)
	}
	if h.Phase == PhaseComplete {
		var paid uint64
		for i, p := range h.Payouts {
			paid += p.Amount
			if p.Amount == 0 || i > 0 && p.Seat <= h.Payouts[i-1].Seat {
				return fmt.Errorf("bad payouts %v", h.Payouts)
			}
		}
		if paid != pot {
			return fmt.Errorf("paid %d of %d", paid, pot)
		}
	} else {
		sum += pot
		if len(h.Payouts) != 0 {
			return fmt.Errorf("early payouts")
		}
	}
	if sum != total {
		return fmt.Errorf("chips %d, want %d", sum, total)
	}
	if (h.Phase == PhaseBetting) != (h.ToAct >= 0) {
		return fmt.Errorf("phase %d with toAct %d", h.Phase, h.ToAct)
	}
	return h.check()
}

// agree checks that LegalActions describes exactly what Apply accepts, and that rejected
// actions leave no trace.
func agree(h *Hand, rng *rand.Rand) error {
	l := h.LegalActions(h.ToAct)
	try := func(seat int, a Action, want bool) error {
		n := h.clone()
		err := n.Apply(seat, a)
		if (err == nil) != want {
			return fmt.Errorf("seat %d %+v with %+v: err %v", seat, a, l, err)
		}
		if err != nil && !same(n, h) {
			return fmt.Errorf("%+v changed the state on error", a)
		}
		return nil
	}
	seat := h.ToAct
	type attempt struct {
		seat int
		a    Action
		want bool
	}
	tries := []attempt{
		{seat, Action{Kind: Fold}, true},
		{seat, Action{Kind: Check}, l.CanCheck},
		{seat, Action{Kind: Call}, l.CallAmount > 0},
		{seat, Action{Kind: 4 + ActionKind(rng.IntN(252))}, false},
		{seat, Action{Raise, 0}, false},
		{seat, Action{Raise, h.CurrentBet}, false},
		{seat, Action{Raise, math.MaxUint64}, false},
		{(seat + 1 + rng.IntN(5)) % 6, Action{Kind: Fold}, false},
	}
	if l.CanRaise {
		if l.MinRaiseTo > l.MaxRaiseTo || l.MinRaiseTo <= h.CurrentBet {
			return fmt.Errorf("bad range %+v", l)
		}
		tries = append(tries,
			attempt{seat, Action{Raise, l.MinRaiseTo}, true},
			attempt{seat, Action{Raise, l.MaxRaiseTo}, true},
			attempt{seat, Action{Raise, l.MinRaiseTo + rng.Uint64N(l.MaxRaiseTo-l.MinRaiseTo+1)}, true},
			attempt{seat, Action{Raise, l.MinRaiseTo - 1}, false},
			attempt{seat, Action{Raise, l.MaxRaiseTo + 1}, false})
	} else {
		p := h.Players[h.index(seat)]
		tries = append(tries,
			attempt{seat, Action{Raise, p.StreetBet + p.Stack}, false},
			attempt{seat, Action{Raise, h.CurrentBet + h.MinRaise}, false})
	}
	if l.CanCheck == (l.CallAmount > 0) {
		return fmt.Errorf("check and call: %+v", l)
	}
	for _, x := range tries {
		if err := try(x.seat, x.a, x.want); err != nil {
			return err
		}
	}
	return nil
}

// oracle settles a hand chip level by chip level: slow and simple, sharing no code with Pots.
func oracle(h *Hand, hole map[int][2]Card) map[int]uint64 {
	won := map[int]uint64{}
	pots := map[string]*struct {
		amount   uint64
		eligible []int // clockwise from the button's left
	}{}
	order := []string{}
	last := ""
	for lvl := uint64(1); ; lvl++ {
		var amount uint64
		var eligible []int
		for d := 1; d <= MaxPlayers; d++ {
			for _, p := range h.Players {
				if p.Seat == (h.Button+d)%MaxPlayers && p.Committed >= lvl {
					amount++
					if !p.Folded {
						eligible = append(eligible, p.Seat)
					}
				}
			}
		}
		if amount == 0 {
			break
		}
		key := fmt.Sprint(eligible)
		if len(eligible) == 0 {
			key = last
		}
		if pots[key] == nil {
			pots[key] = &struct {
				amount   uint64
				eligible []int
			}{0, eligible}
			order = append(order, key)
		}
		pots[key].amount += amount
		last = key
	}
	for _, k := range order {
		var best uint32
		var win []int
		for _, s := range pots[k].eligible {
			c := hole[s]
			score := Score(append(c[:], h.Board...))
			if score > best {
				best, win = score, nil
			}
			if score == best {
				win = append(win, s)
			}
		}
		for i := uint64(0); i < pots[k].amount; i++ {
			won[win[i%uint64(len(win))]]++
		}
	}
	return won
}

func playRandom(rng *rand.Rand) error {
	h, total, err := randomHand(rng)
	if err != nil {
		return err
	}
	deck := rng.Perm(52)
	next := func() Card { c := Card(deck[0]); deck = deck[1:]; return c }
	hole := map[int][2]Card{}
	for _, p := range h.Players {
		hole[p.Seat] = [2]Card{next(), next()}
	}
	roundTripAt := rng.IntN(12)
	style := rng.IntN(4)
	for step := 0; ; step++ {
		if step > 2000 {
			return fmt.Errorf("hand does not end")
		}
		if err := invariants(h, total); err != nil {
			return err
		}
		if step == roundTripAt || h.Phase == PhaseComplete && roundTripAt > 9 {
			b, err := json.Marshal(h)
			if err != nil {
				return err
			}
			var back Hand
			if err := json.Unmarshal(b, &back); err != nil {
				return err
			}
			if !same(h, &back) || !reflect.DeepEqual(*h, back) {
				return fmt.Errorf("JSON round trip: %s", b)
			}
			h = &back // go on with the restored hand
		}
		switch h.Phase {
		case PhaseBetting:
			if err := agree(h, rng); err != nil {
				return err
			}
			l := h.LegalActions(h.ToAct)
			a := Action{Kind: Call}
			if l.CanCheck {
				a.Kind = Check
			}
			switch r := rng.IntN(10); {
			case r == 0 && style > 0:
				a.Kind = Fold
			case r <= 2+style*2 && l.CanRaise:
				a = Action{Raise, l.MinRaiseTo}
				if rng.IntN(2) == 0 {
					a.Amount += rng.Uint64N(l.MaxRaiseTo - l.MinRaiseTo + 1)
				} else if rng.IntN(4) == 0 {
					a.Amount = l.MaxRaiseTo
				}
			}
			if err := h.Apply(h.ToAct, a); err != nil {
				return err
			}
		case PhaseAwaitBoard:
			c := []Card{}
			for range h.NeedBoard() {
				c = append(c, next())
			}
			if err := h.DealBoard(c); err != nil {
				return err
			}
		case PhaseShowdown:
			for _, p := range h.Players {
				if p.Folded {
					delete(hole, p.Seat)
				}
			}
			want := oracle(h, hole)
			if err := h.Showdown(hole); err != nil {
				return err
			}
			got := map[int]uint64{}
			for _, p := range h.Payouts {
				got[p.Seat] = p.Amount
			}
			for s, w := range want {
				if got[s] != w {
					return fmt.Errorf("payouts %v, oracle says %v", got, want)
				}
			}
		case PhaseComplete:
			return nil
		}
	}
}

// TestRandomHands plays 120,000 random hands; set P2P_PROP_HANDS for another number.
func TestRandomHands(t *testing.T) {
	hands := 120_000
	if s := os.Getenv("P2P_PROP_HANDS"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil {
			t.Fatal(err)
		}
		hands = n
	} else if testing.Short() {
		hands = 5000
	}
	const shards = 16
	for s := range shards {
		t.Run(fmt.Sprint(s), func(t *testing.T) {
			t.Parallel()
			for i := range (hands + shards - 1) / shards {
				if err := playRandom(rand.New(rand.NewPCG(uint64(s), uint64(i)))); err != nil {
					t.Fatalf("shard %d hand %d: %v", s, i, err)
				}
			}
		})
	}
}

// FuzzApply plays a hand from fuzzed bytes: garbage must be rejected without side effects.
func FuzzApply(f *testing.F) {
	f.Add(uint64(1), []byte{2, 0, 1, 0, 3, 40, 2, 0})
	f.Add(uint64(7), []byte{3, 255, 2, 0, 2, 0, 0, 0})
	f.Fuzz(func(t *testing.T, seed uint64, data []byte) {
		rng := rand.New(rand.NewPCG(seed, 0))
		h, total, err := randomHand(rng)
		if err != nil {
			t.Fatal(err)
		}
		perm := rng.Perm(52) // board first, then hole cards
		for i := 0; i+1 < len(data) && h.Phase != PhaseComplete; i += 2 {
			before := h.clone()
			seat := h.ToAct
			if data[i]&64 != 0 {
				seat = int(int8(data[i+1]))
			}
			amount := uint64(data[i+1])
			if data[i]&128 != 0 {
				amount = -amount
			}
			err := h.Apply(seat, Action{ActionKind(data[i] & 7), amount})
			if err != nil && !same(before, h) {
				t.Fatal("changed on error")
			}
			if h.Phase == PhaseAwaitBoard || h.Phase == PhaseShowdown {
				for h.Phase == PhaseAwaitBoard {
					c := []Card{}
					for _, x := range perm[len(h.Board) : len(h.Board)+h.NeedBoard()] {
						c = append(c, Card(x))
					}
					if err := h.DealBoard(c); err != nil {
						t.Fatal(err)
					}
				}
				if h.Phase == PhaseShowdown {
					hole := map[int][2]Card{}
					for k, s := range h.Live() {
						hole[s] = [2]Card{Card(perm[10+2*k]), Card(perm[11+2*k])}
					}
					if err := h.Showdown(hole); err != nil {
						t.Fatal(err)
					}
				}
			}
			if err := invariants(h, total); err != nil {
				t.Fatal(err)
			}
		}
	})
}

// FuzzStateJSON feeds arbitrary persisted states: any method may fail, none may panic.
func FuzzStateJSON(f *testing.F) {
	for i := range uint64(40) {
		h, _, _ := randomHand(rand.New(rand.NewPCG(i, 9)))
		for h.Phase == PhaseBetting && h.Street == Preflop && i%2 == 0 {
			if h.Apply(h.ToAct, Action{Kind: Call}) != nil {
				h.Apply(h.ToAct, Action{Kind: Check})
			}
		}
		b, _ := json.Marshal(h)
		f.Add(b, uint8(3), uint64(20))
	}
	f.Fuzz(func(t *testing.T, state []byte, kind uint8, amount uint64) {
		var h Hand
		if json.Unmarshal(state, &h) != nil {
			return
		}
		for range 40 {
			h.Pots()
			h.NeedBoard()
			h.LegalActions(h.ToAct)
			h.LegalActions(int(kind))
			var free []Card
			for c := Card(0); c < 52; c++ {
				if !slices.Contains(h.Board, c) {
					free = append(free, c)
				}
			}
			hole := map[int][2]Card{}
			for k, s := range h.Live() {
				if 2*k+11 < len(free) {
					hole[s] = [2]Card{free[2*k+10], free[2*k+11]}
				}
			}
			a := h.Apply(h.ToAct, Action{ActionKind(kind), amount})
			if a != nil {
				a = h.ForceFold(h.ToAct)
			}
			b := h.DealBoard(free[:min(h.NeedBoard(), len(free))])
			c := h.Showdown(hole)
			if a != nil && b != nil && c != nil {
				return
			}
		}
	})
}
