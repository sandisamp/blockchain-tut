package chain

import (
	"encoding/json"
	"errors"
	"fmt"

	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

const (
	Coin           = 1_000_000 // base units per p2pCHIP
	GenesisSupply  = 100_000_000 * Coin
	FaucetPool     = 60_000_000 * Coin
	TreasuryPool   = 30_000_000 * Coin
	ProposerAmount = 10_000_000 * Coin

	FaucetAmount     = 10_000 * Coin
	FaucetMaxHolding = 100 * Coin
	FaucetCooldownMs = 60_000

	MinNewAccount   = 10 * Coin    // first transfer to an address: accounts are stored for ever
	MinTableHolding = 1_000 * Coin // what the creator of an open table must hold and keep
)

// GenesisAccount is funded out of the treasury allocation.
type GenesisAccount struct {
	Address crypto.Address `json:"address"`
	Name    string         `json:"name"`
	Amount  uint64         `json:"amount"`
	Bot     bool           `json:"bot"`
}

// RulesVersion changes whenever blocks made by older code would execute differently.
const RulesVersion = 5

// Genesis fixes everything two nodes must agree on before block 1.
type Genesis struct {
	Rules       int                 `json:"rules"`
	ChainID     string              `json:"chainId"`
	TimestampMs uint64              `json:"timestampMs"`
	Proposer    crypto.PubKey       `json:"proposer"`
	Dealer      crypto.PubKey       `json:"dealer"`
	Faucet      uint64              `json:"faucet"`
	Treasury    uint64              `json:"treasury"`
	ProposerBal uint64              `json:"proposerBalance"`
	Accounts    []GenesisAccount    `json:"accounts"`
	Tables      []types.CreateTable `json:"tables"`
	OwnerKey    crypto.PubKey       `json:"ownerKey"` // see types.ClaimOwner
	Bots        []GenesisAccount    `json:"bots"`     // named now, funded by the owner at the claim
}

// DefaultTables are always present.
func DefaultTables() []types.CreateTable {
	mk := func(name string, sb, bb uint64, seats uint8) types.CreateTable {
		return types.CreateTable{Name: name, SmallBlind: sb * Coin, BigBlind: bb * Coin, MaxSeats: seats,
			MinBuyIn: 40 * bb * Coin, MaxBuyIn: 200 * bb * Coin, TurnMs: 25_000}
	}
	return []types.CreateTable{
		mk("The Velvet Room", 10, 20, 6),
		mk("High Roller Suite", 100, 200, 6),
		mk("Heads-Up Duel", 25, 50, 2),
	}
}

func NewGenesis(chainID string, ts uint64, proposer, dealer crypto.PubKey, accounts []GenesisAccount) *Genesis {
	return &Genesis{Rules: RulesVersion, ChainID: chainID, TimestampMs: ts, Proposer: proposer, Dealer: dealer,
		Faucet: FaucetPool, Treasury: TreasuryPool, ProposerBal: ProposerAmount, Accounts: accounts, Tables: DefaultTables()}
}

// Hash commits to the canonical JSON form (field order is fixed by the struct).
func (g *Genesis) Hash() crypto.Hash {
	b, err := json.Marshal(g)
	if err != nil {
		panic(err) // plain data, cannot fail
	}
	return crypto.Sum(crypto.DomainGenesis, b)
}

// build creates the initial state and block 0. Block 0 is unsigned; it is fully determined by
// the genesis file and its PrevHash is the genesis hash.
func (g *Genesis) build() (*State, *types.Block, error) {
	if g.Rules != RulesVersion {
		return nil, nil, fmt.Errorf("this chain uses rules version %d but this program runs version %d; "+
			"start a new chain in another folder with -data, or keep using the older program", g.Rules, RulesVersion)
	}
	if g.ChainID == "" || len(g.ChainID) > types.MaxChainID {
		return nil, nil, errors.New("genesis: bad chain id")
	}
	if g.TimestampMs == 0 {
		return nil, nil, errors.New("genesis: missing timestamp")
	}
	s := newState()
	o := newOverlay(s)
	gl := &o.g
	gl.Proposer, gl.Dealer, gl.NextTable = g.Proposer, g.Dealer, 1
	gl.OwnerKey, gl.bots = g.OwnerKey, g.Bots
	var err error
	if gl.Genesis, err = add(g.Faucet, g.Treasury); err == nil {
		gl.Genesis, err = add(gl.Genesis, g.ProposerBal)
	}
	if err != nil {
		return nil, nil, err
	}
	gl.Faucet, gl.Treasury = g.Faucet, g.Treasury
	if err := o.credit(g.Proposer.Address(), g.ProposerBal); err != nil {
		return nil, nil, err
	}
	for _, a := range g.Accounts {
		if gl.Treasury, err = sub(gl.Treasury, a.Amount); err != nil {
			return nil, nil, fmt.Errorf("genesis: treasury: %w", err)
		}
		if err := o.credit(a.Address, a.Amount); err != nil {
			return nil, nil, err
		}
		if a.Name != "" {
			if err := o.setName(a.Address, a.Name); err != nil {
				return nil, nil, fmt.Errorf("genesis: %q: %w", a.Name, err)
			}
		}
		acc := o.account(a.Address)
		acc.Bot = a.Bot
		o.accounts[a.Address] = acc
	}
	left, err := add(gl.Faucet, gl.Treasury)
	if err != nil {
		return nil, nil, err
	}
	for _, b := range g.Bots {
		if left, err = sub(left, b.Amount); err != nil {
			return nil, nil, fmt.Errorf("genesis: bots: %w", err)
		}
		if err := o.setName(b.Address, b.Name); err != nil {
			return nil, nil, fmt.Errorf("genesis: %q: %w", b.Name, err)
		}
		acc := o.account(b.Address)
		acc.Bot = true
		o.accounts[b.Address] = acc
	}
	for i := range g.Tables {
		t, err := poker.New(gl.NextTable, crypto.Address{}, &g.Tables[i], 0)
		if err != nil {
			return nil, nil, fmt.Errorf("genesis table %d: %w", i+1, err)
		}
		t.Permanent = true
		o.tables[t.ID] = t
		gl.NextTable++
	}
	b := &types.Block{Header: types.Header{Version: types.BlockVersion, ChainID: g.ChainID, PrevHash: g.Hash(),
		TimestampMs: g.TimestampMs, Proposer: g.Proposer}}
	if err := s.commit(o, func(root crypto.Hash) error { b.StateRoot = root; return nil }); err != nil {
		return nil, nil, err
	}
	b.Hash = crypto.Sum(crypto.DomainBlock, b.Header.Encode())
	return s, b, nil
}
