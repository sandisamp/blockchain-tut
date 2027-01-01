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
		if p.To == from {
			return errors.New("that is your own address")
		}
		if p.Amount < MinNewAccount && o.account(p.To) == (Account{}) {
			return fmt.Errorf("the first transfer to a new account must be at least %d p2pCHIP", MinNewAccount/Coin)
		}
		if err := o.debit(from, p.Amount); err != nil {
			return err
		}
		if acc := o.account(from); acc.Tables > 0 && acc.Balance+acc.Escrow < MinTableHolding {
			return fmt.Errorf("keep at least %d p2pCHIP while a table you opened exists", MinTableHolding/Coin)
		}
		if acc := o.account(from); acc.Balance+acc.Escrow < acc.Locked {
			return errors.New("starting chips are for playing: only what you hold above them can be sent")
		}
		return o.credit(p.To, p.Amount)
	case *types.SetName:
		if acc := o.account(from); acc.Balance+acc.Escrow == 0 {
			return errors.New("get some chips before choosing a name")
		}
		return o.setName(from, p.Name)
	case *types.Faucet:
		return faucet(o, from)
	case *types.ClaimOwner:
		return claimOwner(o, from, tx.ChainID, p)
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

// claimOwner gives one account everything the genesis set aside, and funds the bots from it.
func claimOwner(o *overlay, from crypto.Address, chainID string, p *types.ClaimOwner) error {
	if !o.g.Owner.IsZero() {
		return errors.New("this game already has an owner")
	}
	if o.g.OwnerKey == (crypto.PubKey{}) || !crypto.Verify(o.g.OwnerKey, crypto.OwnerClaimHash(chainID, from), p.Proof) {
		return errors.New("wrong owner email or setup code")
	}
	all, err := add(o.g.Faucet, o.g.Treasury)
	if err != nil {
		return err
	}
	o.g.Owner, o.g.Faucet, o.g.Treasury = from, 0, 0
	if err := o.credit(from, all); err != nil {
		return err
	}
	for _, b := range o.g.bots {
		if err := errors.Join(o.debit(from, b.Amount), o.credit(b.Address, b.Amount)); err != nil {
			return err
		}
	}
	return nil
}

// faucet pays starting chips out of the owner's wallet.
func faucet(o *overlay, from crypto.Address) (err error) {
	if o.g.Owner.IsZero() {
		return errors.New("the game owner has not set up yet, so there are no starting chips")
	}
	if from == o.g.Owner {
		return errors.New("the faucet pays from your own account")
	}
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
	if o.debit(o.g.Owner, FaucetAmount) != nil {
		return errors.New("the game owner is out of chips")
	}
	acc.FaucetReadyMs = o.g.ClockMs + FaucetCooldownMs
	acc.Locked = min(acc.Locked, held) + FaucetAmount // what was lost at the tables is no longer locked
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
	if need := max(p.MinBuyIn, MinTableHolding); acc.Balance+acc.Escrow < need {
		return fmt.Errorf("you need %d p2pCHIP to open this table", (need+Coin-1)/Coin)
	}
	for id := uint64(1); id < o.g.NextTable; id++ { // the permanent tables have the first ids
		t := o.table(id)
		if t == nil || !t.Permanent {
			break
		}
		if skeleton(t.Name) == skeleton(p.Name) {
			return errors.New("that name belongs to a house table")
		}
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
