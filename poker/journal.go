package poker

import (
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/engine"
)

// Event is one step in the life of a private table. Events are a by-product of executing the
// rules: they are not part of the chain state, and replaying the chain yields the same ones.
type Event struct {
	Kind    string // see docs/PROTOCOL.md, "Private game history"
	Hand    uint64 // 0 between hands
	Seat    int    // -1 when no seat is meant
	Addr    crypto.Address
	Amount  uint64
	Text    string
	Cards   []engine.Card
	AllIn   bool
	Players []EventPlayer // for "hand" and "end"
}

type EventPlayer struct {
	Seat  int
	Addr  crypto.Address
	Stack uint64
}

// note records an event of a private table. Like every other change it is dropped with the
// table copy if the transaction fails.
func (t *Table) note(e Event) {
	if t.Room == nil {
		return
	}
	if t.Hand.Live() || e.Hand != 0 {
		e.Hand = t.HandNo
	}
	t.events = append(t.events, e)
}

func (t *Table) noteSeat(kind string, seat int, amount uint64) {
	e := Event{Kind: kind, Seat: seat, Amount: amount}
	if s := t.Seats[seat]; s != nil {
		e.Addr = s.Addr
	}
	if h := t.Hand; h.Live() {
		if k := h.Index(seat); k >= 0 {
			e.AllIn = h.E.Players[k].AllIn
		}
	}
	t.note(e)
}

func (t *Table) noteHand(kind string, stacks func(k int) uint64) {
	e := Event{Kind: kind, Hand: t.HandNo, Seat: -1}
	for k, p := range t.Hand.E.Players {
		e.Players = append(e.Players, EventPlayer{p.Seat, t.Hand.Addrs[k], stacks(k)})
	}
	t.note(e)
}

// TakeEvents returns and clears the events since the last commit. Only the chain calls it, on
// a table that is about to be committed.
func (t *Table) TakeEvents() []Event {
	e := t.events
	t.events = nil
	return e
}
