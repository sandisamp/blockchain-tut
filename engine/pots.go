package engine

import (
	"errors"
	"fmt"
	"slices"
)

// Pots returns the main pot followed by side pots, computed from everything committed so far
// (including the current street). Only all-in players cap a pot: a live player with chips behind
// can still match, so is listed as eligible for every pot. Folded players' chips are dead money
// in the pots they reached. Neighbouring pots with the same eligible seats are merged.
func (h *Hand) Pots() []Pot {
	pots := []Pot{}
	var levels []uint64
	var top uint64
	for _, p := range h.Players {
		top = max(top, p.Committed)
		if p.AllIn && !p.Folded {
			levels = append(levels, p.Committed)
		}
	}
	levels = append(levels, top)
	slices.Sort(levels)
	levels = slices.Compact(levels)

	var prev uint64
	for _, lvl := range levels {
		var amount uint64
		eligible := []int{}
		for _, p := range h.Players {
			amount += min(p.Committed, lvl) - min(p.Committed, prev)
			if !p.Folded && (!p.AllIn || p.Committed >= lvl) {
				eligible = append(eligible, p.Seat)
			}
		}
		prev = lvl
		if amount == 0 {
			continue
		}
		// Dead money nobody live can contest separately joins the pot below it.
		if n := len(pots); n > 0 && (len(eligible) == 0 || slices.Equal(eligible, pots[n-1].Eligible)) {
			pots[n-1].Amount += amount
			continue
		}
		pots = append(pots, Pot{Amount: amount, Eligible: eligible})
	}
	return pots
}

// refundUncalled gives the part of the largest live bet that nobody matched back to its owner.
func (h *Hand) refundUncalled() {
	top := -1
	for i := range h.Players {
		if !h.Players[i].Folded && (top < 0 || h.Players[i].Committed > h.Players[top].Committed) {
			top = i
		}
	}
	if top < 0 {
		return
	}
	var second uint64
	for i := range h.Players {
		if i != top {
			second = max(second, h.Players[i].Committed)
		}
	}
	p := &h.Players[top]
	if p.Committed <= second {
		return
	}
	back := min(p.Committed-second, p.StreetBet)
	if back == 0 {
		return
	}
	p.Committed -= back
	p.StreetBet -= back
	p.Stack += back
	p.AllIn = false // has chips again
}

// winUncontested ends the hand when a single live player is left.
func (h *Hand) winUncontested() {
	h.refundUncalled()
	h.clearStreet()
	h.Phase = PhaseComplete
	h.Payouts = []Payout{}
	var pot uint64
	for _, p := range h.Players {
		pot += p.Committed
	}
	for i := range h.Players {
		p := &h.Players[i]
		if !p.Folded {
			p.Stack += pot
			h.Payouts = append(h.Payouts, Payout{Seat: p.Seat, Amount: pot, Best: []Card{}})
			return
		}
	}
}

// Showdown settles the hand. hole must hold the cards of exactly the non-folded seats.
func (h *Hand) Showdown(hole map[int][2]Card) error {
	if err := h.check(); err != nil {
		return err
	}
	if h.Phase != PhaseShowdown {
		return errors.New("engine: not at showdown")
	}
	live := h.Live()
	if len(hole) != len(live) {
		return fmt.Errorf("engine: showdown needs the cards of %d seats, got %d", len(live), len(hole))
	}
	seen, err := addCards(0, h.Board)
	if err != nil {
		return err
	}
	type result struct {
		score uint32
		best  []Card
		name  string
		won   uint64
	}
	results := make([]result, len(live)) // parallel to live
	for i, seat := range live {
		cards, ok := hole[seat]
		if !ok {
			return fmt.Errorf("engine: showdown is missing the cards of seat %d", seat)
		}
		if seen, err = addCards(seen, cards[:]); err != nil {
			return err
		}
		r := &results[i]
		r.score, r.best, r.name = Evaluate(append(cards[:], h.Board...))
	}

	// Order of the odd chips: clockwise from the first seat left of the button.
	first := 0
	for first < len(live) && live[first] <= h.Button {
		first++
	}
	for _, pot := range h.Pots() {
		var best uint32
		var winners []int // indexes in live
		for k := range live {
			i := (first + k) % len(live)
			if !slices.Contains(pot.Eligible, live[i]) || results[i].score < best {
				continue
			}
			if results[i].score > best {
				best, winners = results[i].score, winners[:0]
			}
			winners = append(winners, i)
		}
		if len(winners) == 0 {
			return errors.New("engine: pot without an eligible seat")
		}
		n := uint64(len(winners))
		for k, i := range winners {
			results[i].won += pot.Amount / n
			if uint64(k) < pot.Amount%n {
				results[i].won++
			}
		}
	}

	n := h.clone()
	n.Phase = PhaseComplete
	n.Payouts = []Payout{}
	for i, seat := range live {
		if r := results[i]; r.won > 0 {
			n.Players[n.index(seat)].Stack += r.won
			n.Payouts = append(n.Payouts, Payout{Seat: seat, Amount: r.won, HandName: r.name, Best: r.best})
		}
	}
	*h = *n
	return nil
}
