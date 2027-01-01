package chain

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math/bits"
	"slices"
	"strings"

	"github.com/sandisamp/blockchain-tut/codec"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/poker"
)

var (
	ErrOverflow = errors.New("amount overflow")
	ErrFunds    = errors.New("insufficient funds")
	ErrSupply   = errors.New("supply invariant violated")
)

func add(a, b uint64) (uint64, error) {
	s, c := bits.Add64(a, b, 0)
	if c != 0 {
		return 0, ErrOverflow
	}
	return s, nil
}

func sub(a, b uint64) (uint64, error) {
	if b > a {
		return 0, ErrFunds
	}
	return a - b, nil
}

// Account is a wallet. Escrow mirrors the sum of the account's table stacks.
type Account struct {
	Balance, Escrow uint64
	Nonce           uint64
	FaucetReadyMs   uint64
	Tables          uint32 // user tables created and still open
	Locked          uint64 // starting chips: wallet plus escrow may not be sent below this
	Names           uint32 // names ever taken; all stay reserved for the account
	Bot             bool
	Name            string
}

func (a *Account) encode() []byte {
	var w codec.Writer
	w.U64(a.Balance)
	w.U64(a.Escrow)
	w.U64(a.Nonce)
	w.U64(a.FaucetReadyMs)
	w.U32(a.Tables)
	w.U64(a.Locked)
	w.U32(a.Names)
	w.Bool(a.Bot)
	w.Str(a.Name)
	return w.B
}

// Globals are the chain-wide counters.
type Globals struct {
	ClockMs, NextTable uint64
	Genesis, Minted    uint64
	Faucet, Treasury   uint64
	Proposer, Dealer   crypto.PubKey
	Owner              crypto.Address // zero until claimed
	OwnerKey           crypto.PubKey  // proves the right to claim

	bots []GenesisAccount // funded at the claim; fixed by the genesis, so not part of the root
}

func (g *Globals) Supply() uint64 { return g.Genesis + g.Minted }

func (g *Globals) encode() []byte {
	var w codec.Writer
	for _, v := range []uint64{g.ClockMs, g.NextTable, g.Genesis, g.Minted, g.Faucet, g.Treasury} {
		w.U64(v)
	}
	w.Raw(g.Proposer[:])
	w.Raw(g.Dealer[:])
	w.Raw(g.Owner[:])
	w.Raw(g.OwnerKey[:])
	return w.B
}

// State is the committed state. Its root is the Merkle root over all entries sorted by key:
//
//	"a" || address            account
//	"g"                       globals
//	"n" || lowercase name     owner address
//	"n~" || skeleton of name  owner address, reserves similar-looking names
//	"t" || u64 table id       table, as canonical JSON of the struct
//
// Committed tables are immutable once stored, so readers may keep pointers to them.
type State struct {
	accounts map[crypto.Address]Account
	names    map[string]crypto.Address
	tables   map[uint64]*poker.Table
	g        Globals

	tableIDs []uint64 // sorted
	wake     map[uint64]uint64
	keys     []string
	tree     crypto.MerkleTree
	leaves   []crypto.Hash // aliases tree level 0

	sumBalance, sumEscrow, sumSeats uint64
}

func newState() *State {
	return &State{accounts: map[crypto.Address]Account{}, names: map[string]crypto.Address{},
		tables: map[uint64]*poker.Table{}, wake: map[uint64]uint64{}}
}

func (s *State) account(a crypto.Address) Account { return s.accounts[a] }
func (s *State) nameOwner(n string) (crypto.Address, bool) {
	a, ok := s.names[n]
	return a, ok
}
func (s *State) table(id uint64) *poker.Table { return s.tables[id] }
func (s *State) globals() Globals             { return s.g }

type layer interface {
	account(crypto.Address) Account
	nameOwner(string) (crypto.Address, bool)
	table(uint64) *poker.Table
	globals() Globals
}

// overlay buffers writes on top of a layer. Dropping it undoes everything, which is what
// makes transactions atomic.
type overlay struct {
	base     layer
	accounts map[crypto.Address]Account
	names    map[string]*crypto.Address // nil = deleted
	tables   map[uint64]*poker.Table    // nil = deleted
	g        Globals
	events   map[uint64][]poker.Event // of private tables, filled by commit
}

func newOverlay(base layer) *overlay {
	return &overlay{base: base, accounts: map[crypto.Address]Account{}, names: map[string]*crypto.Address{},
		tables: map[uint64]*poker.Table{}, g: base.globals()}
}

func (o *overlay) globals() Globals { return o.g }
func (o *overlay) account(a crypto.Address) Account {
	if v, ok := o.accounts[a]; ok {
		return v
	}
	return o.base.account(a)
}
func (o *overlay) nameOwner(n string) (crypto.Address, bool) {
	if v, ok := o.names[n]; ok {
		if v == nil {
			return crypto.Address{}, false
		}
		return *v, true
	}
	return o.base.nameOwner(n)
}
func (o *overlay) table(id uint64) *poker.Table {
	if t, ok := o.tables[id]; ok {
		return t
	}
	return o.base.table(id)
}

// mutTable returns this overlay's private copy.
func (o *overlay) mutTable(id uint64) (*poker.Table, error) {
	if t, ok := o.tables[id]; ok && t != nil {
		return t, nil
	}
	t := o.table(id)
	if t == nil {
		return nil, errors.New("no such table")
	}
	c := t.Clone()
	o.tables[id] = c
	return c, nil
}

// merge writes this overlay into its parent overlay.
func (o *overlay) merge(p *overlay) {
	for k, v := range o.accounts {
		p.accounts[k] = v
	}
	for k, v := range o.names {
		p.names[k] = v
	}
	for k, v := range o.tables {
		p.tables[k] = v
	}
	p.g = o.g
}

func (o *overlay) credit(a crypto.Address, amt uint64) (err error) {
	acc := o.account(a)
	if acc.Balance, err = add(acc.Balance, amt); err == nil {
		o.accounts[a] = acc
	}
	return
}

func (o *overlay) debit(a crypto.Address, amt uint64) (err error) {
	acc := o.account(a)
	if acc.Balance, err = sub(acc.Balance, amt); err == nil {
		o.accounts[a] = acc
	}
	return
}

// The next three methods implement poker.Bank.

func (o *overlay) ToEscrow(a crypto.Address, amt uint64) (err error) {
	acc := o.account(a)
	if acc.Balance, err = sub(acc.Balance, amt); err != nil {
		return
	}
	if acc.Escrow, err = add(acc.Escrow, amt); err == nil {
		o.accounts[a] = acc
	}
	return
}

func (o *overlay) FromEscrow(a crypto.Address, amt uint64) (err error) {
	acc := o.account(a)
	if acc.Escrow, err = sub(acc.Escrow, amt); err != nil {
		return
	}
	if acc.Balance, err = add(acc.Balance, amt); err == nil {
		o.accounts[a] = acc
	}
	return
}

func (o *overlay) AdjustEscrow(a crypto.Address, from, to uint64) (err error) {
	acc := o.account(a)
	if acc.Escrow, err = sub(acc.Escrow, from); err != nil {
		return
	}
	if acc.Escrow, err = add(acc.Escrow, to); err == nil {
		o.accounts[a] = acc
	}
	return
}

func validName(n string) bool {
	if len(n) < 3 || len(n) > 16 {
		return false
	}
	for _, c := range []byte(n) {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_') {
			return false
		}
	}
	return true
}

// MaxNames limits how many names one account can reserve.
const MaxNames = 5

// skeleton maps names that are easily mistaken for each other to the same string.
func skeleton(n string) string {
	return strings.NewReplacer("_", "", " ", "", "0", "o", "1", "l", "i", "l", "5", "s").Replace(strings.ToLower(n))
}

func (o *overlay) setName(a crypto.Address, n string) error {
	if !validName(n) {
		return errors.New("name must be 3-16 characters: letters, digits or _")
	}
	key := strings.ToLower(n) // ASCII only
	acc := o.account(a)
	if acc.Name != "" && acc.Escrow > 0 {
		return errors.New("stand up first: a name cannot change during a game")
	}
	like := "~" + skeleton(n)
	for _, k := range []string{key, like} {
		if owner, ok := o.nameOwner(k); ok && owner != a {
			return errors.New("that name is taken, or looks too much like another player's")
		}
	}
	// Old names stay with their account, so nobody can pose as a player who changed name.
	if _, mine := o.nameOwner(key); !mine {
		if acc.Names >= MaxNames {
			return fmt.Errorf("an account can use at most %d different names", MaxNames)
		}
		acc.Names++
	}
	o.names[key], o.names[like] = &a, &a
	acc.Name = n
	o.accounts[a] = acc
	return nil
}

func tableKey(id uint64) string { return string(binary.BigEndian.AppendUint64([]byte{'t'}, id)) }

func leafOf(key string, val []byte) crypto.Hash {
	var n [4]byte
	binary.BigEndian.PutUint32(n[:], uint32(len(key)))
	return crypto.MerkleLeaf(crypto.Sum(crypto.DomainKV, n[:], []byte(key), val))
}

type change struct {
	key  string
	leaf crypto.Hash
	del  bool
}

// changes encodes every entry the overlay touched, sorted by key.
func (o *overlay) changes() ([]change, error) {
	var cs []change
	g := o.g
	cs = append(cs, change{key: "g", leaf: leafOf("g", g.encode())})
	for a, v := range o.accounts {
		k := "a" + string(a[:])
		cs = append(cs, change{key: k, leaf: leafOf(k, v.encode())})
	}
	for n, a := range o.names {
		k := "n" + n
		if a == nil {
			cs = append(cs, change{key: k, del: true})
		} else {
			cs = append(cs, change{key: k, leaf: leafOf(k, a[:])})
		}
	}
	for id, t := range o.tables {
		k := tableKey(id)
		if t == nil {
			cs = append(cs, change{key: k, del: true})
			continue
		}
		b, err := json.Marshal(t)
		if err != nil {
			return nil, err
		}
		cs = append(cs, change{key: k, leaf: leafOf(k, b)})
	}
	slices.SortFunc(cs, func(a, b change) int { return strings.Compare(a.key, b.key) })
	return cs, nil
}

// commit checks the supply invariant, computes the new root, calls accept(root) and, if that
// succeeds, makes the overlay permanent. On any error the state is unchanged.
func (s *State) commit(o *overlay, accept func(crypto.Hash) error) error {
	// Totals are updated by the difference of every touched entry. As all writes come through
	// here they equal a full recount, which verifyTotals does at start-up. The unsigned
	// wrap-around of intermediate values cancels out.
	bal, esc, seats := s.sumBalance, s.sumEscrow, s.sumSeats
	for a, v := range o.accounts {
		old := s.accounts[a]
		bal += v.Balance - old.Balance
		esc += v.Escrow - old.Escrow
	}
	for id, t := range o.tables {
		if t != nil {
			seats += t.SeatChips()
		}
		if old := s.tables[id]; old != nil {
			seats -= old.SeatChips()
		}
	}
	if err := checkSupply(&o.g, bal, esc, seats); err != nil {
		return err
	}
	cs, err := o.changes()
	if err != nil {
		return err
	}
	undo := s.updateTree(cs)
	if err := accept(s.tree.Root()); err != nil {
		undo()
		return err
	}
	s.sumBalance, s.sumEscrow, s.sumSeats, s.g = bal, esc, seats, o.g
	o.events = map[uint64][]poker.Event{}
	for a, v := range o.accounts {
		s.accounts[a] = v
	}
	for n, a := range o.names {
		if a == nil {
			delete(s.names, n)
		} else {
			s.names[n] = *a
		}
	}
	for id, t := range o.tables {
		i, have := slices.BinarySearch(s.tableIDs, id)
		if t == nil {
			delete(s.tables, id)
			delete(s.wake, id)
			if have {
				s.tableIDs = slices.Delete(s.tableIDs, i, i+1)
			}
			continue
		}
		if !have {
			s.tableIDs = slices.Insert(s.tableIDs, i, id)
		}
		if ev := t.TakeEvents(); len(ev) > 0 {
			o.events[id] = ev
		}
		s.tables[id] = t
		s.wake[id] = t.WakeAt()
	}
	return nil
}

func checkSupply(g *Globals, bal, esc, seats uint64) error {
	total := bal
	for _, v := range []uint64{seats, g.Faucet, g.Treasury} {
		var err error
		if total, err = add(total, v); err != nil {
			return ErrSupply
		}
	}
	supply, err := add(g.Genesis, g.Minted)
	if err != nil || total != supply || esc != seats {
		return fmt.Errorf("%w: accounted %d, supply %d, escrow %d, seats %d", ErrSupply, total, supply, esc, seats)
	}
	return nil
}

// updateTree applies sorted changes and returns a function that reverts them.
func (s *State) updateTree(cs []change) (undo func()) {
	structural := false
	pos := make([]int, len(cs))
	for i, c := range cs {
		at, ok := slices.BinarySearch(s.keys, c.key)
		pos[i] = at
		if ok == c.del { // delete existing or insert new
			structural = true
		}
		if !ok && c.del {
			pos[i] = -1 // created and deleted within one block
		}
	}
	if !structural {
		old := make([]crypto.Hash, len(cs))
		for i, c := range cs {
			old[i] = s.leaves[pos[i]]
			s.tree.Set(pos[i], c.leaf)
		}
		return func() {
			for i := range cs {
				s.tree.Set(pos[i], old[i])
			}
		}
	}
	oldKeys, oldLeaves, oldTree := s.keys, s.leaves, s.tree
	keys := make([]string, 0, len(s.keys)+len(cs))
	leaves := make([]crypto.Hash, 0, len(s.keys)+len(cs))
	i := 0
	for _, c := range cs {
		for i < len(s.keys) && s.keys[i] < c.key {
			keys, leaves = append(keys, s.keys[i]), append(leaves, s.leaves[i])
			i++
		}
		if i < len(s.keys) && s.keys[i] == c.key {
			i++
		}
		if !c.del {
			keys, leaves = append(keys, c.key), append(leaves, c.leaf)
		}
	}
	keys, leaves = append(keys, s.keys[i:]...), append(leaves, s.leaves[i:]...)
	var tree crypto.MerkleTree
	tree.Rebuild(leaves)
	s.keys, s.leaves, s.tree = keys, leaves, tree
	return func() { s.keys, s.leaves, s.tree = oldKeys, oldLeaves, oldTree }
}

// verifyFull recomputes totals and the root from scratch and compares them with the
// incrementally maintained values.
func (s *State) verifyFull() error {
	var bal, esc, seats uint64
	o := newOverlay(s)
	for a, v := range s.accounts {
		bal += v.Balance
		esc += v.Escrow
		o.accounts[a] = v
	}
	for n, a := range s.names {
		o.names[n] = &a
	}
	perSeat := map[crypto.Address]uint64{}
	for id, t := range s.tables {
		seats += t.SeatChips()
		o.tables[id] = t
		for _, st := range t.Seats {
			if st != nil {
				perSeat[st.Addr] += st.Stack
			}
		}
	}
	for a, v := range s.accounts {
		if perSeat[a] != v.Escrow {
			return fmt.Errorf("%w: escrow of %s", ErrSupply, a)
		}
	}
	if bal != s.sumBalance || esc != s.sumEscrow || seats != s.sumSeats {
		return fmt.Errorf("%w: running totals drifted", ErrSupply)
	}
	if err := checkSupply(&s.g, bal, esc, seats); err != nil {
		return err
	}
	cs, err := o.changes()
	if err != nil {
		return err
	}
	fresh := newState()
	fresh.updateTree(cs)
	if fresh.tree.Root() != s.tree.Root() || !slices.Equal(fresh.keys, s.keys) {
		return errors.New("state root differs from a full recomputation")
	}
	return nil
}
