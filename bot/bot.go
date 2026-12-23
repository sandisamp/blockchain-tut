// Package bot chooses believable No-Limit Hold'em actions for test opponents. It looks only at
// its own hole cards and the public hand state. It is client-side code, never consensus code, so
// floats and randomness are fine here.
package bot

import (
	"math/rand/v2"
	"slices"

	"github.com/sandisamp/blockchain-tut/engine"
)

// View is everything the bot knows.
type View struct {
	Hand *engine.Hand
	Seat int
	Hole [2]engine.Card
}

// Style is the bot's personality; every field is 0..100 (values outside are clamped).
type Style struct{ Tight, Aggression, Bluff int }

const samples = 400

// preflopPct[c1][c2] is the share of starting hands (0..1) that the two cards beat: ~1 for aces.
var preflopPct = buildPreflop()

// chen is Bill Chen's starting hand formula, times two, with a small rank tiebreak.
func chen(a, b engine.Card) float64 {
	hi, lo := int(a%13), int(b%13)
	if hi < lo {
		hi, lo = lo, hi
	}
	var s float64
	switch hi {
	case 12:
		s = 20
	case 11:
		s = 16
	case 10:
		s = 14
	case 9:
		s = 12
	default:
		s = float64(hi + 2)
	}
	tie := float64(hi)/100 + float64(lo)/1000
	if hi == lo {
		return max(2*s, 10) + tie
	}
	if a/13 == b/13 {
		s += 4
	}
	switch gap := hi - lo - 1; gap {
	case 0:
	case 1, 2:
		s -= float64(2 * gap)
	case 3:
		s -= 8
	default:
		s -= 10
	}
	if hi-lo <= 2 && hi < 10 {
		s += 2
	}
	return s + tie
}

func buildPreflop() (pct [52][52]float64) {
	var all []float64
	for a := engine.Card(0); a < 52; a++ {
		for b := engine.Card(0); b < a; b++ {
			all = append(all, chen(a, b))
		}
	}
	slices.Sort(all)
	for a := engine.Card(0); a < 52; a++ {
		for b := engine.Card(0); b < a; b++ {
			i, _ := slices.BinarySearch(all, chen(a, b)+1e-9)
			pct[a][b] = float64(i) / float64(len(all))
			pct[b][a] = pct[a][b]
		}
	}
	return pct
}

type player struct {
	h     *engine.Hand
	hole  [2]engine.Card
	rng   *rand.Rand
	legal engine.Legal

	tight, aggr, bluff float64 // 0..1

	streetBet, stack uint64
	pot              float64 // everything in the middle, all bets included
	call             float64
	rivals           int // live opponents
	behind           int // opponents who can still act after us on this street
}

// Decide returns a legal action for v.Seat. When it is not that seat's turn it returns Fold.
func Decide(v View, st Style, rng *rand.Rand) engine.Action {
	if v.Hand == nil {
		return engine.Action{Kind: engine.Fold}
	}
	l := v.Hand.LegalActions(v.Seat)
	if !l.CanCheck && l.CallAmount == 0 {
		return engine.Action{Kind: engine.Fold}
	}
	if rng == nil {
		rng = rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
	}
	p := &player{
		h: v.Hand, hole: v.Hole, rng: rng, legal: l, call: float64(l.CallAmount),
		tight: unit(st.Tight), aggr: unit(st.Aggression), bluff: unit(st.Bluff),
	}
	if v.Hole[0] >= 52 || v.Hole[1] >= 52 || v.Hole[0] == v.Hole[1] ||
		slices.Contains(v.Hand.Board, v.Hole[0]) || slices.Contains(v.Hand.Board, v.Hole[1]) {
		return p.passive(false) // unknown cards: never invest
	}
	for _, o := range v.Hand.Players {
		p.pot += float64(o.Committed)
		switch {
		case o.Seat == v.Seat:
			p.streetBet, p.stack = o.StreetBet, o.Stack
		case !o.Folded:
			p.rivals++
			if !o.AllIn && !o.Acted {
				p.behind++
			}
		}
	}
	if v.Hand.Street == engine.Preflop {
		return p.preflop()
	}
	return p.postflop()
}

func unit(v int) float64 { return float64(min(max(v, 0), 100)) / 100 }

func (p *player) chance(prob float64) bool { return p.rng.Float64() < prob }

// passive checks when free, otherwise calls or folds.
func (p *player) passive(call bool) engine.Action {
	switch {
	case p.legal.CanCheck:
		return engine.Action{Kind: engine.Check}
	case call:
		return engine.Action{Kind: engine.Call}
	}
	return engine.Action{Kind: engine.Fold}
}

// raiseTo turns a wished-for total street bet into a legal, natural looking raise, falling back
// to a check or call when raising is not allowed.
func (p *player) raiseTo(target float64) engine.Action {
	if !p.legal.CanRaise {
		return p.passive(true)
	}
	lo, hi := p.legal.MinRaiseTo, p.legal.MaxRaiseTo
	to := hi
	// Leaving only a few chips behind looks odd: shove instead.
	if target < float64(hi)*0.8 {
		sb := max(p.h.SmallBlind, 1)
		to = uint64(max(target, 0))
		to -= to % sb
		if to < lo {
			to = lo
			if r := lo % sb; r != 0 && hi-lo > sb-r {
				to = lo + sb - r
			}
		}
		to = min(to, hi)
	}
	return engine.Action{Kind: engine.Raise, Amount: to}
}

func (p *player) preflop() engine.Action {
	bb := float64(p.h.BigBlind)
	bet := float64(p.h.CurrentBet)
	// A little noise keeps the ranges from being a hard line.
	hand := preflopPct[p.hole[0]][p.hole[1]] + p.rng.NormFloat64()*0.025
	limpers := 0
	for _, o := range p.h.Players {
		if o.Acted && !o.Folded && o.StreetBet >= p.h.BigBlind {
			limpers++
		}
	}

	if p.h.CurrentBet <= p.h.BigBlind { // nobody raised yet
		// Share of hands to open: ~15% (tight, early) to ~75% (loose, last or heads-up).
		width := 0.62 - 0.32*p.tight - 0.07*float64(p.behind) - 0.04*float64(limpers)
		if len(p.h.Players) == 2 {
			width += 0.2
		}
		width = max(width, 0.12)
		size := bb * (2.2 + 0.8*p.rng.Float64() + float64(limpers))
		switch {
		case hand > 1-width:
			slow := p.legal.CanCheck && hand > 0.97 && p.chance(0.15)
			if !slow && p.chance(0.55+0.45*p.aggr) {
				return p.raiseTo(size)
			}
			return p.passive(true)
		case p.behind <= 2 && p.chance(0.2*p.bluff):
			return p.raiseTo(size) // steal
		case p.h.CurrentBet-p.streetBet <= p.h.BigBlind/2 || hand > 1-width-0.15:
			return p.passive(hand > 0.25+0.35*p.tight) // complete the blind or limp
		}
		return p.passive(false)
	}

	// Facing a raise. Bigger raises, relative to our effective stack too, need better hands.
	price := p.call / (p.pot + p.call)
	risk := min(p.call/(20*bb), 1)
	need := 0.62 + 0.2*p.tight + 0.4*risk + 0.5*(price-0.33)
	if short := 5 - len(p.h.Players); short > 0 {
		need -= 0.08 * float64(short) // ranges are wider short-handed
	}
	need = min(max(need, 0.2), 0.95-0.06*(1-p.tight))
	reraise := bet * (2.6 + 0.8*p.rng.Float64())
	switch {
	case hand > 0.965 && !p.chance(0.15): // premium; sometimes only call as a trap
		return p.raiseTo(reraise)
	case hand > 0.90 && risk < 0.5 && p.chance(0.1+0.5*p.aggr):
		return p.raiseTo(reraise)
	case hand > need:
		return p.passive(true)
	case risk < 0.3 && hand > 0.3 && p.chance(0.1*p.bluff):
		return p.raiseTo(reraise)
	}
	return p.passive(false)
}

func (p *player) postflop() engine.Action {
	eq := p.equity()
	fair := 1 / float64(p.rivals+1)
	odds := p.call / (p.pot + p.call)
	river := p.h.Street == engine.River
	bb := float64(p.h.BigBlind)

	// How far above an average hand we are, 0..1.
	edge := (eq - fair) / (1 - fair)

	if p.legal.CanCheck {
		switch {
		case eq > 0.88 && !river && p.chance(0.25): // slow play a monster
			return p.passive(false)
		case edge > 0.32+0.12*p.tight && p.chance(0.55+0.4*p.aggr):
			return p.raiseTo(p.betSize(edge))
		case edge > 0.1 && p.chance(0.35*p.aggr): // thin value or semi-bluff
			return p.raiseTo(p.pot * (0.3 + 0.2*p.rng.Float64()))
		case p.rivals <= 2 && p.chance(0.05+(0.35-0.08*float64(p.behind))*p.bluff):
			return p.raiseTo(p.betSize(0.5 * p.rng.Float64()))
		}
		return p.passive(false)
	}

	// Facing a bet: opponents who bet hold better than random hands, more so for big bets.
	margin := 0.05 + 0.1*p.tight + 0.08*min(p.call/(10*bb), 1)
	if !river && p.call < float64(p.stack)/3 {
		margin -= 0.04 // implied odds
	}
	raiseTo := float64(p.h.CurrentBet) + p.betSize(edge)
	switch {
	case eq > 0.8 && p.chance(0.45+0.5*p.aggr):
		return p.raiseTo(raiseTo)
	case eq > odds+margin+0.25 && edge > 0.4 && p.chance(0.4*p.aggr):
		return p.raiseTo(raiseTo)
	case eq > odds+margin:
		return p.passive(true)
	case p.rivals == 1 && p.call < float64(p.stack)/4 && p.chance(0.12*p.bluff):
		return p.raiseTo(raiseTo)
	}
	return p.passive(false)
}

// betSize picks a familiar fraction of the pot, larger for stronger hands, with some jitter.
func (p *player) betSize(edge float64) float64 {
	fractions := [...]float64{0.33, 0.5, 0.66, 0.75, 1, 1.3}
	i := int(edge*4) + p.rng.IntN(3) - 1
	if p.chance(p.aggr * 0.3) {
		i++
	}
	i = min(max(i, 0), len(fractions)-1)
	return (p.pot + p.call) * fractions[i] * (0.94 + 0.12*p.rng.Float64())
}

// equity estimates our share of the pot at showdown by simulation. Opponents who put in more
// than a big blind are mostly given better than random starting hands.
func (p *player) equity() float64 {
	var deck [52]engine.Card
	n := 0
	for c := engine.Card(0); c < 52; c++ {
		if c != p.hole[0] && c != p.hole[1] && !slices.Contains(p.h.Board, c) {
			deck[n] = c
			n++
		}
	}
	// Weakest starting hand we expect of a rival, from the pot size per player.
	perPlayer := p.pot / float64(p.rivals+1) / float64(p.h.BigBlind)
	floor := min(0.12*perPlayer, 0.5)

	var won float64
	var mine, other [7]engine.Card
	mine[0], mine[1] = p.hole[0], p.hole[1]
	for range samples {
		top := n
		draw := func() engine.Card {
			i := p.rng.IntN(top)
			top--
			deck[i], deck[top] = deck[top], deck[i]
			return deck[top]
		}
		k := 2 + copy(mine[2:], p.h.Board)
		for ; k < 7; k++ {
			mine[k] = draw()
		}
		copy(other[2:], mine[2:])
		score := engine.Score(mine[:])
		ties, lost := 1, false
		for range p.rivals {
			for try := 0; ; try++ {
				other[0], other[1] = draw(), draw()
				if try == 2 || preflopPct[other[0]][other[1]] >= floor {
					break
				}
				top += 2 // put them back
			}
			if s := engine.Score(other[:]); s > score {
				lost = true
				break
			} else if s == score {
				ties++
			}
		}
		if !lost {
			won += 1 / float64(ties)
		}
	}
	return won / samples
}
