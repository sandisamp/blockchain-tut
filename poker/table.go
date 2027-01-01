// Package poker is the on-chain poker module: tables, escrow, hand lifecycle, deadlines and
// verification of the dealer's card reveals. Rules of play live in package engine.
//
// Everything here is executed by every node, so it is deterministic: time is the chain clock
// passed in by the caller, and there is no randomness, map-order dependence or I/O.
package poker

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/engine"
	"github.com/sandisamp/blockchain-tut/types"
)

// Timing rules in chain-clock milliseconds.
const (
	HandGapMs       = 6_000     // from the end of a hand to the next deal
	FirstHandMs     = 1_500     // from having two eligible players to the deal
	AwayTurnMs      = 5_000     // turn time for a player who already timed out in this hand
	DealerTimeoutMs = 30_000    // a hand is voided if the dealer owes cards for this long
	SitOutLimitMs   = 5_000     // after the hand, a sitting-out player is paid out and the seat freed
	BustedLimitMs   = 10_000    // same for a player with no chips, who can rebuy until then
	EmptyTableMs    = 600_000   // an empty user-created table is deleted
	ReturnMs        = 1_800_000 // how long a player who left must bring the same stack back
	maxReturns      = 100       // remembered leavers per table
	NoWake          = ^uint64(0)
)

// Bank moves chips between a wallet and table escrow. Every method checks for overflow and
// insufficient funds.
type Bank interface {
	ToEscrow(a crypto.Address, amount uint64) error
	FromEscrow(a crypto.Address, amount uint64) error
	// AdjustEscrow changes the escrow total when a finished hand moves chips between seats.
	AdjustEscrow(a crypto.Address, oldStack, newStack uint64) error
}

// Seat is an occupied seat. During a live hand Stack is the stack at hand start.
type Seat struct {
	Addr       crypto.Address `json:"addr"`
	Stack      uint64         `json:"stack"`
	SittingOut bool           `json:"sittingOut"`
	Leaving    bool           `json:"leaving"`
	Away       bool           `json:"away"`     // timed out and has not acted since
	AutoOut    bool           `json:"autoOut"`  // sitting out only because of a timeout: acting undoes it
	OutSince   uint64         `json:"outSince"` // clock when first sat out since the last hand dealt in
	Owes       bool           `json:"owes"`     // missed a hand or sat down mid-game: posts a big blind
	Played     bool           `json:"played"`   // was dealt in since sitting down
}

// Return remembers the stack a player left with, so that leaving cannot be used to take
// winnings off the table and carry on with a small stack.
type Return struct {
	Addr    crypto.Address `json:"addr"`
	Stack   uint64         `json:"stack"`
	UntilMs uint64         `json:"untilMs"`
}

type LastAction struct {
	Kind   string `json:"kind"`
	Amount uint64 `json:"amount"`
}

type Shown struct {
	Seat  int            `json:"seat"`
	Cards [2]engine.Card `json:"cards"`
}

// Hand wraps the engine state. Slices named per player are parallel to E.Players.
type Hand struct {
	No          uint64           `json:"no"`
	Seq         uint32           `json:"seq"`
	E           *engine.Hand     `json:"e"`
	DeadlineMs  uint64           `json:"deadlineMs"`
	Addrs       []crypto.Address `json:"addrs"`
	Start       []uint64         `json:"start"`
	Last        []LastAction     `json:"last"` // Kind "" = none
	Commitments []crypto.Hash    `json:"commitments"`
	Shown       []Shown          `json:"shown"`
	Voided      bool             `json:"voided"`
}

func (h *Hand) Live() bool { return h != nil && h.E.Phase != engine.PhaseComplete }

// Index returns the dealt-in position k of a seat, or -1.
func (h *Hand) Index(seat int) int {
	return slices.IndexFunc(h.E.Players, func(p engine.Player) bool { return p.Seat == seat })
}

type Table struct {
	ID         uint64         `json:"id"`
	Name       string         `json:"name"`
	SmallBlind uint64         `json:"smallBlind"`
	BigBlind   uint64         `json:"bigBlind"`
	MinBuyIn   uint64         `json:"minBuyIn"`
	MaxBuyIn   uint64         `json:"maxBuyIn"`
	TurnMs     uint32         `json:"turnMs"`
	Room       *types.Room    `json:"room"` // nil = public; never modified
	Creator    crypto.Address `json:"creator"`
	Permanent  bool           `json:"permanent"` // genesis table, never deleted
	Seats      []*Seat        `json:"seats"`     // length = max seats
	Button     int            `json:"button"`    // of the last hand, -1 before the first
	HandNo     uint64         `json:"handNo"`    // of the last started hand, 0 = none
	HandEndMs  uint64         `json:"handEndMs"`
	NextHandMs uint64         `json:"nextHandMs"` // 0 = not scheduled
	PausedNext uint64         `json:"pausedNext"` // NextHandMs when players last became too few, 0 = none
	PausedMs   uint64         `json:"pausedMs"`   // clock of that moment
	EmptyMs    uint64         `json:"emptyMs"`    // clock when the last seat emptied
	Hand       *Hand          `json:"hand"`       // current or last hand
	Returns    []Return       `json:"returns"`    // oldest first

	events []Event // of a private table, since the last commit; not state
}

// Clone is a deep copy; committed tables are never mutated.
func (t *Table) Clone() *Table {
	c := *t
	c.events = slices.Clip(c.events) // copies must not append into each other
	c.Returns = slices.Clone(t.Returns)
	c.Seats = make([]*Seat, len(t.Seats))
	for i, s := range t.Seats {
		if s != nil {
			v := *s
			c.Seats[i] = &v
		}
	}
	if t.Hand != nil {
		h := *t.Hand
		e := *t.Hand.E
		e.Board = slices.Clone(e.Board)
		e.Players = slices.Clone(e.Players)
		e.Payouts = slices.Clone(e.Payouts)
		for i := range e.Payouts {
			e.Payouts[i].Best = slices.Clone(e.Payouts[i].Best)
		}
		h.E = &e
		h.Addrs = slices.Clone(h.Addrs)
		h.Start = slices.Clone(h.Start)
		h.Last = slices.Clone(h.Last)
		h.Commitments = slices.Clone(h.Commitments)
		h.Shown = slices.Clone(h.Shown)
		c.Hand = &h
	}
	return &c
}

// ValidName rejects empty, over-long, padded or control-character names. The forbidden ranges
// are listed explicitly so the rule cannot change with a Unicode library upgrade.
func ValidName(s string, maxRunes int) bool {
	if s == "" || !utf8.ValidString(s) || utf8.RuneCountInString(s) > maxRunes || strings.Trim(s, " ") != s {
		return false
	}
	for _, r := range s {
		if r < 0x20 || (r >= 0x7f && r <= 0xa0) || r == 0xad || (r >= 0x200b && r <= 0x200f) ||
			(r >= 0x2028 && r <= 0x202e) || (r >= 0x2060 && r <= 0x206f) || r == 0xfeff || r >= 0xe0000 {
			return false
		}
	}
	return true
}

// New validates the parameters of a table.
func New(id uint64, creator crypto.Address, p *types.CreateTable, clock uint64) (*Table, error) {
	const maxAmount = 1 << 60 // far above total supply; keeps products and sums in range
	switch {
	case !ValidName(p.Name, 32):
		return nil, errors.New("table name must be 1-32 printable characters")
	case p.MaxSeats < 2 || p.MaxSeats > types.MaxSeats:
		return nil, errors.New("a table has 2 to 6 seats")
	case p.SmallBlind == 0 || p.BigBlind < p.SmallBlind || p.BigBlind > maxAmount/1000:
		return nil, errors.New("invalid blinds")
	case p.MinBuyIn < 2*p.BigBlind || p.MaxBuyIn < p.MinBuyIn || p.MaxBuyIn > maxAmount:
		return nil, errors.New("invalid buy-in range (minimum is 2 big blinds)")
	case p.TurnMs < 5000 || p.TurnMs > 120000:
		return nil, errors.New("turn time must be 5 to 120 seconds")
	}
	t := &Table{ID: id, Name: p.Name, SmallBlind: p.SmallBlind, BigBlind: p.BigBlind, MinBuyIn: p.MinBuyIn,
		MaxBuyIn: p.MaxBuyIn, TurnMs: p.TurnMs, Room: p.Room, Creator: creator, Seats: make([]*Seat, p.MaxSeats), Button: -1, EmptyMs: clock}
	t.note(Event{Kind: "open", Seat: -1, Addr: creator, Text: p.Name})
	return t, nil
}

func (t *Table) SeatOf(a crypto.Address) int {
	return slices.IndexFunc(t.Seats, func(s *Seat) bool { return s != nil && s.Addr == a })
}

func (t *Table) Seated() (n int) {
	for _, s := range t.Seats {
		if s != nil {
			n++
		}
	}
	return
}

// SeatChips is the escrow this table accounts for.
func (t *Table) SeatChips() (sum uint64) {
	for _, s := range t.Seats {
		if s != nil {
			sum += s.Stack
		}
	}
	return
}

// Eligible lists seats that would be dealt into the next hand.
func (t *Table) Eligible() []int {
	var out []int
	for i, s := range t.Seats {
		if s != nil && !s.SittingOut && !s.Leaving && s.Stack > 0 {
			out = append(out, i)
		}
	}
	return out
}

// InHand reports whether the seat takes part in a live hand (including after folding).
func (t *Table) InHand(seat int) bool { return t.Hand.Live() && t.Hand.Index(seat) >= 0 }

// schedule keeps NextHandMs in step with the number of eligible players.
func (t *Table) schedule(clock uint64) {
	if t.Hand.Live() || len(t.Eligible()) < 2 {
		if t.NextHandMs != 0 {
			t.PausedNext, t.PausedMs = t.NextHandMs, clock
		}
		t.NextHandMs = 0
		return
	}
	if t.NextHandMs == 0 && t.PausedNext != 0 && clock <= t.PausedMs+FirstHandMs {
		// Leaving and coming straight back must not push the deal away again and again.
		t.NextHandMs = max(t.PausedNext, clock)
	}
	if t.NextHandMs == 0 {
		t.NextHandMs = clock + FirstHandMs
		if t.HandNo > 0 {
			t.NextHandMs = max(t.NextHandMs, t.HandEndMs+HandGapMs)
		}
	}
}

// WakeAt is the earliest clock at which Tick has something to do.
func (t *Table) WakeAt() uint64 {
	w := uint64(NoWake)
	if t.Hand.Live() {
		w = t.Hand.DeadlineMs
	}
	empty := true
	for i, s := range t.Seats {
		if s == nil {
			continue
		}
		empty = false
		if s.SittingOut && !t.InHand(i) {
			w = min(w, s.OutSince+s.outLimit())
		}
	}
	if empty && !t.Permanent {
		w = min(w, t.EmptyMs+EmptyTableMs)
	}
	return w
}

func (s *Seat) outLimit() uint64 {
	if s.Stack == 0 {
		return BustedLimitMs
	}
	return SitOutLimitMs
}

func (s *Seat) sitOut(clock uint64) {
	if s.SittingOut {
		return
	}
	s.SittingOut = true
	if s.OutSince == 0 { // coming back without playing a hand does not restart the limit
		s.OutSince = clock
	}
}

// ---- player transactions ----

// ReturnMin is the least a player who left recently must bring back, 0 if there is no such rule.
func (t *Table) ReturnMin(a crypto.Address, clock uint64) uint64 {
	for _, r := range t.Returns {
		if r.Addr == a && clock < r.UntilMs {
			return min(r.Stack, t.MaxBuyIn)
		}
	}
	return 0
}

// remember notes the stack of a player who played here and is leaving.
func (t *Table) remember(s *Seat, clock uint64) {
	if !s.Played {
		return // an earlier entry stays in force
	}
	t.Returns = slices.DeleteFunc(t.Returns, func(r Return) bool { return r.Addr == s.Addr || clock >= r.UntilMs })
	if s.Stack <= t.MinBuyIn {
		return
	}
	if len(t.Returns) >= maxReturns {
		t.Returns = slices.Delete(t.Returns, 0, 1)
	}
	t.Returns = append(t.Returns, Return{s.Addr, s.Stack, clock + ReturnMs})
}

func (t *Table) Join(b Bank, a crypto.Address, seat uint8, buyIn, clock uint64) error {
	if t.SeatOf(a) >= 0 {
		return errors.New("already seated at this table")
	}
	if buyIn < t.MinBuyIn || buyIn > t.MaxBuyIn {
		return errors.New("buy-in is outside the table's limits")
	}
	if need := t.ReturnMin(a, clock); buyIn < need {
		return fmt.Errorf("you left here recently with more chips: bring at least %d.%06d, or come back 30 minutes after leaving", need/1_000_000, need%1_000_000)
	}
	i := int(seat)
	if seat == types.AnySeat {
		if i = slices.Index(t.Seats, nil); i < 0 {
			return errors.New("table is full")
		}
	}
	if i >= len(t.Seats) {
		return errors.New("no such seat")
	}
	if t.Seats[i] != nil {
		return errors.New("seat is taken")
	}
	if err := b.ToEscrow(a, buyIn); err != nil {
		return err
	}
	t.Seats[i] = &Seat{Addr: a, Stack: buyIn, Owes: t.HandNo > 0}
	t.noteSeat("join", i, buyIn)
	t.schedule(clock)
	return nil
}

var errNotSeated = errors.New("not seated at this table")

func (t *Table) Leave(b Bank, a crypto.Address, clock uint64) error {
	i := t.SeatOf(a)
	if i < 0 {
		return errNotSeated
	}
	s := t.Seats[i]
	if s.Leaving {
		return errors.New("already leaving after this hand")
	}
	if !t.InHand(i) {
		if err := t.remove(b, i, clock); err != nil {
			return err
		}
		t.schedule(clock)
		return nil
	}
	s.Leaving = true
	t.noteSeat("leaving", i, 0)
	if e := t.Hand.E; e.Phase == engine.PhaseBetting && e.ToAct == i {
		return t.fold(b, clock)
	}
	return nil
}

func (t *Table) SetSitOut(a crypto.Address, out bool, clock uint64) error {
	i := t.SeatOf(a)
	if i < 0 {
		return errNotSeated
	}
	s := t.Seats[i]
	switch {
	case s.Leaving:
		return errors.New("leaving this table")
	case out == s.SittingOut:
		return errors.New("no change")
	case out:
		s.sitOut(clock)
		s.AutoOut = false
	case s.Stack == 0:
		return errors.New("no chips: top up first")
	default:
		s.SittingOut, s.Away, s.AutoOut = false, false, false
	}
	kind := "back"
	if out {
		kind = "sitout"
	}
	t.noteSeat(kind, i, 0)
	t.schedule(clock)
	return nil
}

func (t *Table) TopUp(b Bank, a crypto.Address, amount, clock uint64) error {
	i := t.SeatOf(a)
	if i < 0 {
		return errNotSeated
	}
	s := t.Seats[i]
	if t.InHand(i) {
		return errors.New("cannot top up during a hand")
	}
	if amount == 0 {
		return errors.New("amount must be positive")
	}
	if s.Stack >= t.MaxBuyIn || amount > t.MaxBuyIn-s.Stack {
		return errors.New("stack would exceed the maximum buy-in")
	}
	if s.Stack == 0 && amount < t.MinBuyIn {
		return errors.New("a rebuy must be at least the minimum buy-in")
	}
	if err := b.ToEscrow(a, amount); err != nil {
		return err
	}
	if s.Stack == 0 { // busted players are dealt back in
		s.SittingOut, s.Away, s.AutoOut, s.OutSince = false, false, false, 0
	}
	s.Stack += amount
	t.noteSeat("topup", i, amount)
	t.schedule(clock)
	return nil
}

func (t *Table) Act(b Bank, a crypto.Address, x *types.Action, clock uint64) error {
	h := t.Hand
	if !h.Live() || h.No != x.Hand {
		return errors.New("that hand is not in progress")
	}
	if h.E.Phase != engine.PhaseBetting {
		return errors.New("no action is pending")
	}
	if h.Seq != x.Seq {
		return errors.New("stale action: the hand has moved on")
	}
	seat := h.E.ToAct
	s := t.Seats[seat]
	if s == nil || s.Addr != a {
		return errors.New("not your turn")
	}
	if x.Kind > uint8(engine.Raise) {
		return errors.New("unknown action")
	}
	k := h.Index(seat)
	legal, bet, prev := h.E.LegalActions(seat), h.E.CurrentBet, h.E.Players[k].StreetBet
	if err := h.E.Apply(seat, engine.Action{Kind: engine.ActionKind(x.Kind), Amount: x.Amount}); err != nil {
		return err
	}
	s.Away = false
	if s.AutoOut {
		s.SittingOut, s.AutoOut, s.OutSince = false, false, 0
	}
	switch engine.ActionKind(x.Kind) {
	case engine.Fold:
		h.Last[k] = LastAction{"fold", 0}
	case engine.Check:
		h.Last[k] = LastAction{"check", 0}
	case engine.Call:
		h.Last[k] = LastAction{"call", prev + legal.CallAmount}
	case engine.Raise:
		kind := "raise"
		if bet == 0 {
			kind = "bet"
		}
		h.Last[k] = LastAction{kind, x.Amount}
	}
	paid := h.Last[k].Amount
	if h.Last[k].Kind == "call" {
		paid = legal.CallAmount
	}
	// The hand may be over by now, so its number is given explicitly.
	t.note(Event{Kind: h.Last[k].Kind, Hand: h.No, Seat: seat, Addr: a, Amount: paid, AllIn: h.E.Players[k].AllIn})
	return t.advance(b, clock)
}

// ---- dealer transactions ----

// StartHand deals in every eligible seat. The commitments cover 2 cards each plus the board.
func (t *Table) StartHand(x *types.DealStart, clock uint64) error {
	if t.Hand.Live() {
		return errors.New("a hand is in progress")
	}
	if t.NextHandMs == 0 || clock < t.NextHandMs {
		return errors.New("too early for the next hand")
	}
	if x.Hand != t.HandNo+1 {
		return errors.New("wrong hand number")
	}
	el := t.Eligible()
	if len(x.Commitments) != 2*len(el)+5 {
		return errors.New("wrong number of card commitments")
	}
	button := el[0]
	for _, i := range el {
		if i > t.Button {
			button = i
			break
		}
	}
	h := &Hand{No: x.Hand, Commitments: slices.Clone(x.Commitments), Last: make([]LastAction, len(el))}
	in := make([]engine.PlayerIn, len(el))
	var posts []int
	for k, i := range el {
		s := t.Seats[i]
		in[k] = engine.PlayerIn{Seat: i, Stack: s.Stack}
		h.Addrs = append(h.Addrs, s.Addr)
		h.Start = append(h.Start, s.Stack)
		if s.Owes {
			posts = append(posts, i)
		}
		s.Away, s.Owes, s.Played, s.OutSince = false, false, true, 0
	}
	for i, s := range t.Seats {
		if s != nil && !slices.Contains(el, i) {
			s.Owes = true
		}
	}
	e, err := engine.NewHand(engine.Config{SmallBlind: t.SmallBlind, BigBlind: t.BigBlind, Button: button, Posts: posts}, in)
	if err != nil {
		return err
	}
	h.E = e
	for k, p := range e.Players {
		if p.Seat == e.SBSeat {
			h.Last[k] = LastAction{"sb", p.StreetBet}
		} else if p.Seat == e.BBSeat {
			h.Last[k] = LastAction{"bb", p.StreetBet}
		} else if p.StreetBet > 0 {
			h.Last[k] = LastAction{"post", p.StreetBet}
		}
	}
	t.Hand, t.HandNo, t.Button, t.NextHandMs, t.PausedNext = h, x.Hand, button, 0, 0
	t.noteHand("hand", func(k int) uint64 { return h.Start[k] })
	t.noteSeat("button", button, 0)
	for _, kind := range []string{"sb", "bb", "post"} {
		for k, l := range h.Last {
			if l.Kind == kind {
				t.noteSeat(kind, e.Players[k].Seat, l.Amount)
			}
		}
	}
	h.setDeadline(t, clock)
	return nil
}

func (h *Hand) reveal(t *Table, index int, c types.CardReveal, used *[52]bool) (engine.Card, error) {
	if c.Card >= 52 {
		return 0, errors.New("card out of range")
	}
	if used[c.Card] {
		return 0, errors.New("duplicate card")
	}
	if index >= len(h.Commitments) || crypto.CardCommitment(t.ID, h.No, uint8(index), c.Card, c.Salt) != h.Commitments[index] {
		return 0, errors.New("card does not match its commitment")
	}
	used[c.Card] = true
	return engine.Card(c.Card), nil
}

func (h *Hand) usedCards() (used [52]bool) {
	for _, c := range h.E.Board {
		used[c] = true
	}
	return
}

func (t *Table) DealBoard(b Bank, x *types.DealBoard, clock uint64) error {
	h := t.Hand
	if !h.Live() || h.No != x.Hand || h.E.Phase != engine.PhaseAwaitBoard {
		return errors.New("no board cards are due")
	}
	if len(x.Cards) != h.E.NeedBoard() {
		return errors.New("wrong number of board cards")
	}
	used := h.usedCards()
	first := 2*len(h.E.Players) + len(h.E.Board)
	cards := make([]engine.Card, len(x.Cards))
	for i, c := range x.Cards {
		v, err := h.reveal(t, first+i, c, &used)
		if err != nil {
			return err
		}
		cards[i] = v
	}
	if err := h.E.DealBoard(cards); err != nil {
		return err
	}
	t.note(Event{Kind: "board", Seat: -1, Cards: cards})
	for k := range h.Last { // a new street clears everything except folds
		if h.Last[k].Kind != "fold" {
			h.Last[k] = LastAction{}
		}
	}
	return t.advance(b, clock)
}

func (t *Table) Showdown(b Bank, x *types.DealShowdown, clock uint64) error {
	h := t.Hand
	if !h.Live() || h.No != x.Hand || h.E.Phase != engine.PhaseShowdown {
		return errors.New("no showdown is due")
	}
	live := h.E.Live()
	if len(x.Seats) != len(live) {
		return errors.New("showdown must reveal exactly the live hands")
	}
	used := h.usedCards()
	hole := make(map[int][2]engine.Card, len(live)) // read by key only
	for i, r := range x.Seats {
		if int(r.Seat) != live[i] {
			return errors.New("showdown seats must be the live seats in ascending order")
		}
		k := h.Index(live[i])
		var two [2]engine.Card
		for j := range two {
			v, err := h.reveal(t, 2*k+j, r.Cards[j], &used)
			if err != nil {
				return err
			}
			two[j] = v
		}
		hole[live[i]] = two
		h.Shown = append(h.Shown, Shown{live[i], two})
	}
	if err := h.E.Showdown(hole); err != nil {
		return err
	}
	for _, s := range h.Shown {
		t.note(Event{Kind: "show", Hand: h.No, Seat: s.Seat, Addr: h.Addrs[h.Index(s.Seat)], Cards: slices.Clone(s.Cards[:])})
	}
	return t.advance(b, clock)
}

// ---- lifecycle ----

func (h *Hand) setDeadline(t *Table, clock uint64) {
	d := uint64(DealerTimeoutMs)
	if h.E.Phase == engine.PhaseBetting {
		d = uint64(t.TurnMs)
		if s := t.Seats[h.E.ToAct]; s != nil && s.Away {
			d = min(d, AwayTurnMs)
		}
	}
	h.DeadlineMs = clock + d
}

// advance runs after every engine step: folds players who are leaving, sets the next
// deadline, and settles a completed hand.
func (t *Table) advance(b Bank, clock uint64) error {
	h := t.Hand
	h.Seq++
	for h.E.Phase == engine.PhaseBetting && t.Seats[h.E.ToAct].Leaving {
		h.Last[h.Index(h.E.ToAct)] = LastAction{"fold", 0}
		t.noteSeat("fold", h.E.ToAct, 0)
		if err := h.E.ForceFold(h.E.ToAct); err != nil {
			return err
		}
		h.Seq++
	}
	if h.E.Phase == engine.PhaseComplete {
		return t.finish(b, clock)
	}
	h.setDeadline(t, clock)
	return nil
}

func (t *Table) fold(b Bank, clock uint64) error {
	h := t.Hand
	seat := h.E.ToAct
	h.Last[h.Index(seat)] = LastAction{"fold", 0}
	t.noteSeat("fold", seat, 0)
	if err := h.E.ForceFold(seat); err != nil {
		return err
	}
	return t.advance(b, clock)
}

// finish writes the result back to the seats. The engine must have conserved chips.
func (t *Table) finish(b Bank, clock uint64) error {
	h := t.Hand
	var before, after uint64
	for k, p := range h.E.Players {
		s := t.Seats[p.Seat]
		if s == nil || s.Addr != h.Addrs[k] || s.Stack != h.Start[k] {
			return errors.New("seat changed during the hand")
		}
		before += h.Start[k]
		if after+p.Stack < after {
			return errors.New("stack overflow")
		}
		after += p.Stack
	}
	if before != after {
		return fmt.Errorf("hand does not conserve chips: %d -> %d", before, after)
	}
	h.DeadlineMs = 0
	if h.Voided {
		t.note(Event{Kind: "void", Hand: h.No, Seat: -1})
	}
	for _, p := range h.E.Payouts {
		t.note(Event{Kind: "win", Hand: h.No, Seat: p.Seat, Addr: h.Addrs[h.Index(p.Seat)], Amount: p.Amount, Text: p.HandName, Cards: slices.Clone(p.Best)})
	}
	t.noteHand("end", func(k int) uint64 { return h.E.Players[k].Stack })
	t.HandEndMs = clock
	for k, p := range h.E.Players {
		s := t.Seats[p.Seat]
		if err := b.AdjustEscrow(s.Addr, h.Start[k], p.Stack); err != nil {
			return err
		}
		s.Stack = p.Stack
		if s.Stack == 0 {
			s.SittingOut = true
		}
		if s.SittingOut { // the seat is freed shortly, once everyone has seen the result
			s.OutSince = clock
		}
	}
	for i, s := range t.Seats {
		if s != nil && s.Leaving {
			if err := t.remove(b, i, clock); err != nil {
				return err
			}
		}
	}
	t.NextHandMs = 0
	t.schedule(clock)
	return nil
}

// Void ends a hand with everybody back on their starting stack.
func (t *Table) Void(b Bank, clock uint64) error {
	h := t.Hand
	if !h.Live() {
		return errors.New("no hand to void")
	}
	for k := range h.E.Players {
		h.E.Players[k] = engine.Player{Seat: h.E.Players[k].Seat, Stack: h.Start[k]}
		h.Last[k] = LastAction{}
	}
	h.E.Phase, h.E.ToAct, h.E.CurrentBet, h.E.Payouts = engine.PhaseComplete, -1, 0, nil
	h.Shown, h.Voided = nil, true
	h.Seq++
	return t.finish(b, clock)
}

func (t *Table) remove(b Bank, i int, clock uint64) error {
	s := t.Seats[i]
	if err := b.FromEscrow(s.Addr, s.Stack); err != nil {
		return err
	}
	t.remember(s, clock)
	t.noteSeat("leave", i, s.Stack)
	t.Seats[i] = nil
	if t.Seated() == 0 {
		t.EmptyMs = clock
	}
	return nil
}

// Tick applies everything that is due at this clock. del means the table must be deleted.
func (t *Table) Tick(b Bank, clock uint64) (del bool, err error) {
	if h := t.Hand; h.Live() && clock >= h.DeadlineMs {
		if h.E.Phase == engine.PhaseBetting {
			err = t.timeout(b, clock)
		} else {
			err = t.Void(b, clock)
		}
		if err != nil {
			return false, err
		}
	}
	for i, s := range t.Seats {
		if s != nil && s.SittingOut && !t.InHand(i) && clock >= s.OutSince+s.outLimit() {
			if err := t.remove(b, i, clock); err != nil {
				return false, err
			}
		}
	}
	t.schedule(clock)
	return !t.Permanent && t.Seated() == 0 && clock >= t.EmptyMs+EmptyTableMs, nil
}

func (t *Table) timeout(b Bank, clock uint64) error {
	h := t.Hand
	seat := h.E.ToAct
	s := t.Seats[seat]
	if !s.SittingOut {
		s.sitOut(clock)
		s.AutoOut = true
	}
	s.Away = true
	t.noteSeat("timeout", seat, 0)
	if !h.E.LegalActions(seat).CanCheck {
		return t.fold(b, clock)
	}
	h.Last[h.Index(seat)] = LastAction{"check", 0}
	t.noteSeat("check", seat, 0)
	if err := h.E.Apply(seat, engine.Action{Kind: engine.Check}); err != nil {
		return err
	}
	return t.advance(b, clock)
}
