// Package node ties the chain to the outside: block production, dealer, bots, HTTP,
// websockets and follower sync.
package node

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"math/rand/v2"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/sandisamp/blockchain-tut/chain"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

// OwnerEmail is the one account that administers the game. An email alone proves nothing here
// (there is no mail server), so claiming also needs the setup code from the data directory.
const OwnerEmail = "sandisamp@gmail.com"

const ownerCodeFile = "owner.code"

type Config struct {
	HTTP        string // listen address
	DataDir     string
	WebDir      string
	ChainID     string
	Bots        int
	BotsAlways  bool // play even when nobody watches
	Peer        string
	GenesisFile string // optional genesis to start a new data directory from
	TxRate      float64
	TrustProxy  bool
}

type Node struct {
	cfg      Config
	chain    *chain.Chain
	proposer *crypto.Key // nil for followers
	dealer   *Dealer     // nil for followers
	bots     *Bots
	hub      *hub
	rooms    *rooms   // histories of private games
	txLimit  *limiter // per IP, or per account for players with chips on a table
	faucets  *limiter // starting chips per IP
	reads    *limiter // costly queries per IP
	joins    joinGuard
	proxied  sync.Once
	kick     chan struct{} // wakes the block producer

	mu      sync.Mutex
	syncErr string
	peers   map[string]time.Time
}

func nowMs() uint64 { return uint64(time.Now().UnixMilli()) }

// secretFile loads a 32-byte hex secret, creating it (mode 0600) when absent and allowed.
func secretFile(path string, create bool) (s [32]byte, err error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) && create {
		s = crypto.NewSeed()
		return s, chain.WriteFileSync(path, []byte(hex.EncodeToString(s[:])+"\n"), 0o600)
	}
	if err != nil {
		return s, err
	}
	v, err := hex.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || len(v) != 32 {
		return s, fmt.Errorf("%s: not a 32-byte hex secret", path)
	}
	copy(s[:], v)
	return s, nil
}

// ownerCode loads the owner's setup code, creating it (mode 0600) when absent.
func ownerCode(path string) (string, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		code := crypto.NewOwnerCode()
		return code, chain.WriteFileSync(path, []byte(code+"\n"), 0o600)
	}
	return string(b), err
}

// New opens or creates the data directory. It does no networking except, for a follower with
// an empty data directory, fetching the genesis from its peer.
func New(cfg Config) (*Node, error) {
	if cfg.ChainID == "" {
		// Signatures cover the chain id, so a unique one keeps transactions of an earlier game
		// from being replayed in this one.
		seed := crypto.NewSeed()
		cfg.ChainID = fmt.Sprintf("p2pchip-%d-", chain.RulesVersion) + hex.EncodeToString(seed[:6])
	}
	if cfg.TxRate <= 0 {
		cfg.TxRate = 10
	}
	if cfg.Bots < 0 || cfg.Bots > MaxBots {
		return nil, fmt.Errorf("-bots must be 0 to %d", MaxBots)
	}
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, err
	}
	n := &Node{cfg: cfg, kick: make(chan struct{}, 1), peers: map[string]time.Time{}, txLimit: newLimiter(cfg.TxRate, 5*cfg.TxRate),
		faucets: newLimiter(1.0/600, 10), reads: newLimiter(30, 100), joins: joinGuard{seen: map[uint64]map[crypto.Address]joinedFrom{}}}
	n.hub = newHub(n)

	genPath := filepath.Join(cfg.DataDir, "genesis.json")
	gen, err := chain.LoadGenesis(genPath)
	exists := err == nil
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if !exists && cfg.GenesisFile != "" {
		if gen, err = chain.LoadGenesis(cfg.GenesisFile); err != nil {
			return nil, err
		}
	}
	if cfg.Peer != "" {
		if n.cfg.Peer, err = checkPeerURL(cfg.Peer); err != nil {
			return nil, err
		}
		if gen == nil {
			if gen, err = fetchGenesis(n.cfg.Peer); err != nil {
				return nil, err
			}
			log.Printf("trusting genesis %s from %s (pin it with -genesis)", gen.Hash(), n.cfg.Peer)
		}
		if err = n.openChain(gen); err != nil {
			return nil, err
		}
		n.chain.OnEvent(n.hub.onBlock)
		return n, nil
	}

	// With an existing genesis the keys must exist too; silently making new ones would only
	// hide that the chain can no longer be extended.
	var secrets [4][32]byte
	for i, f := range []string{"proposer.key", "dealer.key", "dealer.seed", "bots.key"} {
		if secrets[i], err = secretFile(filepath.Join(cfg.DataDir, f), gen == nil); err != nil {
			return nil, fmt.Errorf("node secrets: %w", err)
		}
	}
	n.proposer = crypto.KeyFromSeed(secrets[0])
	dealerKey := crypto.KeyFromSeed(secrets[1])
	bots := botKeys(secrets[3])
	if gen == nil {
		code, err := ownerCode(filepath.Join(cfg.DataDir, ownerCodeFile))
		if err != nil {
			return nil, fmt.Errorf("owner setup code: %w", err)
		}
		gen = chain.NewGenesis(cfg.ChainID, nowMs(), n.proposer.Pub, dealerKey.Pub, nil)
		gen.OwnerKey, gen.Bots = crypto.OwnerClaimKey(OwnerEmail, code).Pub, botAccounts(bots)
	}
	if gen.Proposer != n.proposer.Pub || gen.Dealer != dealerKey.Pub {
		return nil, errors.New("the keys in the data directory do not match its genesis")
	}
	if err = n.openChain(gen); err != nil {
		return nil, err
	}
	if n.chain.Info().Globals.Owner.IsZero() {
		log.Printf("no owner yet: sign up with the owner's email and the setup code in %s", filepath.Join(cfg.DataDir, ownerCodeFile))
	}
	n.dealer = NewDealer(dealerKey, secrets[2], gen.Hash())
	n.bots = newBots(n.chain, n.dealer, bots, cfg.Bots, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64())))
	n.chain.OnEvent(n.hub.onBlock)
	return n, nil
}

func (n *Node) openChain(gen *chain.Genesis) (err error) {
	if n.rooms, err = openRooms(n.cfg.DataDir, gen.Hash()); err != nil {
		return err
	}
	n.chain, err = chain.OpenJournal(n.cfg.DataDir, gen, n.rooms.record)
	return err
}

func (n *Node) Chain() *chain.Chain { return n.chain }

// Submit queues a transaction and wakes the producer.
func (n *Node) Submit(tx *types.Tx) error {
	err := n.chain.Submit(tx, nowMs())
	if err == nil {
		n.wake()
	}
	return err
}

func (n *Node) wake() {
	select {
	case n.kick <- struct{}{}:
	default:
	}
}

// Run serves until ctx is cancelled, then shuts down cleanly.
func (n *Node) Run(ctx context.Context) error {
	ln, err := net.Listen("tcp", n.cfg.HTTP)
	if err != nil {
		n.chain.Close()
		return err
	}
	return n.Serve(ctx, ln)
}

func (n *Node) Serve(ctx context.Context, ln net.Listener) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var wg sync.WaitGroup
	if n.cfg.Peer != "" {
		wg.Go(func() { n.follow(ctx) })
	} else {
		wg.Go(func() { n.produce(ctx) })
		wg.Go(func() { n.operate(ctx) })
	}
	srv := &http.Server{Handler: n.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second,
		WriteTimeout: 60 * time.Second, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 16 << 10}
	failed := make(chan error, 1)
	go func() { failed <- srv.Serve(ln) }()
	g := n.chain.Genesis()
	log.Printf("chain %s height %d, genesis %s", g.ChainID, n.chain.Info().Tip.Height, g.Hash())
	log.Printf("listening on http://%s", ln.Addr())

	var err error
	select {
	case <-ctx.Done():
	case err = <-failed:
	}
	cancel()
	n.hub.closeAll()
	sc, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	if e := srv.Shutdown(sc); e != nil {
		srv.Close()
	}
	wg.Wait()
	return errors.Join(err, n.chain.Close())
}

// Close releases a node that was never served.
func (n *Node) Close() error { return n.chain.Close() }

func (n *Node) produce(ctx context.Context) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-n.kick:
		case <-timer.C:
		}
		now, due := nowMs(), n.chain.NextBlockAt()
		if due > now && due < now+chain.IdleHeartbeatMs+1 {
			timer.Reset(time.Duration(due-now) * time.Millisecond)
			continue
		}
		// Also reached when the wall clock jumped far back: keep producing, chain time stands still.
		if _, err := n.chain.Produce(n.proposer, now); err != nil {
			log.Printf("block production failed: %v", err)
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
			}
		}
		wait := time.Duration(chain.MinBlockGapMs) * time.Millisecond
		if next := n.chain.NextBlockAt(); next > now && next < now+chain.IdleHeartbeatMs+1 {
			wait = time.Duration(next-now) * time.Millisecond
		} else {
			wait = time.Second
		}
		timer.Reset(wait)
	}
}

// operate drives the dealer and the bots.
func (n *Node) operate(ctx context.Context) {
	t := time.NewTicker(50 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		now := nowMs()
		n.dealer.Step(n.chain, now, n.mayStart, defaultPace)
		n.bots.Step(now)
		if n.chain.Info().Pool > 0 {
			n.wake()
		}
	}
}

// mayStart holds back new hands while only bots are at a table and nobody watches.
func (n *Node) mayStart(t *poker.Table) bool {
	if n.cfg.BotsAlways {
		return true
	}
	for _, s := range t.Seats {
		if s != nil && !n.bots.isBot(s.Addr) {
			return true
		}
	}
	return n.hub.watchers(t.ID)
}

func (n *Node) sawPeer(ip string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	now := time.Now()
	for k, t := range n.peers {
		if now.Sub(t) > 15*time.Second {
			delete(n.peers, k)
		}
	}
	if len(n.peers) < 1000 {
		n.peers[ip] = now
	}
}

// peerCount is the number of addresses that recently fetched raw blocks, or for a follower 1
// while its peer answers.
func (n *Node) peerCount() (c int) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.cfg.Peer != "" {
		if n.syncErr == "" {
			return 1
		}
		return 0
	}
	for _, t := range n.peers {
		if time.Since(t) <= 15*time.Second {
			c++
		}
	}
	return
}

func (n *Node) setSync(err error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.syncErr = ""
	if err != nil {
		n.syncErr = err.Error()
	}
}

func (n *Node) syncError() string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.syncErr
}
