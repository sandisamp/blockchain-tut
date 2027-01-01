package bot

import (
	"fmt"
	"math/rand/v2"
	"testing"
	"time"

	"github.com/sandisamp/blockchain-tut/engine"
)

type stats struct {
	hands, showdowns             int
	folds, checks, calls, raises int
	flops, voluntary, dealt      int
	sizes                        map[uint64]int
}

// play runs bots against each other, every action being checked by the engine. won gets each
// seat's net result.
func play(t *testing.T, hands int, seed uint64, stacks func(*rand.Rand) uint64, styles []Style, won []int64) (s stats) {
	t.Helper()
	s.sizes = map[uint64]int{}
	const sb, bb = 50, 100
	rng := rand.New(rand.NewPCG(seed, 1))
	for n := range hands {
		var in []engine.PlayerIn
		var total uint64
		for i := range styles {
			in = append(in, engine.PlayerIn{Seat: i, Stack: stacks(rng)})
			total += in[i].Stack
		}
		h, err := engine.NewHand(engine.Config{SmallBlind: sb, BigBlind: bb, Button: n % len(styles)}, in)
		if err != nil {
			t.Fatal(err)
		}
		deck := rng.Perm(52)
		hole := map[int][2]engine.Card{}
		for i := range styles {
			hole[i] = [2]engine.Card{engine.Card(deck[2*i]), engine.Card(deck[2*i+1])}
		}
		deck = deck[2*len(styles):]
		vpip := map[int]bool{}
		for h.Phase != engine.PhaseComplete {
			switch h.Phase {
			case engine.PhaseBetting:
				seat := h.ToAct
				a := Decide(View{h, seat, hole[seat]}, styles[seat], rng)
				if a.Kind >= engine.Call && h.Street == engine.Preflop {
					vpip[seat] = true
				}
				if a.Kind == engine.Fold && h.LegalActions(seat).CanCheck {
					t.Fatal("folded when it could check")
				}
				cur := h.CurrentBet
				if err := h.Apply(seat, a); err != nil {
					t.Fatalf("illegal %+v: %v", a, err)
				}
				switch a.Kind {
				case engine.Fold:
					s.folds++
				case engine.Check:
					s.checks++
				case engine.Call:
					s.calls++
				case engine.Raise:
					s.raises++
					s.sizes[a.Amount-cur]++
				}
			case engine.PhaseAwaitBoard:
				c := []engine.Card{}
				for i := range h.NeedBoard() {
					c = append(c, engine.Card(deck[i]))
				}
				deck = deck[len(c):]
				if err := h.DealBoard(c); err != nil {
					t.Fatal(err)
				}
				if len(c) == 3 {
					s.flops++
				}
			case engine.PhaseShowdown:
				s.showdowns++
				shown := map[int][2]engine.Card{}
				for _, i := range h.Live() {
					shown[i] = hole[i]
				}
				if err := h.Showdown(shown); err != nil {
					t.Fatal(err)
				}
			}
		}
		var sum uint64
		for i, p := range h.Players {
			sum += p.Stack
			if won != nil {
				won[i] += int64(p.Stack) - int64(in[i].Stack)
			}
		}
		if sum != total {
			t.Fatal("chips lost")
		}
		s.hands++
		s.voluntary += len(vpip)
		s.dealt += len(styles)
	}
	return s
}

func TestBotsPlayLegally(t *testing.T) {
	for n := 2; n <= 6; n++ {
		t.Run(fmt.Sprint(n), func(t *testing.T) {
			t.Parallel()
			rng := rand.New(rand.NewPCG(uint64(n), 5))
			for round := range 20 {
				var styles []Style
				for range n {
					styles = append(styles, Style{rng.IntN(140) - 20, rng.IntN(140) - 20, rng.IntN(140) - 20})
				}
				play(t, 20, uint64(round), func(r *rand.Rand) uint64 {
					return 1 + r.Uint64N([]uint64{30, 250, 3000, 30000}[r.IntN(4)])
				}, styles, nil)
			}
		})
	}
}

func deep(*rand.Rand) uint64 { return 10000 }

func TestBotsAreBelievable(t *testing.T) {
	regular := Style{50, 55, 30}
	s := play(t, 600, 3, deep, []Style{regular, regular, regular, regular, regular, regular}, nil)
	pct := func(a, b int) float64 { return 100 * float64(a) / float64(b) }
	vpip, flops, shows := pct(s.voluntary, s.dealt), pct(s.flops, s.hands), pct(s.showdowns, s.hands)
	t.Logf("6 seats: vpip %.0f%% flops %.0f%% showdowns %.0f%%; folds %d checks %d calls %d raises %d (%d sizes)",
		vpip, flops, shows, s.folds, s.checks, s.calls, s.raises, len(s.sizes))
	if vpip < 15 || vpip > 45 || flops < 30 || shows < 8 || shows > 45 || len(s.sizes) < 10 {
		t.Error("strange statistics")
	}
	odd := 0
	for size, n := range s.sizes {
		if size%50 != 0 {
			odd += n
		}
	}
	if odd*20 > s.raises {
		t.Errorf("%d of %d raises are not a multiple of the small blind", odd, s.raises)
	}
}

// A sensible style has to beat a reckless one heads-up.
func TestBeatsReckless(t *testing.T) {
	won := make([]int64, 2)
	play(t, 6000, 4, deep, []Style{{50, 60, 25}, {0, 100, 100}}, won)
	t.Logf("solid vs maniac: %+.1f big blinds per 100 hands", float64(won[0])/100/60)
	if won[0] < 0 {
		t.Error("solid style loses to a maniac")
	}
}

func TestPreflopOrder(t *testing.T) {
	p := func(s string) float64 {
		a, _ := engine.ParseCard(s[:2])
		b, _ := engine.ParseCard(s[2:])
		if preflopPct[a][b] != preflopPct[b][a] {
			t.Fatal("asymmetric")
		}
		return preflopPct[a][b]
	}
	order := []string{"7c2d", "9s4d", "Tc8d", "KsJd", "AsKs", "KsKd", "AsAd"}
	for i := 1; i < len(order); i++ {
		if p(order[i]) <= p(order[i-1]) {
			t.Errorf("%s %.3f not above %s %.3f", order[i], p(order[i]), order[i-1], p(order[i-1]))
		}
	}
	if p("AsAd") != 1 {
		t.Error("aces must be on top")
	}
}

func TestDecideOnNonsense(t *testing.T) {
	h, _ := engine.NewHand(engine.Config{SmallBlind: 1, BigBlind: 2}, []engine.PlayerIn{{Seat: 0, Stack: 50}, {Seat: 1, Stack: 50}})
	for _, v := range []View{{}, {Hand: h, Seat: 1}, {Hand: h, Seat: 0}, {Hand: h, Hole: [2]engine.Card{99, 1}}, {Hand: &engine.Hand{}}} {
		if a := Decide(v, Style{}, nil); a.Kind != engine.Fold {
			t.Errorf("%+v: %+v", v, a)
		}
	}
	a := Decide(View{h, 0, [2]engine.Card{12, 25}}, Style{50, 100, 0}, nil) // aces, no rng
	if a.Kind == engine.Fold {
		t.Error("folded aces")
	}
}

func riverish(tb testing.TB) View {
	var in []engine.PlayerIn
	for i := range 6 {
		in = append(in, engine.PlayerIn{Seat: i, Stack: 10000})
	}
	h, err := engine.NewHand(engine.Config{SmallBlind: 50, BigBlind: 100}, in)
	for err == nil && h.Phase == engine.PhaseBetting {
		if h.LegalActions(h.ToAct).CanCheck {
			err = h.Apply(h.ToAct, engine.Action{Kind: engine.Check})
		} else {
			err = h.Apply(h.ToAct, engine.Action{Kind: engine.Call})
		}
	}
	if err == nil {
		err = h.DealBoard([]engine.Card{0, 20, 40})
	}
	if err != nil {
		tb.Fatal(err)
	}
	return View{h, h.ToAct, [2]engine.Card{12, 11}}
}

func TestDecideIsFast(t *testing.T) {
	v := riverish(t)
	rng := rand.New(rand.NewPCG(1, 1))
	best := time.Hour
	for range 50 {
		start := time.Now()
		Decide(v, Style{50, 50, 50}, rng)
		best = min(best, time.Since(start))
	}
	if best > 10*time.Millisecond {
		t.Errorf("a decision takes %v", best)
	}
}

func BenchmarkDecideSixWayFlop(b *testing.B) {
	v := riverish(b)
	rng := rand.New(rand.NewPCG(1, 1))
	for b.Loop() {
		Decide(v, Style{50, 50, 50}, rng)
	}
}
