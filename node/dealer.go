package node

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"log"
	"math/rand/v2"
	"slices"

	"github.com/sandisamp/blockchain-tut/chain"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/engine"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

// Dealer owns the shuffles. A deck is a pure function of (secret seed, genesis, table, hand),
// so a restarted node continues a hand with the same cards. Including the genesis hash means
// a wiped chain that keeps its key files never repeats an earlier, already revealed deck.
type Dealer struct {
	key     *crypto.Key
	seed    [32]byte
	genesis crypto.Hash
	jobs    map[uint64]dealJob
}

type dealJob struct {
	hand  uint64
	seq   uint32
	start bool
	dueMs uint64
}

func NewDealer(key *crypto.Key, seed [32]byte, genesis crypto.Hash) *Dealer {
	return &Dealer{key: key, seed: seed, genesis: genesis, jobs: map[uint64]dealJob{}}
}

func (d *Dealer) mac(domain string, table, hand, i uint64) (out [32]byte) {
	m := hmac.New(sha256.New, d.seed[:])
	m.Write([]byte(domain))
	m.Write(d.genesis[:])
	var b [24]byte
	binary.BigEndian.PutUint64(b[0:], table)
	binary.BigEndian.PutUint64(b[8:], hand)
	binary.BigEndian.PutUint64(b[16:], i)
	m.Write(b[:])
	m.Sum(out[:0])
	return
}

// deck is a Fisher-Yates shuffle driven by an HMAC stream with rejection sampling.
func (d *Dealer) deck(table, hand uint64) (cards [52]uint8) {
	var buf []byte
	var block uint64
	next := func() uint32 {
		if len(buf) == 0 {
			b := d.mac(crypto.DomainDeckRNG, table, hand, block)
			buf, block = b[:], block+1
		}
		v := binary.BigEndian.Uint32(buf)
		buf = buf[4:]
		return v
	}
	uniform := func(n uint32) uint32 {
		limit := uint32((uint64(1)<<32)/uint64(n)*uint64(n) - 1) // largest accepted value
		for {
			if v := next(); v <= limit {
				return v % n
			}
		}
	}
	for i := range cards {
		cards[i] = uint8(i)
	}
	for i := len(cards) - 1; i > 0; i-- {
		j := uniform(uint32(i + 1))
		cards[i], cards[j] = cards[j], cards[i]
	}
	return
}

// reveal opens the card at a deck index.
func (d *Dealer) reveal(table, hand uint64, index int) types.CardReveal {
	return types.CardReveal{Card: d.deck(table, hand)[index], Salt: d.mac(crypto.DomainDeckSalt, table, hand, uint64(index))}
}

// Hole returns the hole cards of addr in the table's current hand. This is the only way
// hole cards leave the dealer before showdown; callers must have authenticated addr.
func (d *Dealer) Hole(t *poker.Table, addr crypto.Address) (seat, k int, cards [2]types.CardReveal, ok bool) {
	if t == nil || t.Hand == nil {
		return
	}
	if k = slices.Index(t.Hand.Addrs, addr); k < 0 {
		return
	}
	cards = [2]types.CardReveal{d.reveal(t.ID, t.Hand.No, 2*k), d.reveal(t.ID, t.Hand.No, 2*k+1)}
	return t.Hand.E.Players[k].Seat, k, cards, true
}

// commitments covers n players' hole cards and the board.
func (d *Dealer) commitments(table, hand uint64, n int) []crypto.Hash {
	deck := d.deck(table, hand)
	out := make([]crypto.Hash, 2*n+5)
	for i := range out {
		out[i] = crypto.CardCommitment(table, hand, uint8(i), deck[i], d.mac(crypto.DomainDeckSalt, table, hand, uint64(i)))
	}
	return out
}

// payload is what the dealer owes this table now, or nil.
func (d *Dealer) payload(t *poker.Table, clock uint64) types.Payload {
	h := t.Hand
	if !h.Live() {
		if t.NextHandMs == 0 || clock < t.NextHandMs {
			return nil
		}
		no := t.HandNo + 1
		return &types.DealStart{Table: t.ID, Hand: no, Commitments: d.commitments(t.ID, no, len(t.Eligible()))}
	}
	switch h.E.Phase {
	case engine.PhaseAwaitBoard:
		p := &types.DealBoard{Table: t.ID, Hand: h.No}
		first := 2*len(h.E.Players) + len(h.E.Board)
		for i := 0; i < h.E.NeedBoard(); i++ {
			p.Cards = append(p.Cards, d.reveal(t.ID, h.No, first+i))
		}
		return p
	case engine.PhaseShowdown:
		p := &types.DealShowdown{Table: t.ID, Hand: h.No}
		for _, seat := range h.E.Live() {
			k := h.Index(seat)
			p.Seats = append(p.Seats, types.SeatReveal{Seat: uint8(seat), Cards: [2]types.CardReveal{
				d.reveal(t.ID, h.No, 2*k), d.reveal(t.ID, h.No, 2*k+1)}})
		}
		return p
	}
	return nil
}

// Step submits whatever is due. Reveals wait pace() ms after they become possible so that
// clients can animate the previous street. mayStart gates new hands only; a hand in progress
// is always finished.
func (d *Dealer) Step(c *chain.Chain, nowMs uint64, mayStart func(*poker.Table) bool, pace func() uint64) {
	clock := c.ClockAt(nowMs)
	tables := c.Tables()
	for _, t := range tables {
		var j dealJob
		if h := t.Hand; h.Live() {
			if h.E.Phase == engine.PhaseBetting {
				continue
			}
			j = dealJob{hand: h.No, seq: h.Seq}
		} else {
			if t.NextHandMs == 0 || clock < t.NextHandMs || !mayStart(t) {
				continue
			}
			j = dealJob{hand: t.HandNo + 1, start: true}
		}
		old, ok := d.jobs[t.ID]
		if !ok || old.hand != j.hand || old.seq != j.seq || old.start != j.start {
			j.dueMs = nowMs
			if !j.start {
				j.dueMs += pace()
			}
			d.jobs[t.ID] = j
			old = j
		}
		if nowMs < old.dueMs {
			continue
		}
		old.dueMs = nowMs + 400 // retry interval if this submission does not get included
		d.jobs[t.ID] = old
		p := d.payload(t, clock)
		if p == nil {
			continue
		}
		if _, err := c.SubmitWith(d.key, p, nowMs); err != nil {
			log.Printf("dealer: table %d hand %d %s: %v", t.ID, j.hand, p.Type(), err)
		}
	}
	if len(d.jobs) > 2*len(tables)+16 {
		clear(d.jobs) // forget deleted tables; at worst one reveal is re-paced
	}
}

func defaultPace() uint64 { return 700 + rand.Uint64N(500) }
