package engine

import (
	"errors"
	"fmt"
	"math"
	"math/bits"
	"slices"
)

// MaxPlayers bounds both the number of players in a hand and the seat indexes (0..MaxPlayers-1).
const MaxPlayers = 10

// NewHand posts the blinds and returns a hand waiting for its first decision, or already in
// PhaseAwaitBoard when the blinds leave nothing to decide. Players may be given in any order.
func NewHand(cfg Config, players []PlayerIn) (*Hand, error) {
	if cfg.SmallBlind == 0 || cfg.BigBlind < cfg.SmallBlind {
		return nil, errors.New("engine: blinds must satisfy 0 < small <= big")
	}
	if len(players) < 2 || len(players) > MaxPlayers {
		return nil, fmt.Errorf("engine: need 2 to %d players, got %d", MaxPlayers, len(players))
	}
	h := &Hand{
		SmallBlind: cfg.SmallBlind,
		BigBlind:   cfg.BigBlind,
		Button:     cfg.Button,
		Board:      []Card{},
		ToAct:      -1,
		CurrentBet: cfg.BigBlind,
		MinRaise:   cfg.BigBlind,
		Players:    make([]Player, 0, len(players)),
		Payouts:    []Payout{},
	}
	var total uint64
	for _, p := range players {
		if p.Seat < 0 || p.Seat >= MaxPlayers {
			return nil, fmt.Errorf("engine: seat %d out of range", p.Seat)
		}
		if p.Stack == 0 {
			return nil, fmt.Errorf("engine: seat %d has no chips", p.Seat)
		}
		var carry uint64
		if total, carry = bits.Add64(total, p.Stack, 0); carry != 0 {
			return nil, errors.New("engine: total chips overflow")
		}
		h.Players = append(h.Players, Player{Seat: p.Seat, Stack: p.Stack})
	}
	slices.SortFunc(h.Players, func(a, b Player) int { return a.Seat - b.Seat })
	for i := 1; i < len(h.Players); i++ {
		if h.Players[i].Seat == h.Players[i-1].Seat {
			return nil, fmt.Errorf("engine: seat %d used twice", h.Players[i].Seat)
		}
	}
	button := h.index(cfg.Button)
	if button < 0 {
		return nil, fmt.Errorf("engine: button seat %d is not dealt in", cfg.Button)
	}
	n := len(h.Players)
	sb := (button + 1) % n
	if n == 2 {
		sb = button
	}
	bb := (sb + 1) % n
	h.SBSeat, h.BBSeat = h.Players[sb].Seat, h.Players[bb].Seat
	h.Players[sb].put(cfg.SmallBlind)
	h.Players[bb].put(cfg.BigBlind)
	if n > 2 { // heads-up everybody pays a blind anyway
		for i := range h.Players {
			if p := &h.Players[i]; i != bb && slices.Contains(cfg.Posts, p.Seat) {
				p.put(cfg.BigBlind - p.StreetBet)
			}
		}
	}
	h.advance(bb)
	return h, nil
}

// Apply performs an action for the seat whose turn it is. On error the state is unchanged.
func (h *Hand) Apply(seat int, a Action) error {
	i, err := h.turn(seat)
	if err != nil {
		return err
	}
	legal := h.legal(i)
	n := h.clone()
	p := &n.Players[i]
	switch a.Kind {
	case Fold:
		p.Folded = true
	case Check:
		if !legal.CanCheck {
			return fmt.Errorf("engine: cannot check, %d to call", legal.CallAmount)
		}
	case Call:
		if legal.CanCheck {
			return errors.New("engine: nothing to call")
		}
		p.put(legal.CallAmount)
	case Raise:
		if !legal.CanRaise {
			return errors.New("engine: raising is not allowed")
		}
		if a.Amount < legal.MinRaiseTo || a.Amount > legal.MaxRaiseTo {
			return fmt.Errorf("engine: raise to %d outside %d..%d", a.Amount, legal.MinRaiseTo, legal.MaxRaiseTo)
		}
		p.put(a.Amount - p.StreetBet)
		if inc := a.Amount - n.CurrentBet; inc >= n.MinRaise {
			n.MinRaise = inc
			for j := range n.Players {
				n.Players[j].Acted = false
			}
		}
		n.CurrentBet = a.Amount
	default:
		return fmt.Errorf("engine: unknown action %d", a.Kind)
	}
	p.Acted = true
	n.advance(i)
	*h = *n
	return nil
}

// ForceFold folds the seat whose turn it is (timeout).
func (h *Hand) ForceFold(seat int) error { return h.Apply(seat, Action{Kind: Fold}) }

// LegalActions describes what seat may do now; folding is always possible on one's turn.
// It is the zero value when it is not the seat's turn.
func (h *Hand) LegalActions(seat int) Legal {
	i, err := h.turn(seat)
	if err != nil {
		return Legal{}
	}
	return h.legal(i)
}

func (h *Hand) legal(i int) Legal {
	p := &h.Players[i]
	l := Legal{CanCheck: p.StreetBet >= h.CurrentBet}
	if !l.CanCheck {
		l.CallAmount = min(h.CurrentBet-p.StreetBet, p.Stack)
	}
	maxTo := p.StreetBet + p.Stack
	if maxTo <= h.CurrentBet {
		return l
	}
	// A player who already acted may raise again only when facing at least a full raise since
	// then (one full raise, which clears Acted, or several short all-ins adding up to one).
	// StreetBet is exactly the bet level at that player's last action.
	if p.Acted && h.CurrentBet-p.StreetBet < h.MinRaise {
		return l
	}
	// Raising needs somebody who could respond.
	if !slices.ContainsFunc(h.Players, func(o Player) bool { return o.Seat != p.Seat && !o.Folded && !o.AllIn }) {
		return l
	}
	l.CanRaise = true
	l.MaxRaiseTo = maxTo
	l.MinRaiseTo = maxTo
	if maxTo-h.CurrentBet > h.MinRaise {
		l.MinRaiseTo = h.CurrentBet + h.MinRaise
	}
	return l
}

// NeedBoard is the number of cards DealBoard expects, 0 when it is not expected.
func (h *Hand) NeedBoard() int {
	switch {
	case h.Phase != PhaseAwaitBoard || h.Street >= River:
		return 0
	case h.Street == Preflop:
		return 3
	}
	return 1
}

// DealBoard adds the next street's cards and opens its betting round, or passes straight on
// when no more betting is possible.
func (h *Hand) DealBoard(cards []Card) error {
	if err := h.check(); err != nil {
		return err
	}
	need := h.NeedBoard()
	if need == 0 {
		return errors.New("engine: no board cards expected")
	}
	if len(cards) != need {
		return fmt.Errorf("engine: need %d board cards, got %d", need, len(cards))
	}
	seen, err := addCards(0, h.Board)
	if err != nil {
		return err
	}
	if _, err = addCards(seen, cards); err != nil {
		return err
	}
	n := h.clone()
	n.Board = append(slices.Clone(h.Board), cards...)
	n.Street++
	n.Phase = PhaseBetting
	// The button's own slot is a valid starting point even though it acts last. Button is
	// checked to be a player.
	n.advance(n.index(n.Button))
	*h = *n
	return nil
}

// Live returns the non-folded seats, ascending.
func (h *Hand) Live() []int {
	live := []int{}
	for _, p := range h.Players {
		if !p.Folded {
			live = append(live, p.Seat)
		}
	}
	return live
}

// advance hands the turn to the next player after index `from` who still has a decision, or
// closes the betting round.
func (h *Hand) advance(from int) {
	h.ToAct = -1
	live, able, last := 0, 0, -1
	for i, p := range h.Players {
		if p.Folded {
			continue
		}
		live++
		if !p.AllIn {
			able++
			last = i
		}
	}
	if live <= 1 {
		h.winUncontested()
		return
	}
	open := able > 1
	if able == 1 { // a lone player decides only while somebody's all-in is still uncovered
		for _, p := range h.Players {
			open = open || !p.Folded && p.StreetBet > h.Players[last].StreetBet
		}
	}
	if open {
		for k := 1; k <= len(h.Players); k++ {
			p := &h.Players[(from+k)%len(h.Players)]
			if !p.Folded && !p.AllIn && (!p.Acted || p.StreetBet < h.CurrentBet) {
				h.ToAct = p.Seat
				return
			}
		}
	}
	h.refundUncalled()
	h.clearStreet()
	h.Phase = PhaseAwaitBoard
	if h.Street >= River {
		h.Phase = PhaseShowdown
	}
}

func (h *Hand) clearStreet() {
	h.CurrentBet = 0
	h.MinRaise = h.BigBlind
	for i := range h.Players {
		h.Players[i].StreetBet = 0
		h.Players[i].Acted = false
	}
}

// put moves up to amount chips from the stack into the pot.
func (p *Player) put(amount uint64) {
	amount = min(amount, p.Stack)
	p.Stack -= amount
	p.StreetBet += amount
	p.Committed += amount
	p.AllIn = p.Stack == 0
}

// clone copies the hand for a mutation. Board and Payouts are never modified in place, so a
// plain struct copy of a Hand is also a valid snapshot.
func (h *Hand) clone() *Hand {
	n := *h
	n.Players = slices.Clone(h.Players)
	return &n
}

func (h *Hand) index(seat int) int {
	return slices.IndexFunc(h.Players, func(p Player) bool { return p.Seat == seat })
}

// turn returns the player index of seat if it may act now.
func (h *Hand) turn(seat int) (int, error) {
	if err := h.check(); err != nil {
		return -1, err
	}
	if h.Phase != PhaseBetting {
		return -1, errors.New("engine: no action expected")
	}
	if seat != h.ToAct {
		return -1, fmt.Errorf("engine: seat %d acts now, not seat %d", h.ToAct, seat)
	}
	return h.index(seat), nil
}

// addCards adds cards to a set, rejecting invalid and duplicate ones.
func addCards(set uint64, cards []Card) (uint64, error) {
	for _, c := range cards {
		if c >= numCards {
			return 0, fmt.Errorf("engine: invalid card %d", uint8(c))
		}
		if set>>c&1 != 0 {
			return 0, fmt.Errorf("engine: duplicate card %s", c)
		}
		set |= 1 << c
	}
	return set, nil
}

var errState = errors.New("engine: corrupt hand state")

// check verifies the invariants the other methods rely on, so that a hand loaded from bad JSON
// gives an error rather than a panic or wrapped arithmetic.
func (h *Hand) check() error {
	if h == nil || len(h.Players) < 2 || len(h.Players) > MaxPlayers ||
		h.SmallBlind == 0 || h.BigBlind < h.SmallBlind || h.MinRaise == 0 ||
		h.Phase > PhaseComplete || h.Street > River {
		return errState
	}
	if boardLen := [...]int{0, 3, 4, 5}[h.Street]; len(h.Board) != boardLen {
		return errState
	}
	if _, err := addCards(0, h.Board); err != nil {
		return errState
	}
	if h.Phase == PhaseComplete {
		return nil // nothing can change any more
	}
	if h.Phase == PhaseAwaitBoard && h.Street == River || h.Phase == PhaseShowdown && h.Street != River {
		return errState
	}
	left := uint64(math.MaxUint64)
	live := 0
	button, actor := false, false
	for i := range h.Players {
		p := &h.Players[i]
		if p.Seat < 0 || p.Seat >= MaxPlayers || i > 0 && p.Seat <= h.Players[i-1].Seat ||
			p.StreetBet > p.Committed || p.StreetBet > h.CurrentBet || p.Stack > left {
			return errState
		}
		left -= p.Stack
		if p.Committed > left {
			return errState
		}
		left -= p.Committed
		button = button || p.Seat == h.Button
		if p.Folded {
			continue
		}
		live++
		if p.AllIn != (p.Stack == 0) {
			return errState
		}
		actor = actor || p.Seat == h.ToAct && !p.AllIn
	}
	if live < 2 || !button || actor != (h.Phase == PhaseBetting) || !actor && h.ToAct != -1 {
		return errState
	}
	return nil
}
