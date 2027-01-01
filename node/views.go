package node

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strconv"

	"github.com/sandisamp/blockchain-tut/chain"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/engine"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

// amount is a base-unit integer that travels as a decimal string.
type amount uint64

func (a amount) MarshalJSON() ([]byte, error) {
	return strconv.AppendQuote(nil, strconv.FormatUint(uint64(a), 10)), nil
}
func (a *amount) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return err
	}
	v, err := strconv.ParseUint(s, 10, 64)
	*a = amount(v)
	return err
}

type accountView struct {
	Address         string `json:"address"`
	Name            string `json:"name"`
	Balance         amount `json:"balance"`
	Escrow          amount `json:"escrow"`
	Nonce           uint64 `json:"nonce"`
	NextNonce       uint64 `json:"nextNonce"`
	FaucetReadyAtMs uint64 `json:"faucetReadyAtMs"`
	IsBot           bool   `json:"isBot"`
}

func viewAccount(a crypto.Address, v chain.Account, next uint64) accountView {
	return accountView{a.String(), v.Name, amount(v.Balance), amount(v.Escrow), v.Nonce, next, v.FaucetReadyMs, v.Bot}
}

// roomView lets a client turn a password into the room key and check it locally.
type roomView struct {
	Key  string `json:"key"`
	Salt string `json:"salt"`
}

type tableSummary struct {
	ID         uint64    `json:"id"`
	Name       string    `json:"name"`
	SmallBlind amount    `json:"smallBlind"`
	BigBlind   amount    `json:"bigBlind"`
	MaxSeats   int       `json:"maxSeats"`
	MinBuyIn   amount    `json:"minBuyIn"`
	MaxBuyIn   amount    `json:"maxBuyIn"`
	TurnMs     uint32    `json:"turnMs"`
	Seated     int       `json:"seated"`
	HandNo     uint64    `json:"handNo"`
	Creator    string    `json:"creator"` // "" for the genesis tables
	Room       *roomView `json:"room"`    // null for public tables
}

type seatView struct {
	Seat       int    `json:"seat"`
	Address    string `json:"address"`
	Name       string `json:"name"`
	Stack      amount `json:"stack"`
	SittingOut bool   `json:"sittingOut"`
	Leaving    bool   `json:"leaving"`
	IsBot      bool   `json:"isBot"`
}

type lastActionView struct {
	Kind   string `json:"kind"`
	Amount amount `json:"amount"`
}

type playerView struct {
	Seat       int             `json:"seat"`
	Stack      amount          `json:"stack"`
	StreetBet  amount          `json:"streetBet"`
	Committed  amount          `json:"committed"`
	Folded     bool            `json:"folded"`
	AllIn      bool            `json:"allIn"`
	LastAction *lastActionView `json:"lastAction"`
	Address    string          `json:"address"`
}

type potView struct {
	Amount   amount `json:"amount"`
	Eligible []int  `json:"eligible"`
}

type legalView struct {
	CanCheck   bool   `json:"canCheck"`
	CallAmount amount `json:"callAmount"`
	CanRaise   bool   `json:"canRaise"`
	MinRaiseTo amount `json:"minRaiseTo"`
	MaxRaiseTo amount `json:"maxRaiseTo"`
}

type payoutView struct {
	Seat     int    `json:"seat"`
	Amount   amount `json:"amount"`
	HandName string `json:"handName"`
	Best     []int  `json:"best"`
}

type handView struct {
	HandNo      uint64            `json:"handNo"`
	Seq         uint32            `json:"seq"`
	Phase       string            `json:"phase"`
	Street      string            `json:"street"`
	Button      int               `json:"button"`
	SBSeat      int               `json:"sbSeat"`
	BBSeat      int               `json:"bbSeat"`
	Board       []int             `json:"board"`
	ToAct       int               `json:"toAct"`
	DeadlineMs  uint64            `json:"deadlineMs"`
	CurrentBet  amount            `json:"currentBet"`
	MinRaise    amount            `json:"minRaise"`
	Players     []playerView      `json:"players"`
	Pots        []potView         `json:"pots"`
	Legal       *legalView        `json:"legal"`
	Payouts     []payoutView      `json:"payouts"`
	Shown       map[string][2]int `json:"shown"`
	Commitments []crypto.Hash     `json:"commitments"`
	Voided      bool              `json:"voided"`
}

type tableView struct {
	tableSummary
	ClockMs      uint64      `json:"clockMs"`
	NextHandAtMs uint64      `json:"nextHandAtMs"`
	Seats        []*seatView `json:"seats"`
	Hand         *handView   `json:"hand"`
}

func viewSummary(t *poker.Table) tableSummary {
	v := tableSummary{t.ID, t.Name, amount(t.SmallBlind), amount(t.BigBlind), len(t.Seats), amount(t.MinBuyIn),
		amount(t.MaxBuyIn), t.TurnMs, t.Seated(), t.HandNo, "", nil}
	if t.Room != nil {
		v.Room = &roomView{t.Room.Key.String(), hex.EncodeToString(t.Room.Salt[:])}
	}
	if !t.Creator.IsZero() {
		v.Creator = t.Creator.String()
	}
	return v
}

func ints(cs []engine.Card) []int {
	out := make([]int, len(cs))
	for i, c := range cs {
		out[i] = int(c)
	}
	return out
}

var phaseNames = [...]string{"betting", "awaitBoard", "showdown", "complete"}
var streetNames = [...]string{"preflop", "flop", "turn", "river"}

func (n *Node) viewTable(t *poker.Table, clock uint64) *tableView {
	v := &tableView{tableSummary: viewSummary(t), ClockMs: clock, NextHandAtMs: t.NextHandMs, Seats: make([]*seatView, len(t.Seats))}
	for i, s := range t.Seats {
		if s != nil {
			acc, _, _ := n.chain.Account(s.Addr)
			v.Seats[i] = &seatView{i, s.Addr.String(), acc.Name, amount(s.Stack), s.SittingOut, s.Leaving, acc.Bot}
		}
	}
	if t.Hand != nil {
		v.Hand = viewHand(t.Hand)
	}
	return v
}

func viewHand(h *poker.Hand) *handView {
	e := h.E
	v := &handView{HandNo: h.No, Seq: h.Seq, Phase: phaseNames[e.Phase], Street: streetNames[e.Street], Button: e.Button,
		SBSeat: e.SBSeat, BBSeat: e.BBSeat, Board: ints(e.Board), ToAct: e.ToAct, DeadlineMs: h.DeadlineMs,
		CurrentBet: amount(e.CurrentBet), MinRaise: amount(e.MinRaise), Pots: []potView{}, Payouts: []payoutView{},
		Shown: map[string][2]int{}, Commitments: h.Commitments, Voided: h.Voided}
	for k, p := range e.Players {
		pv := playerView{Seat: p.Seat, Stack: amount(p.Stack), StreetBet: amount(p.StreetBet), Committed: amount(p.Committed),
			Folded: p.Folded, AllIn: p.AllIn, Address: h.Addrs[k].String()}
		if l := h.Last[k]; l.Kind != "" {
			pv.LastAction = &lastActionView{l.Kind, amount(l.Amount)}
		}
		v.Players = append(v.Players, pv)
	}
	for _, p := range e.Pots() {
		v.Pots = append(v.Pots, potView{amount(p.Amount), p.Eligible})
	}
	for _, p := range e.Payouts {
		v.Payouts = append(v.Payouts, payoutView{p.Seat, amount(p.Amount), p.HandName, ints(p.Best)})
	}
	for _, s := range h.Shown {
		v.Shown[strconv.Itoa(s.Seat)] = [2]int{int(s.Cards[0]), int(s.Cards[1])}
	}
	if e.Phase == engine.PhaseBetting {
		l := e.LegalActions(e.ToAct)
		v.Legal = &legalView{l.CanCheck, amount(l.CallAmount), l.CanRaise, amount(l.MinRaiseTo), amount(l.MaxRaiseTo)}
	}
	return v
}

type txView struct {
	Hash     string `json:"hash"`
	Type     int    `json:"type"`
	TypeName string `json:"typeName"`
	From     string `json:"from"`
	FromName string `json:"fromName"`
	Summary  string `json:"summary"`
}

type blockView struct {
	Height      uint64   `json:"height"`
	Hash        string   `json:"hash"`
	PrevHash    string   `json:"prevHash"`
	TimestampMs uint64   `json:"timestampMs"`
	ClockMs     uint64   `json:"clockMs"`
	Proposer    string   `json:"proposer"`
	StateRoot   string   `json:"stateRoot"`
	Txs         []txView `json:"txs"`
}

func (n *Node) viewBlock(b *types.Block) blockView {
	v := blockView{b.Height, b.Hash.String(), b.PrevHash.String(), b.TimestampMs, b.ClockMs, b.Proposer.Address().String(), b.StateRoot.String(), []txView{}}
	for _, t := range b.Txs {
		acc, _, _ := n.chain.Account(t.From)
		name := acc.Name
		if name == "" && t.PubKey == n.chain.Genesis().Dealer {
			name = "Dealer"
		}
		v.Txs = append(v.Txs, txView{t.Hash.String(), int(t.Type()), t.Type().String(), t.From.String(), name, n.summary(t)})
	}
	return v
}

func coins(v uint64) string {
	s := strconv.FormatUint(v/chain.Coin, 10)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	if f := v % chain.Coin; f != 0 {
		frac := fmt.Sprintf("%06d", f)
		for frac[len(frac)-1] == '0' {
			frac = frac[:len(frac)-1]
		}
		s += "." + frac
	}
	return s
}

func (n *Node) summary(tx *types.Tx) string {
	table := func(id uint64) string {
		if t := n.chain.Table(id); t != nil {
			return t.Name
		}
		return fmt.Sprintf("table %d", id)
	}
	switch p := tx.Payload.(type) {
	case *types.Transfer:
		to := p.To.String()
		to = to[:9] + "…" + to[len(to)-4:]
		if acc, _, _ := n.chain.Account(p.To); acc.Name != "" {
			to = acc.Name
		}
		return "sent " + coins(p.Amount) + " p2pCHIP to " + to
	case *types.SetName:
		return "took the name " + p.Name
	case *types.Faucet:
		return "claimed " + coins(chain.FaucetAmount) + " p2pCHIP from the faucet"
	case *types.ClaimOwner:
		return "became the owner of the game"
	case *types.CreateTable:
		return fmt.Sprintf("opened %s (%s/%s)", p.Name, coins(p.SmallBlind), coins(p.BigBlind))
	case *types.JoinTable:
		return "sat down at " + table(p.Table) + " with " + coins(p.BuyIn)
	case *types.LeaveTable:
		return "left " + table(p.Table)
	case *types.SetSitOut:
		if p.Out {
			return "sits out at " + table(p.Table)
		}
		return "is back at " + table(p.Table)
	case *types.TopUp:
		return "added " + coins(p.Amount) + " at " + table(p.Table)
	case *types.Action:
		s := [...]string{"folded", "checked", "called", "raised to " + coins(p.Amount)}[min(p.Kind, 3)]
		return fmt.Sprintf("%s at %s, hand %d", s, table(p.Table), p.Hand)
	case *types.DealStart:
		return fmt.Sprintf("dealt hand %d at %s", p.Hand, table(p.Table))
	case *types.DealBoard:
		s := "dealt"
		for _, c := range p.Cards {
			s += " " + engine.Card(c.Card).String()
		}
		return fmt.Sprintf("%s at %s, hand %d", s, table(p.Table), p.Hand)
	case *types.DealShowdown:
		return fmt.Sprintf("showdown at %s, hand %d", table(p.Table), p.Hand)
	}
	return ""
}
