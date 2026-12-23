package engine

import (
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
)

func cards(s string) []Card {
	out := []Card{}
	for _, f := range strings.Fields(s) {
		c, err := ParseCard(f)
		if err != nil {
			panic(err)
		}
		out = append(out, c)
	}
	return out
}

func TestCardStrings(t *testing.T) {
	seen := map[string]bool{}
	for c := Card(0); c < 52; c++ {
		got, err := ParseCard(c.String())
		if err != nil || got != c || seen[c.String()] {
			t.Fatalf("card %d: %q -> %d, %v", c, c, got, err)
		}
		seen[c.String()] = true
	}
	if Card(0).String() != "2c" || Card(51).String() != "As" || Card(21).String() != "Td" || Card(52).String() != "??" {
		t.Fatal("wrong card names")
	}
	for _, s := range []string{"", "A", "Asx", "1s", "Ax", "10s", "é", "  ", "\xff\xfe"} {
		if _, err := ParseCard(s); err == nil {
			t.Errorf("ParseCard(%q) accepted", s)
		}
	}
}

func TestEvaluateNamesAndBest(t *testing.T) {
	// Strictly ascending in strength; input is 5..7 cards.
	tests := []struct{ in, best, name string }{
		{"2c 3d 4h 5s 7c", "7c 5s 4h 3d 2c", "High Card, Seven"},
		{"As Kd 9h 5c 3d 2s 7c", "As Kd 9h 7c 5c", "High Card, Ace"},
		{"6s 6d Ah 5c 3d 2s 7c", "6s 6d Ah 7c 5c", "Pair of Sixes"},
		{"Js Jd 9h 5c 3d 2s 7c", "Js Jd 9h 7c 5c", "Pair of Jacks"},
		{"3s 3d 2h 2c 9d", "3s 3d 2h 2c 9d", "Two Pair, Threes and Twos"},
		{"As Ad 8h 8c 5d 5s Kc", "As Ad 8h 8c Kc", "Two Pair, Aces and Eights"},
		{"6s 6d 6h Kc 3d 2s 9c", "6s 6h 6d Kc 9c", "Three of a Kind, Sixes"},
		{"As 2d 3h 4c 5d Ks Kc", "5d 4c 3h 2d As", "Straight, Five High"},
		{"As 2d 3h 4c 5d 6s Kc", "6s 5d 4c 3h 2d", "Straight, Six High"},
		{"As Kd Qh Jc Td 9s 8c", "As Kd Qh Jc Td", "Straight, Ace High"},
		{"2h 3h 4h 5h 7h", "7h 5h 4h 3h 2h", "Flush, Seven High"},
		{"Ah Th 7h 4h 2h 3h Ks", "Ah Th 7h 4h 3h", "Flush, Ace High"},
		{"Th Td Kh Kc Ks 2d 2h", "Ks Kh Kc Th Td", "Full House, Kings over Tens"},
		{"Kh Kc Ks Qd Qh Qs 2h", "Ks Kh Kc Qs Qh", "Full House, Kings over Queens"},
		{"Qh Qc Qs Qd 2h 2s 2d", "Qs Qh Qd Qc 2s", "Four of a Kind, Queens"},
		{"Qh Qc Qs Qd 2h 2s Ad", "Qs Qh Qd Qc Ad", "Four of a Kind, Queens"},
		{"Ad 2d 3d 4d 5d Ks Kd", "5d 4d 3d 2d Ad", "Straight Flush, Five High"},
		{"9d 8d 7d 6d 5d Td Jc", "Td 9d 8d 7d 6d", "Straight Flush, Ten High"},
		{"As Ks Qs Js Ts 9s 8s", "As Ks Qs Js Ts", "Royal Flush"},
	}
	var last uint32
	rng := rand.New(rand.NewPCG(1, 1))
	for _, tt := range tests {
		in := cards(tt.in)
		for range 10 {
			score, best, name := Evaluate(in)
			if name != tt.name || !slices.Equal(best, cards(tt.best)) {
				t.Errorf("%s: got %q %v, want %q %s", tt.in, name, best, tt.name, tt.best)
			}
			if score <= last {
				t.Errorf("%s does not beat the previous hand", tt.in)
			}
			rng.Shuffle(len(in), func(i, j int) { in[i], in[j] = in[j], in[i] })
		}
		last = Score(in)
	}
	if Score(cards("As Kd 9h 7c 5c")) != Score(cards("Ac Ks 9d 7h 5s")) {
		t.Error("suits must not matter")
	}
	for _, bad := range [][]Card{nil, cards("As Ks Qs Js"), cards("As As Qs Js Ts"), {0, 1, 2, 3, 52}, {0, 1, 2, 3, 255}, {0, 1, 2, 3, 4, 5, 6, 7}} {
		if s, b, n := Evaluate(bad); s != 0 || b != nil || n != "" {
			t.Errorf("Evaluate(%v) accepted", bad)
		}
	}
}

// slowScore is an independent evaluator for exactly five cards: a comparable key built from
// sorted rank counts. It shares nothing with Score.
func slowScore(five [5]Card) [6]int {
	var count [13]int
	flush := true
	for _, c := range five {
		count[c%13]++
		flush = flush && c/13 == five[0]/13
	}
	type group struct{ n, rank int }
	var g []group
	for r, n := range count {
		if n > 0 {
			g = append(g, group{n, r})
		}
	}
	slices.SortFunc(g, func(a, b group) int {
		if a.n != b.n {
			return b.n - a.n
		}
		return b.rank - a.rank
	})
	straight := len(g) == 5 && g[0].rank-g[4].rank == 4
	if len(g) == 5 && g[0].rank == 12 && g[1].rank == 3 {
		straight, g = true, []group{{1, 3}}
	}
	var key [6]int
	for i, x := range g {
		key[i+1] = x.rank
	}
	switch {
	case straight && flush:
		key[0] = 8
	case g[0].n == 4:
		key[0] = 7
	case g[0].n == 3 && g[1].n == 2:
		key[0] = 6
	case flush:
		key[0] = 5
	case straight:
		key[0] = 4
	case g[0].n == 3:
		key[0] = 3
	case g[0].n == 2 && g[1].n == 2:
		key[0] = 2
	case g[0].n == 2:
		key[0] = 1
	}
	if straight {
		key = [6]int{key[0], g[0].rank}
	}
	return key
}

func TestAllFiveCardHands(t *testing.T) {
	var got [9]int
	classes := map[uint32]bool{}
	var h [5]Card
	for h[0] = 0; h[0] < 52; h[0]++ {
		for h[1] = 0; h[1] < h[0]; h[1]++ {
			for h[2] = 0; h[2] < h[1]; h[2]++ {
				for h[3] = 0; h[3] < h[2]; h[3]++ {
					for h[4] = 0; h[4] < h[3]; h[4]++ {
						s := Score(h[:])
						got[s>>20]++
						classes[s] = true
					}
				}
			}
		}
	}
	want := [9]int{1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40}
	if got != want {
		t.Errorf("category counts %v, want %v", got, want)
	}
	if len(classes) != 7462 {
		t.Errorf("%d distinct strengths, want 7462", len(classes))
	}
}

func TestSevenCardsAgainstBruteForce(t *testing.T) {
	rng := rand.New(rand.NewPCG(2, 2))
	deck := rng.Perm(52)
	draw := func(n int) []Card {
		out := make([]Card, n)
		for i := range out {
			j := i + rng.IntN(52-i)
			deck[i], deck[j] = deck[j], deck[i]
			out[i] = Card(deck[i])
		}
		return out
	}
	brute := func(c []Card) (best [6]int) {
		for m := 0; m < 1<<len(c); m++ {
			var five [5]Card
			n := 0
			for i, x := range c {
				if m>>i&1 != 0 {
					if n < 5 {
						five[n] = x
					}
					n++
				}
			}
			if n == 5 {
				if s := slowScore(five); slices.Compare(s[:], best[:]) > 0 {
					best = s
				}
			}
		}
		return best
	}
	var prevScore uint32
	var prevKey [6]int
	for i := range 60000 {
		c := draw(5 + i%3)
		score, best, _ := Evaluate(c)
		key := brute(c)
		if len(best) != 5 || slowScore([5]Card(best)) != key || Score(best) != score {
			t.Fatalf("%v: best %v is not the best hand", c, best)
		}
		for _, b := range best {
			if !slices.Contains(c, b) {
				t.Fatalf("%v: best has foreign card %v", c, b)
			}
		}
		// Order agrees with the independent evaluator.
		if cmp := slices.Compare(key[:], prevKey[:]); i > 0 && (cmp > 0) != (score > prevScore) || i > 0 && (cmp == 0) != (score == prevScore) {
			t.Fatalf("%v: order disagrees", c)
		}
		prevScore, prevKey = score, key
	}
}

func BenchmarkScore7(b *testing.B) {
	c := cards("As Kd 9h 5c 3d 2s 7c")
	for b.Loop() {
		Score(c)
	}
}
