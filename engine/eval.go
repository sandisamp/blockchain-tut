package engine

import (
	"fmt"
	"math/bits"
	"slices"
	"strconv"
	"strings"
)

const (
	rankChars = "23456789TJQKA"
	suitChars = "cdhs"
	numCards  = 52
)

// Hand categories, in the top bits of a score (score >> 20).
const (
	catHighCard uint32 = iota
	catPair
	catTwoPair
	catTrips
	catStraight
	catFlush
	catFullHouse
	catQuads
	catStraightFlush
)

var rankNames = [13]string{"Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Jack", "Queen", "King", "Ace"}

func plural(rank uint32) string {
	if rankNames[rank] == "Six" {
		return "Sixes"
	}
	return rankNames[rank] + "s"
}

// String returns e.g. "As" or "Td"; "??" for a value that is not a card.
func (c Card) String() string {
	if c >= numCards {
		return "??"
	}
	return string([]byte{rankChars[c%13], suitChars[c/13]})
}

// MarshalJSON writes the card as a number. Without it encoding/json would treat []Card as a
// byte slice and emit base64 instead of the [int,...] arrays the protocol specifies.
func (c Card) MarshalJSON() ([]byte, error) {
	return strconv.AppendUint(nil, uint64(c), 10), nil
}

// ParseCard parses the String form, ignoring case.
func ParseCard(s string) (Card, error) {
	if len(s) == 2 {
		r := strings.IndexByte(rankChars, strings.ToUpper(s[:1])[0])
		u := strings.IndexByte(suitChars, strings.ToLower(s[1:])[0])
		if r >= 0 && u >= 0 {
			return Card(u*13 + r), nil
		}
	}
	return 0, fmt.Errorf("engine: invalid card %q", s)
}

// Score is the allocation-free part of Evaluate: the strength of the best five-card hand in
// 5..7 cards. Higher wins, equal ties. It returns 0 for invalid input, below any real hand.
func Score(cards []Card) uint32 {
	if len(cards) < 5 || len(cards) > 7 {
		return 0
	}
	var suits [4]uint16
	for _, c := range cards {
		if c >= numCards {
			return 0
		}
		s, bit := c/13, uint16(1)<<(c%13)
		if suits[s]&bit != 0 {
			return 0
		}
		suits[s] |= bit
	}
	a, b, c, d := suits[0], suits[1], suits[2], suits[3]
	all := a | b | c | d

	var flush uint16
	for _, m := range suits {
		if bits.OnesCount16(m) >= 5 { // at most one suit can have five of seven
			flush = m
		}
	}
	if flush != 0 {
		if top := straightTop(flush); top >= 0 {
			return catStraightFlush<<20 | uint32(top)<<16
		}
	}
	atLeast2 := a&b | a&c | a&d | b&c | b&d | c&d
	atLeast3 := a&b&c | a&b&d | a&c&d | b&c&d
	quads := a & b & c & d
	if quads != 0 {
		q := top1(quads)
		return catQuads<<20 | kickers(all&^(1<<q), 1, q, 1)
	}
	if atLeast3 != 0 {
		t := top1(atLeast3)
		if rest := atLeast2 &^ (1 << t); rest != 0 {
			return catFullHouse<<20 | t<<16 | top1(rest)<<12
		}
	}
	if flush != 0 {
		return catFlush<<20 | kickers(flush, 5, 0, 0)
	}
	if top := straightTop(all); top >= 0 {
		return catStraight<<20 | uint32(top)<<16
	}
	if atLeast3 != 0 {
		t := top1(atLeast3)
		return catTrips<<20 | kickers(all&^(1<<t), 2, t, 1)
	}
	if atLeast2 != 0 {
		p := top1(atLeast2)
		if rest := atLeast2 &^ (1 << p); rest != 0 {
			q := top1(rest)
			return catTwoPair<<20 | kickers(all&^(1<<p|1<<q), 1, p<<4|q, 2)
		}
		return catPair<<20 | kickers(all&^(1<<p), 3, p, 1)
	}
	return catHighCard<<20 | kickers(all, 5, 0, 0)
}

func top1(m uint16) uint32 { return uint32(bits.Len16(m) - 1) }

// kickers appends the n highest ranks of m as nibbles after the `used` nibbles already in
// prefix, and left-aligns the result to five nibbles.
func kickers(m uint16, n int, prefix uint32, used int) uint32 {
	for i := 0; i < n; i++ {
		r := top1(m)
		m &^= 1 << r
		prefix = prefix<<4 | r
	}
	return prefix << (4 * (5 - used - n))
}

// straightTop returns the highest rank of the best straight in m, or -1.
func straightTop(m uint16) int {
	x := m<<1 | m>>12&1 // bit 0 = low ace, bit r+1 = rank r
	x &= x >> 1 & (x >> 2) & (x >> 3) & (x >> 4)
	if x == 0 {
		return -1
	}
	return bits.Len16(x) - 1 + 3 // lowest card is at bit i => top card has rank i+4-1
}

// Evaluate finds the best five-card hand in 5..7 distinct cards. Higher score wins, equal
// scores tie. best is ordered by significance (e.g. trips before the pair) and does not depend
// on input order. Invalid input (count, range, duplicates) yields 0, nil, "".
func Evaluate(cards []Card) (score uint32, best []Card, name string) {
	score = Score(cards)
	if score == 0 {
		return 0, nil, ""
	}
	var n [5]uint32
	for i := range n {
		n[i] = score >> (16 - 4*i) & 15
	}
	want := n
	flush := false
	switch cat := score >> 20; cat {
	case catStraightFlush, catStraight:
		flush = cat == catStraightFlush
		for i := range want {
			want[i] = (n[0] + 13 - uint32(i)) % 13 // the wheel wraps to the ace
		}
		switch {
		case !flush:
			name = "Straight, " + rankNames[n[0]] + " High"
		case n[0] == 12:
			name = "Royal Flush"
		default:
			name = "Straight Flush, " + rankNames[n[0]] + " High"
		}
	case catQuads:
		want = [5]uint32{n[0], n[0], n[0], n[0], n[1]}
		name = "Four of a Kind, " + plural(n[0])
	case catFullHouse:
		want = [5]uint32{n[0], n[0], n[0], n[1], n[1]}
		name = "Full House, " + plural(n[0]) + " over " + plural(n[1])
	case catFlush:
		flush = true
		name = "Flush, " + rankNames[n[0]] + " High"
	case catTrips:
		want = [5]uint32{n[0], n[0], n[0], n[1], n[2]}
		name = "Three of a Kind, " + plural(n[0])
	case catTwoPair:
		want = [5]uint32{n[0], n[0], n[1], n[1], n[2]}
		name = "Two Pair, " + plural(n[0]) + " and " + plural(n[1])
	case catPair:
		want = [5]uint32{n[0], n[0], n[1], n[2], n[3]}
		name = "Pair of " + plural(n[0])
	default:
		name = "High Card, " + rankNames[n[0]]
	}

	pool := slices.Clone(cards)
	if flush {
		var count [4]int
		for _, c := range pool {
			count[c/13]++
		}
		pool = slices.DeleteFunc(pool, func(c Card) bool { return count[c/13] < 5 })
	}
	slices.Sort(pool)
	slices.Reverse(pool) // spades first among equal ranks
	best = make([]Card, 0, 5)
	for _, r := range want {
		i := slices.IndexFunc(pool, func(c Card) bool { return uint32(c%13) == r })
		best = append(best, pool[i])
		pool = slices.Delete(pool, i, i+1)
	}
	return score, best, name
}
