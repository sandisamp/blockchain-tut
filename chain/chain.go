// Package chain is the ledger: state, execution, mempool and the persistent block log.
// It knows nothing about networking and never reads the wall clock; callers pass the time.
package chain

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

const (
	MinBlockGapMs   = 100
	BusyHeartbeatMs = 1000
	IdleHeartbeatMs = 5000
	MaxMempool      = 5000
	maxPerAccount   = 32 // pending transactions per sender
	poolTTLMs       = 60_000
)

var (
	ErrKnownTx  = errors.New("transaction is already known")
	ErrPoolFull = errors.New("mempool is full, try again shortly")
	ErrLinkage  = errors.New("block does not extend the chain")
)

// Event describes a committed block. It is delivered in height order.
type Event struct {
	Block    *types.Block
	Tables   []uint64         // changed or deleted, sorted
	Accounts []crypto.Address // changed, sorted
}

// Journal is what happened at one private table in one block.
type Journal struct {
	Height, TimestampMs uint64
	Table               *poker.Table // as committed; must not be modified
	Events              []poker.Event
	Names               map[crypto.Address]string // of everyone in Events, at that time
}

type txPos struct {
	height uint64
	index  uint32
}

type poolTx struct {
	tx      *types.Tx
	addedMs uint64
}

type Chain struct {
	mu       sync.RWMutex
	gen      *Genesis
	state    *State
	tip      *types.Block
	block0   *types.Block
	log      *blockLog
	index    map[crypto.Hash]txPos
	pool     []poolTx
	inPool   map[crypto.Hash]bool
	poolBy   map[crypto.Address]int
	pending  *overlay // committed state + pool
	onEvent  func(Event)
	notifyMu sync.Mutex // keeps event order equal to commit order
	unlock   func()
	journal  func(Journal)
}

// Open loads or creates the chain in dir and replays the whole log, verifying every
// signature, transition and state root. gen is written on first use; later runs must match it.
func Open(dir string, gen *Genesis) (*Chain, error) { return OpenJournal(dir, gen, nil) }

// OpenJournal is Open with a listener for private games. It is called in block order, first for
// every stored block and then for each new one, with the chain locked: it must not call back.
func OpenJournal(dir string, gen *Genesis, journal func(Journal)) (*Chain, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	unlock, err := lockDir(filepath.Join(dir, "LOCK"))
	if err != nil {
		return nil, err
	}
	c, err := open(dir, gen, journal)
	if err != nil {
		unlock()
		return nil, err
	}
	c.unlock = unlock
	return c, nil
}

func open(dir string, gen *Genesis, journal func(Journal)) (*Chain, error) {
	path := filepath.Join(dir, "genesis.json")
	if saved, err := LoadGenesis(path); err == nil {
		if saved.Hash() != gen.Hash() {
			return nil, errors.New("data directory belongs to a different genesis")
		}
	} else if errors.Is(err, os.ErrNotExist) {
		b, _ := json.MarshalIndent(gen, "", "  ")
		if err := WriteFileSync(path, append(b, '\n'), 0o644); err != nil {
			return nil, err
		}
	} else {
		return nil, err
	}
	state, b0, err := gen.build()
	if err != nil {
		return nil, err
	}
	c := &Chain{gen: gen, state: state, tip: b0, block0: b0, index: map[crypto.Hash]txPos{},
		inPool: map[crypto.Hash]bool{}, poolBy: map[crypto.Address]int{}, journal: journal}
	c.log, err = openLog(filepath.Join(dir, "blocks.log"), func(_ int, data []byte) error {
		b, err := types.DecodeBlock(data, gen.ChainID)
		if err != nil {
			return err
		}
		_, err = c.commitBlock(b, nil)
		return err
	})
	if err != nil {
		return nil, err
	}
	if err := c.state.verifyFull(); err != nil {
		c.log.close()
		return nil, err
	}
	c.resetPending(c.tip.TimestampMs)
	return c, nil
}

// LoadGenesis reads a genesis file.
func LoadGenesis(path string) (*Genesis, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var g Genesis
	if err := json.Unmarshal(b, &g); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return &g, nil
}

// OnEvent sets the single block listener. Set it before producing or importing.
func (c *Chain) OnEvent(f func(Event)) { c.onEvent = f }

func (c *Chain) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	err := c.log.close()
	if c.unlock != nil {
		c.unlock()
	}
	return err
}

// commitBlock executes and verifies a fully formed block. raw is appended to the log unless nil.
func (c *Chain) commitBlock(b *types.Block, raw []byte) (*overlay, error) {
	p := c.tip
	switch {
	case b.Height != p.Height+1 || b.PrevHash != p.Hash:
		return nil, ErrLinkage
	case b.Proposer != c.gen.Proposer:
		return nil, errors.New("block is not from the authorised proposer")
	case b.TimestampMs < p.TimestampMs:
		return nil, errors.New("block time goes backwards")
	case b.ClockMs != nextClock(&p.Header, b.TimestampMs):
		return nil, errors.New("wrong chain clock")
	}
	o, _, err := execute(c.state, b.ClockMs, b.Txs, func(t *types.Tx, err error) error {
		return fmt.Errorf("tx %s: %w", t.Hash, err)
	})
	if err != nil {
		return nil, err
	}
	err = c.state.commit(o, func(root crypto.Hash) error {
		if root != b.StateRoot {
			return errors.New("state root mismatch")
		}
		if raw != nil {
			return c.log.append(raw)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	c.setTip(b)
	c.record(b, o)
	return o, nil
}

func (c *Chain) record(b *types.Block, o *overlay) {
	if c.journal == nil {
		return
	}
	for id, events := range o.events {
		names := map[crypto.Address]string{}
		for _, e := range events {
			names[e.Addr] = c.state.accounts[e.Addr].Name
			for _, p := range e.Players {
				names[p.Addr] = c.state.accounts[p.Addr].Name
			}
		}
		c.journal(Journal{b.Height, b.TimestampMs, c.state.tables[id], events, names})
	}
}

func (c *Chain) setTip(b *types.Block) {
	c.tip = b
	for i, t := range b.Txs {
		c.index[t.Hash] = txPos{b.Height, uint32(i)}
	}
}

// Import verifies and appends a block received from a peer.
func (c *Chain) Import(raw []byte, nowMs uint64) error {
	b, err := types.DecodeBlock(raw, c.gen.ChainID)
	if err != nil {
		return err
	}
	c.notifyMu.Lock()
	defer c.notifyMu.Unlock()
	c.mu.Lock()
	o, err := c.commitBlock(b, raw)
	if err == nil {
		c.resetPending(nowMs)
	}
	c.mu.Unlock()
	if err == nil {
		c.emit(b, o)
	}
	return err
}

// Produce makes, persists and applies the next block from the mempool.
func (c *Chain) Produce(k *crypto.Key, nowMs uint64) (*types.Block, error) {
	if k.Pub != c.gen.Proposer {
		return nil, errors.New("not the proposer key")
	}
	c.notifyMu.Lock()
	defer c.notifyMu.Unlock()
	c.mu.Lock()
	b, o, err := c.produce(k, nowMs)
	c.mu.Unlock()
	if err == nil {
		c.emit(b, o)
	}
	return b, err
}

func (c *Chain) produce(k *crypto.Key, nowMs uint64) (*types.Block, *overlay, error) {
	ts := max(nowMs, c.tip.TimestampMs)
	b := &types.Block{Header: types.Header{Version: types.BlockVersion, ChainID: c.gen.ChainID, Height: c.tip.Height + 1,
		PrevHash: c.tip.Hash, TimestampMs: ts, Proposer: k.Pub, ClockMs: nextClock(&c.tip.Header, ts)}}
	var txs []*types.Tx
	size := 1024
	for _, p := range c.pool {
		if size += len(p.tx.Raw) + 4; len(txs) == types.MaxBlockTxs || size > types.MaxBlockSize {
			break
		}
		txs = append(txs, p.tx)
	}
	dropped := map[crypto.Hash]bool{}
	o, done, err := execute(c.state, b.ClockMs, txs, func(t *types.Tx, _ error) error {
		dropped[t.Hash] = true
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	b.Txs = done
	b.TxRoot = types.TxRoot(done)
	err = c.state.commit(o, func(root crypto.Hash) error {
		b.StateRoot = root
		b.Seal(k)
		return c.log.append(b.Encode())
	})
	if err != nil {
		return nil, nil, err
	}
	c.setTip(b)
	c.record(b, o)
	c.pool = slices.DeleteFunc(c.pool, func(p poolTx) bool { return dropped[p.tx.Hash] })
	c.resetPending(nowMs)
	return b, o, nil
}

func (c *Chain) emit(b *types.Block, o *overlay) {
	if c.onEvent == nil {
		return
	}
	e := Event{Block: b}
	for id := range o.tables {
		e.Tables = append(e.Tables, id)
	}
	for a := range o.accounts {
		e.Accounts = append(e.Accounts, a)
	}
	slices.Sort(e.Tables)
	slices.SortFunc(e.Accounts, func(a, b crypto.Address) int { return slices.Compare(a[:], b[:]) })
	c.onEvent(e)
}

// ---- mempool ----

// resetPending rebuilds the pending state on top of the new tip, dropping pool entries that
// were included, expired or are no longer valid.
func (c *Chain) resetPending(nowMs uint64) {
	old := c.pool
	c.pool = nil
	clear(c.inPool)
	clear(c.poolBy)
	c.pending = newOverlay(c.state)
	c.pending.g.ClockMs = nextClock(&c.tip.Header, nowMs)
	for _, p := range old {
		if _, done := c.index[p.tx.Hash]; done || p.addedMs+poolTTLMs < nowMs {
			continue
		}
		if applyTx(c.pending, p.tx) == nil {
			c.addPool(p)
		}
	}
}

func (c *Chain) addPool(p poolTx) {
	c.pool = append(c.pool, p)
	c.inPool[p.tx.Hash] = true
	c.poolBy[p.tx.From]++
}

// Submit validates a transaction against the pending state and queues it.
func (c *Chain) Submit(tx *types.Tx, nowMs uint64) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.submit(tx, nowMs)
}

// SubmitForTable builds a transaction from a table as it will be after everything already
// queued, and queues it behind that. Without this, players who keep sitting down and standing up
// could make the dealer's number of cards wrong every time. build returns nil to do nothing.
func (c *Chain) SubmitForTable(k *crypto.Key, table, nowMs uint64, build func(t *poker.Table, clock uint64) types.Payload) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := c.pending.table(table)
	if t == nil {
		return nil
	}
	p := build(t, nextClock(&c.tip.Header, nowMs))
	if p == nil {
		return nil
	}
	return c.submit(types.NewTx(k, c.gen.ChainID, c.pending.account(k.Addr).Nonce, p), nowMs)
}

func (c *Chain) submit(tx *types.Tx, nowMs uint64) error {
	if _, ok := c.index[tx.Hash]; ok || c.inPool[tx.Hash] {
		return ErrKnownTx
	}
	// A full pool must not keep seated players or the dealer from acting in time.
	dealer := tx.PubKey == c.gen.Dealer
	urgent := dealer || c.state.accounts[tx.From].Escrow > 0
	if len(c.pool) >= MaxMempool && !urgent || c.poolBy[tx.From] >= maxPerAccount && !dealer {
		return ErrPoolFull
	}
	c.pending.g.ClockMs = max(c.pending.g.ClockMs, nextClock(&c.tip.Header, nowMs))
	if err := applyTx(c.pending, tx); err != nil {
		return err
	}
	c.addPool(poolTx{tx, nowMs})
	return nil
}

// SubmitWith builds a transaction at the sender's next nonce and submits it atomically.
func (c *Chain) SubmitWith(k *crypto.Key, p types.Payload, nowMs uint64) (*types.Tx, error) {
	tx := types.NewTx(k, c.gen.ChainID, c.NextNonce(k.Addr), p)
	return tx, c.Submit(tx, nowMs)
}

func (c *Chain) NextNonce(a crypto.Address) uint64 {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.pending.account(a).Nonce
}

// NextBlockAt is the wall time at which the next block is due: at once (after the minimum gap)
// if transactions are waiting, when a poker deadline expires, or at the heartbeat.
func (c *Chain) NextBlockAt() uint64 {
	c.mu.RLock()
	defer c.mu.RUnlock()
	t := c.tip.TimestampMs
	if len(c.pool) > 0 {
		return t + MinBlockGapMs
	}
	next := uint64(IdleHeartbeatMs)
	for _, id := range c.state.tableIDs {
		if c.state.tables[id].Seated() >= 2 {
			next = BusyHeartbeatMs
			break
		}
	}
	for _, w := range c.state.wake {
		if w <= c.tip.ClockMs {
			next = min(next, MinBlockGapMs)
		} else {
			next = min(next, max(w-c.tip.ClockMs, MinBlockGapMs))
		}
	}
	return t + next
}

// ---- reads ----

// Info is a consistent view of the chain head.
type Info struct {
	Tip     *types.Block
	Globals Globals
	Pool    int
}

func (c *Chain) Genesis() *Genesis { return c.gen }

func (c *Chain) Info() Info {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return Info{c.tip, c.state.g, len(c.pool)}
}

// ClockAt estimates the chain clock at a wall time after the tip.
func (c *Chain) ClockAt(nowMs uint64) uint64 {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return nextClock(&c.tip.Header, nowMs)
}

// Account returns the committed account and whether the chain has ever seen it.
func (c *Chain) Account(a crypto.Address) (acc Account, nextNonce uint64, ok bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	acc, ok = c.state.accounts[a]
	return acc, c.pending.account(a).Nonce, ok
}

func (c *Chain) Lookup(name string) (crypto.Address, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if !validName(name) {
		return crypto.Address{}, false
	}
	return c.state.nameOwner(strings.ToLower(name))
}

// Table returns a committed table (nil if absent). It must not be modified.
func (c *Chain) Table(id uint64) *poker.Table {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.state.tables[id]
}

// Tables returns all committed tables by id. They must not be modified.
func (c *Chain) Tables() []*poker.Table {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]*poker.Table, len(c.state.tableIDs))
	for i, id := range c.state.tableIDs {
		out[i] = c.state.tables[id]
	}
	return out
}

func (c *Chain) FindTx(h crypto.Hash) (height uint64, index uint32, ok bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	p, ok := c.index[h]
	return p.height, p.index, ok
}

// RawBlock returns the encoded block at a height, or nil if it does not exist.
func (c *Chain) RawBlock(h uint64) ([]byte, error) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if h > c.tip.Height {
		return nil, nil
	}
	if h == 0 {
		return c.block0.Encode(), nil
	}
	return c.log.read(int(h - 1))
}

// Block decodes a stored block without repeating signature checks.
func (c *Chain) Block(h uint64) (*types.Block, error) {
	raw, err := c.RawBlock(h)
	if err != nil || raw == nil {
		return nil, err
	}
	return types.DecodeStoredBlock(raw, c.gen.ChainID)
}

// Holder is an account with its address.
type Holder struct {
	Addr crypto.Address
	Account
	NextNonce uint64
}

// Rich returns the n largest holders by wallet plus escrow.
func (c *Chain) Rich(n int) []Holder {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]Holder, 0, len(c.state.accounts))
	for a, v := range c.state.accounts {
		out = append(out, Holder{Addr: a, Account: v})
	}
	slices.SortFunc(out, func(x, y Holder) int {
		if a, b := x.Balance+x.Escrow, y.Balance+y.Escrow; a != b {
			if a > b {
				return -1
			}
			return 1
		}
		return slices.Compare(x.Addr[:], y.Addr[:])
	})
	out = out[:min(n, len(out))]
	for i := range out {
		out[i].NextNonce = c.pending.account(out[i].Addr).Nonce
	}
	return out
}

// Players returns up to n accounts of people by name, leaving out bots, the owner and the
// block producer.
func (c *Chain) Players(n int) []Holder {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := []Holder{}
	for a, v := range c.state.accounts {
		if !v.Bot && a != c.state.g.Owner && a != c.gen.Proposer.Address() && a != c.gen.Dealer.Address() {
			out = append(out, Holder{Addr: a, Account: v, NextNonce: c.pending.account(a).Nonce})
		}
	}
	slices.SortFunc(out, func(x, y Holder) int {
		if (x.Name == "") != (y.Name == "") { // unnamed accounts last
			return strings.Compare(y.Name, x.Name)
		}
		return cmp.Or(strings.Compare(strings.ToLower(x.Name), strings.ToLower(y.Name)), slices.Compare(x.Addr[:], y.Addr[:]))
	})
	return out[:min(n, len(out))]
}

// Verify recomputes supply totals and the state root from scratch.
func (c *Chain) Verify() error {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.state.verifyFull()
}
