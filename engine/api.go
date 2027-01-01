// Package engine implements No-Limit Hold'em rules as a pure state machine:
// no I/O, no clock, no randomness, no map-iteration-order dependence, no floats.
// Validators replay it, so identical inputs MUST give identical results.
//
// This file is the frozen contract used by the chain's poker module.
package engine

// Card is 0..51. rank = c%13 (0=2 ... 12=Ace), suit = c/13 (0=clubs,1=diamonds,2=hearts,3=spades).
type Card uint8

type Phase uint8

const (
	PhaseBetting    Phase = iota // a seat must act (ToAct >= 0)
	PhaseAwaitBoard              // waiting for DealBoard with NeedBoard() cards
	PhaseShowdown                // waiting for Showdown with the cards of all non-folded seats
	PhaseComplete                // Payouts are set
)

type Street uint8

const (
	Preflop Street = iota
	Flop
	Turn
	River
)

type ActionKind uint8

const (
	Fold  ActionKind = 0
	Check ActionKind = 1
	Call  ActionKind = 2 // Amount ignored; all-in if short
	Raise ActionKind = 3 // bet or raise TO Amount (total street bet). All-in may be under min raise.
)

type Action struct {
	Kind   ActionKind `json:"kind"`
	Amount uint64     `json:"amount"`
}

// Config of a hand. Seats are table seat indexes (0..MaxSeats-1).
type Config struct {
	SmallBlind uint64
	BigBlind   uint64
	Button     int   // seat index of the button; must be a dealt-in seat
	Posts      []int // seats that missed blinds and put in a full big blind, with 3+ players
}

type PlayerIn struct {
	Seat  int
	Stack uint64 // > 0
}

// Player is live per-seat hand state. JSON tags matter: state is hashed/persisted via JSON of structs.
type Player struct {
	Seat      int    `json:"seat"`
	Stack     uint64 `json:"stack"`     // chips behind
	StreetBet uint64 `json:"streetBet"` // put in this street
	Committed uint64 `json:"committed"` // put in this hand in total
	Folded    bool   `json:"folded"`
	AllIn     bool   `json:"allIn"`
	Acted     bool   `json:"acted"` // since the last full raise
}

type Pot struct {
	Amount   uint64 `json:"amount"`
	Eligible []int  `json:"eligible"` // seats, ascending
}

type Payout struct {
	Seat     int    `json:"seat"`
	Amount   uint64 `json:"amount"`   // chips won from pots (uncalled bet refunds go directly back to Stack, not here)
	HandName string `json:"handName"` // e.g. "Full House, Kings over Tens"; "" when won uncontested
	Best     []Card `json:"best"`     // the five cards used; empty when uncontested
}

type Legal struct {
	CanCheck   bool   `json:"canCheck"`
	CallAmount uint64 `json:"callAmount"` // extra chips needed to call (capped at stack); 0 if can check
	CanRaise   bool   `json:"canRaise"`
	MinRaiseTo uint64 `json:"minRaiseTo"` // total street bet; equals MaxRaiseTo when only an all-in is possible
	MaxRaiseTo uint64 `json:"maxRaiseTo"`
}

// Hand is the complete hand state; all fields exported so the chain can persist it as JSON.
type Hand struct {
	SmallBlind uint64   `json:"smallBlind"`
	BigBlind   uint64   `json:"bigBlind"`
	Button     int      `json:"button"`
	SBSeat     int      `json:"sbSeat"`
	BBSeat     int      `json:"bbSeat"`
	Phase      Phase    `json:"phase"`
	Street     Street   `json:"street"`
	Board      []Card   `json:"board"`
	ToAct      int      `json:"toAct"` // seat index or -1
	CurrentBet uint64   `json:"currentBet"`
	MinRaise   uint64   `json:"minRaise"` // size of the last full bet/raise increment
	Players    []Player `json:"players"`  // ascending seat order
	Payouts    []Payout `json:"payouts"`
}

// Functions implemented elsewhere in this package (names are the contract):
//
//	func NewHand(cfg Config, players []PlayerIn) (*Hand, error)   // posts blinds; heads-up: button is SB and acts first preflop
//	func (h *Hand) Apply(seat int, a Action) error                // on error the state is unchanged
//	func (h *Hand) LegalActions(seat int) Legal                   // zero value if not seat's turn
//	func (h *Hand) NeedBoard() int                                // 3 / 1 / 1, or 0 when not PhaseAwaitBoard
//	func (h *Hand) DealBoard(cards []Card) error                  // rejects duplicates and wrong counts
//	func (h *Hand) Showdown(hole map[int][2]Card) error           // needs exactly the non-folded seats
//	func (h *Hand) ForceFold(seat int) error                      // timeout fold; only valid on seat's turn
//	func (h *Hand) Pots() []Pot                                   // main + side pots from Committed, incl. current street
//	func (h *Hand) Live() []int                                   // non-folded seats ascending
//	func Evaluate(cards []Card) (score uint32, best []Card, name string) // 5..7 cards; higher score wins
//	func (c Card) String() string                                 // "As", "Td"
//	func ParseCard(s string) (Card, error)
//
// When no more betting is possible (all but at most one non-folded player all-in and bets matched)
// the hand goes straight AwaitBoard -> AwaitBoard -> ... -> Showdown.
// Pots with a tie split evenly; odd chips go one each to winners first left of the button.
