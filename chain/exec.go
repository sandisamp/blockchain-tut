package chain

import (
	"errors"
	"fmt"
	"math/bits"
	"slices"

	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

const (
	MaxClockStepMs    = 5000
	MaxTables         = 500 // chain-wide
	MaxTablesPerOwner = 3

	rewardPercent = 3 // of genesis supply per year of chain clock
	yearMs        = 365 * 24 * 3600 * 1000
)

// mintedAt is the total reward due after clock ms: genesis * 3% * clock / year. Deriving each
// block's reward from the difference makes the total independent of how often blocks are made.
func mintedAt(genesis, clock uint64) uint64 {
	hi, lo := bits.Mul64(genesis/100*rewardPercent, clock)
	if hi >= yearMs { // more than 2^64 units; unreachable for any real clock
		return ^uint64(0)
	}
	q, _ := bits.Div64(hi, lo, yearMs)
	return q
}

// mint is the only function that creates coins. It is called once per block, by execute.
func mint(o *overlay, prevClock uint64) error {
	reward, err := sub(mintedAt(o.g.Genesis, o.g.ClockMs), mintedAt(o.g.Genesis, prevClock))
	if err != nil {
		return err
	}
	if o.g.Minted, err = add(o.g.Minted, reward); err != nil {
		return err
	}
	return o.credit(o.g.Proposer.Address(), reward)
}

// nextClock is the chain clock rule: real time, but an outage counts for at most 5 s.
func nextClock(prev *types.Header, ts uint64) uint64 {
	if ts <= prev.TimestampMs {
		return prev.ClockMs
	}
	return prev.ClockMs + min(ts-prev.TimestampMs, MaxClockStepMs)
}

// execute runs a block's transactions and then everything that is due at its clock.
// Transactions come first, so an action that makes it into the block beats its own timeout.
// onErr decides what a failing transaction means: skip it (proposer) or fail the block.
func execute(s *State, clock uint64, txs []*types.Tx, onErr func(*types.Tx, error) error) (*overlay, []*types.Tx, error) {
	o := newOverlay(s)
	o.g.ClockMs = clock
	if err := mint(o, s.g.ClockMs); err != nil {
		return nil, nil, err
	}
	done := make([]*types.Tx, 0, len(txs))
	for _, t := range txs {
		if err := applyTx(o, t); err != nil {
			if err = onErr(t, err); err != nil {
				return nil, nil, err
			}
			continue
		}
		done = append(done, t)
	}
	tickTables(o, s)
	return o, done, nil
}

func tickTables(o *overlay, s *State) {
	clock := o.g.ClockMs
	var due []uint64
	for _, id := range s.tableIDs {
		if _, touched := o.tables[id]; !touched && s.wake[id] <= clock {
			due = append(due, id)
		}
	}
	for id, t := range o.tables {
		if t != nil && t.WakeAt() <= clock {
			due = append(due, id)
		}
	}
	slices.Sort(due)
	for _, id := range due {
		if err := attempt(o, func(x *overlay) error { return tickTable(x, id) }); err != nil {
			// A rules-engine failure must not stop the chain or trap funds: refund the hand.
			_ = attempt(o, func(x *overlay) error {
				t, err := x.mutTable(id)
				if err != nil {
					return err
				}
				return t.Void(x, clock)
			})
		}
	}
}

func tickTable(o *overlay, id uint64) error {
	t, err := o.mutTable(id)
	if err != nil {
		return err
	}
	del, err := t.Tick(o, o.g.ClockMs)
	if err != nil || !del {
		return err
	}
	o.tables[id] = nil
	acc := o.account(t.Creator)
	if acc.Tables > 0 {
		acc.Tables--
		o.accounts[t.Creator] = acc
	}
	return nil
}

// attempt runs f on a nested overlay and keeps its writes only if it succeeds.
func attempt(o *overlay, f func(*overlay) error) (err error) {
	x := newOverlay(o)
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("internal error: %v", r)
		}
		if err == nil {
			x.merge(o)
		}
	}()
	return f(x)
}

// applyTx executes one transaction atomically. The signature was checked when it was decoded.
func applyTx(o *overlay, tx *types.Tx) error {
	return attempt(o, func(x *overlay) error {
		acc := x.account(tx.From)
		if acc.Nonce != tx.Nonce {
			return fmt.Errorf("bad nonce: expected %d, got %d", acc.Nonce, tx.Nonce)
		}
		if tx.Type().IsDealer() && tx.PubKey != x.g.Dealer {
			return errors.New("only the dealer may send this transaction")
		}
		acc.Nonce++
		x.accounts[tx.From] = acc
		return run(x, tx)
	})
}

func run(o *overlay, tx *types.Tx) error {
	from, clock := tx.From, o.g.ClockMs
	table := func(id uint64, f func(*poker.Table) error) error {
		t, err := o.mutTable(id)
		if err != nil {
			return err
		}
		return f(t)
	}
	switch p := tx.Payload.(type) {
	case *types.Transfer:
		if p.Amount == 0 {
			return errors.New("amount must be positive")
		}
		if err := o.debit(from, p.Amount); err != nil {
			return err
		}
		return o.credit(p.To, p.Amount)
	case *types.SetName:
		return o.setName(from, p.Name)
	case *types.Faucet:
		return faucet(o, from)
	case *types.CreateTable:
		return createTable(o, from, p)
	case *types.JoinTable:
		return table(p.Table, func(t *poker.Table) error {
			if t.Room != nil && (p.Proof == nil || !crypto.Verify(t.Room.Key, crypto.RoomJoinHash(tx.ChainID, t.ID, from), *p.Proof)) {
				return errors.New("wrong room password")
			}
			return t.Join(o, from, p.Seat, p.BuyIn, clock)
		})
	case *types.LeaveTable:
		return table(p.Table, func(t *poker.Table) error { return t.Leave(o, from, clock) })
	case *types.Action:
		return table(p.Table, func(t *poker.Table) error { return t.Act(o, from, p, clock) })
	case *types.SetSitOut:
		return table(p.Table, func(t *poker.Table) error { return t.SetSitOut(from, p.Out, clock) })
	case *types.TopUp:
		return table(p.Table, func(t *poker.Table) error { return t.TopUp(o, from, p.Amount, clock) })
	case *types.DealStart:
		return table(p.Table, func(t *poker.Table) error { return t.StartHand(p, clock) })
	case *types.DealBoard:
		return table(p.Table, func(t *poker.Table) error { return t.DealBoard(o, p, clock) })
	case *types.DealShowdown:
		return table(p.Table, func(t *poker.Table) error { return t.Showdown(o, p, clock) })
	}
	return errors.New("unknown transaction type")
}

func faucet(o *overlay, from crypto.Address) (err error) {
	acc := o.account(from)
	held, err := add(acc.Balance, acc.Escrow)
	if err != nil {
		return err
	}
	if held >= FaucetMaxHolding {
		return errors.New("the faucet is for accounts holding less than 100 p2pCHIP")
	}
	if o.g.ClockMs < acc.FaucetReadyMs {
		return fmt.Errorf("faucet cooldown: try again in %d s", (acc.FaucetReadyMs-o.g.ClockMs+999)/1000)
	}
	if o.g.Faucet, err = sub(o.g.Faucet, FaucetAmount); err != nil {
		return errors.New("the faucet is empty")
	}
	acc.FaucetReadyMs = o.g.ClockMs + FaucetCooldownMs
	o.accounts[from] = acc
	return o.credit(from, FaucetAmount)
}

func createTable(o *overlay, from crypto.Address, p *types.CreateTable) error {
	acc := o.account(from)
	if acc.Tables >= MaxTablesPerOwner {
		return fmt.Errorf("you already have %d open tables", MaxTablesPerOwner)
	}
	if o.tableCount() >= MaxTables {
		return errors.New("too many tables on the chain")
	}
	t, err := poker.New(o.g.NextTable, from, p, o.g.ClockMs)
	if err != nil {
		return err
	}
	o.g.NextTable++
	acc.Tables++
	o.accounts[from] = acc
	o.tables[t.ID] = t
	return nil
}

func (o *overlay) tableCount() int {
	n := 0
	switch b := o.base.(type) {
	case *State:
		n = len(b.tables)
	case *overlay:
		n = b.tableCount()
	}
	for id, t := range o.tables {
		had := o.base.table(id) != nil
		if t != nil && !had {
			n++
		} else if t == nil && had {
			n--
		}
	}
	return n
}
