package chain

import (
	"bytes"
	"errors"
	"math/rand/v2"
	"os"
	"path/filepath"
	"testing"

	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/types"
)

const t0 = uint64(1_700_000_000_000)

type env struct {
	t                *testing.T
	c                *Chain
	dir              string
	gen              *Genesis
	proposer, dealer *crypto.Key
	now              uint64
}

func key(n byte) *crypto.Key { return crypto.KeyFromSeed([32]byte{n, 1}) }

func newEnv(t *testing.T) *env {
	e := &env{t: t, dir: t.TempDir(), proposer: key(250), dealer: key(251), now: t0}
	e.gen = NewGenesis("test", t0, e.proposer.Pub, e.dealer.Pub, []GenesisAccount{{key(1).Addr, "Alice", 1000 * Coin, false}, {key(2).Addr, "Bob", 1000 * Coin, true}})
	e.gen.OwnerKey = key(240).Pub
	e.gen.Bots = []GenesisAccount{{key(241).Addr, "Robo", 5000 * Coin, true}}
	e.open()
	t.Cleanup(func() { e.c.Close() })
	return e
}

func (e *env) open() {
	e.t.Helper()
	c, err := Open(e.dir, e.gen)
	if err != nil {
		e.t.Fatal(err)
	}
	e.c = c
}

func (e *env) block() *types.Block {
	e.t.Helper()
	e.now += 1000
	b, err := e.c.Produce(e.proposer, e.now)
	if err != nil {
		e.t.Fatal(err)
	}
	return b
}

func (e *env) send(k *crypto.Key, p types.Payload) error {
	_, err := e.c.SubmitWith(k, p, e.now)
	return err
}

func (e *env) must(k *crypto.Key, p types.Payload) {
	e.t.Helper()
	if err := e.send(k, p); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) bal(k *crypto.Key) uint64 { a, _, _ := e.c.Account(k.Addr); return a.Balance }

func TestGenesisSupply(t *testing.T) {
	e := newEnv(t)
	g := e.c.Info().Globals
	if g.Supply() != 100_000_000*Coin || g.Faucet != 60_000_000*Coin || g.Treasury != 30_000_000*Coin-2000*Coin {
		t.Fatalf("%+v", g)
	}
	if len(e.c.Tables()) != 3 {
		t.Fatal("missing default tables")
	}
}

func TestDoubleSpendAndNonce(t *testing.T) {
	e := newEnv(t)
	a, b := key(1), key(2)
	t1 := types.NewTx(a, "test", 0, &types.Transfer{To: b.Addr, Amount: 900 * Coin})
	t2 := types.NewTx(a, "test", 0, &types.Transfer{To: key(3).Addr, Amount: 900 * Coin})
	t3 := types.NewTx(a, "test", 1, &types.Transfer{To: key(3).Addr, Amount: 900 * Coin})
	if err := e.c.Submit(t1, e.now); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []*types.Tx{t1, t2, t3} {
		if e.c.Submit(bad, e.now) == nil {
			t.Fatal("double spend accepted into pool")
		}
	}
	if e.c.NextNonce(a.Addr) != 1 {
		t.Fatal("nextNonce must count pending")
	}
	if n := len(e.block().Txs); n != 1 {
		t.Fatal(n)
	}
	if err := e.c.Submit(t1, e.now); !errors.Is(err, ErrKnownTx) {
		t.Fatal("replay:", err)
	}
	if e.bal(a) != 100*Coin || e.bal(b) != 1900*Coin {
		t.Fatal(e.bal(a), e.bal(b))
	}
	if e.send(a, &types.Transfer{To: a.Addr, Amount: Coin}) == nil {
		t.Fatal("self-transfer accepted")
	}
	e.block()
	if e.bal(a) != 100*Coin {
		t.Fatal("self transfer changed the balance")
	}
	if e.send(a, &types.Transfer{To: b.Addr, Amount: 1<<64 - 1}) == nil {
		t.Fatal("huge transfer accepted")
	}
}

func TestNames(t *testing.T) {
	e := newEnv(t)
	if e.send(key(2), &types.SetName{Name: "ALICE"}) == nil {
		t.Fatal("case-insensitive duplicate accepted")
	}
	for _, n := range []string{"ab", "has space", "waytoolongname_17", "né_e"} {
		if e.send(key(2), &types.SetName{Name: n}) == nil {
			t.Fatalf("name %q accepted", n)
		}
	}
	e.must(key(1), &types.SetName{Name: "aliCE"})
	e.must(key(1), &types.SetName{Name: "Carol"})
	for _, n := range []string{"Alice", "a1ice", "AL_ICE", "Car0l"} { // given up, or lookalikes
		if e.send(key(2), &types.SetName{Name: n}) == nil {
			t.Fatalf("posing as another player with %q", n)
		}
	}
	e.block()
	if a, ok := e.c.Lookup("alice"); !ok || a != key(1).Addr {
		t.Fatal("old name does not stay with its account")
	}
	if _, ok := e.c.Lookup("~allce"); ok {
		t.Fatal("internal key is visible")
	}
	e.must(key(1), &types.SetName{Name: "alice"}) // back to an own name is free
	for _, n := range []string{"name_a", "name_b", "name_c"} {
		e.must(key(1), &types.SetName{Name: n})
	}
	if e.send(key(1), &types.SetName{Name: "name_d"}) == nil {
		t.Fatal("unlimited names")
	}
	e.must(key(2), &types.JoinTable{Table: 1, Seat: 0, BuyIn: 800 * Coin})
	if e.send(key(2), &types.SetName{Name: "Other"}) == nil {
		t.Fatal("renamed while seated")
	}
}

func claim(signer, who *crypto.Key) *types.ClaimOwner {
	return &types.ClaimOwner{Proof: signer.Sign(crypto.OwnerClaimHash("test", who.Addr))}
}

func TestOwner(t *testing.T) {
	e := newEnv(t)
	owner, robo := key(230), key(241)
	if a, _, _ := e.c.Account(robo.Addr); a.Balance != 0 || !a.Bot || a.Name != "Robo" {
		t.Fatalf("bot before the claim: %+v", a)
	}
	if e.send(key(9), &types.Faucet{}) == nil {
		t.Fatal("faucet paid without an owner")
	}
	good := claim(key(240), owner)
	for what, err := range map[string]error{"wrong code": e.send(owner, claim(key(239), owner)), "stolen proof": e.send(key(9), good), "empty": e.send(owner, &types.ClaimOwner{})} {
		if err == nil {
			t.Fatal("claimed with", what)
		}
	}
	e.must(owner, good)
	e.block()
	pool := FaucetPool + TreasuryPool - 2000*Coin
	if e.bal(owner) != uint64(pool-5000*Coin) || e.bal(robo) != 5000*Coin {
		t.Fatal(e.bal(owner), e.bal(robo))
	}
	if g := e.c.Info().Globals; g.Owner != owner.Addr || g.Faucet != 0 || g.Treasury != 0 {
		t.Fatalf("%+v", g)
	}
	if e.send(key(9), claim(key(240), key(9))) == nil || e.send(owner, claim(key(240), owner)) == nil {
		t.Fatal("claimed twice")
	}
	before := e.bal(owner)
	e.must(key(9), &types.Faucet{})
	e.must(owner, &types.Transfer{To: key(10).Addr, Amount: 1_000_000 * Coin})
	e.block()
	if e.bal(key(9)) != FaucetAmount || e.bal(key(10)) != 1_000_000*Coin || e.bal(owner) != before-FaucetAmount-1_000_000*Coin {
		t.Fatal("starting chips and gifts must come from the owner")
	}
	if ps := e.c.Players(10); len(ps) != 3 || ps[0].Name != "Alice" { // Alice, 9 and 10
		t.Fatalf("%+v", ps)
	}
	e.must(owner, &types.Transfer{To: key(11).Addr, Amount: e.bal(owner)})
	if e.send(owner, &types.Faucet{}) == nil || e.send(key(12), &types.Faucet{}) == nil {
		t.Fatal("faucet paid from an empty wallet")
	}
	e.block()
	root := e.c.Info().Tip.StateRoot
	e.c.Close()
	e.open() // replay from disk
	if i := e.c.Info(); i.Tip.StateRoot != root || i.Globals.Owner != owner.Addr || e.c.Verify() != nil {
		t.Fatal("owner lost on restart")
	}
}

func TestNoOwnerKeyMeansNoOwner(t *testing.T) {
	gen := NewGenesis("test", t0, key(250).Pub, key(251).Pub, nil)
	c, err := Open(t.TempDir(), gen)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if _, err := c.SubmitWith(key(1), &types.ClaimOwner{}, t0); err == nil {
		t.Fatal("claimed a chain without an owner key")
	}
}

func TestFaucet(t *testing.T) {
	e := newEnv(t)
	k := key(9)
	e.must(key(230), claim(key(240), key(230)))
	e.must(k, &types.Faucet{})
	e.block()
	if e.bal(k) != FaucetAmount || e.send(k, &types.Faucet{}) == nil {
		t.Fatal("faucet amount or holding rule")
	}
	if e.send(k, &types.Transfer{To: key(1).Addr, Amount: 1}) == nil {
		t.Fatal("starting chips were sent on")
	}
	e.must(key(1), &types.Transfer{To: k.Addr, Amount: 50 * Coin})
	e.must(k, &types.Transfer{To: key(1).Addr, Amount: 50 * Coin}) // above the starting chips
	e.block()
	if e.send(k, &types.Faucet{}) == nil {
		t.Fatal("cooldown ignored")
	}
	for range 60 {
		e.block()
	}
	if e.send(k, &types.Faucet{}) == nil {
		t.Fatal("faucet paid an account that still has its chips")
	}
	// Chips on a table count as holdings.
	e.must(k, &types.JoinTable{Table: 2, Seat: 0, BuyIn: 10_000 * Coin})
	for range 62 {
		e.block()
	}
	if e.bal(k) != 0 || e.send(k, &types.Faucet{}) == nil {
		t.Fatal("escrow not counted")
	}
}

func TestDealerOnly(t *testing.T) {
	e := newEnv(t)
	for _, k := range []*crypto.Key{key(1), key(2)} {
		e.must(k, &types.JoinTable{Table: 1, Seat: 255, BuyIn: 800 * Coin})
	}
	for range 3 {
		e.block()
	}
	p := &types.DealStart{Table: 1, Hand: 1, Commitments: make([]crypto.Hash, 9)}
	if e.send(key(1), p) == nil {
		t.Fatal("player started a hand")
	}
	e.must(e.dealer, p)
}

func TestClockAndReward(t *testing.T) {
	e := newEnv(t)
	e.now += 3_600_000 // an hour's outage
	b := e.block()
	if b.ClockMs != MaxClockStepMs {
		t.Fatal("outage must count as 5 s, got", b.ClockMs)
	}
	e.now -= 10_000_000 // wall clock jumps back
	if b2 := e.block(); b2.ClockMs != b.ClockMs || b2.TimestampMs != b.TimestampMs {
		t.Fatal("clock moved backwards")
	}
	if got := mintedAt(GenesisSupply, yearMs); got != GenesisSupply/100*3 {
		t.Fatal("yearly reward", got)
	}
	if g := e.c.Info().Globals; g.Minted != mintedAt(GenesisSupply, g.ClockMs) || e.bal(e.proposer) != ProposerAmount+g.Minted {
		t.Fatal("reward accounting")
	}
}

func TestRejectsForgedBlocks(t *testing.T) {
	e := newEnv(t)
	other, err := Open(t.TempDir(), e.gen)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	e.must(key(1), &types.Transfer{To: key(2).Addr, Amount: Coin})
	good := e.block()
	forge := func(k *crypto.Key, f func(*types.Block)) []byte {
		b := *good
		b.Txs = append([]*types.Tx{}, good.Txs...)
		f(&b)
		b.TxRoot = types.TxRoot(b.Txs)
		b.Seal(k)
		return b.Encode()
	}
	root := other.Info().Tip.StateRoot
	for name, raw := range map[string][]byte{
		"impostor":   forge(key(9), func(b *types.Block) { b.Proposer = key(9).Pub }),
		"state root": forge(e.proposer, func(b *types.Block) { b.StateRoot[0] ^= 1 }),
		"dropped tx": forge(e.proposer, func(b *types.Block) { b.Txs = nil }),
		"doubled tx": forge(e.proposer, func(b *types.Block) { b.Txs = append(b.Txs, b.Txs[0]) }),
		"clock":      forge(e.proposer, func(b *types.Block) { b.ClockMs++ }),
		"height":     forge(e.proposer, func(b *types.Block) { b.Height++ }),
		"parent":     forge(e.proposer, func(b *types.Block) { b.PrevHash[3] ^= 1 }),
		"time":       forge(e.proposer, func(b *types.Block) { b.TimestampMs = 1; b.ClockMs = 0 }),
	} {
		if other.Import(raw, e.now) == nil {
			t.Fatalf("%s: forged block accepted", name)
		}
		if other.Info().Tip.Height != 0 || other.Verify() != nil || other.state.tree.Root() != root {
			t.Fatalf("%s: rejected block changed state", name)
		}
	}
	if err := other.Import(good.Encode(), e.now); err != nil {
		t.Fatal(err)
	}
}

func TestSupplyViolationRejected(t *testing.T) {
	e := newEnv(t)
	o := newOverlay(e.c.state)
	if err := o.credit(key(5).Addr, 1); err != nil {
		t.Fatal(err)
	}
	err := e.c.state.commit(o, func(crypto.Hash) error { t.Fatal("accepted"); return nil })
	if !errors.Is(err, ErrSupply) || e.c.Verify() != nil {
		t.Fatal(err)
	}
}

// Random valid and invalid transactions: the invariant holds, rejected ones change nothing,
// and a restart and a second node both arrive at the same root.
func TestRandomTxs(t *testing.T) {
	e := newEnv(t)
	e.must(key(1), claim(key(240), key(1)))
	follower, err := Open(t.TempDir(), e.gen)
	if err != nil {
		t.Fatal(err)
	}
	defer follower.Close()
	for i := byte(3); i <= 30; i++ { // chips that may be sent on, unlike starting chips
		e.must(key(1), &types.Transfer{To: key(i).Addr, Amount: 20_000 * Coin})
	}
	r := rand.New(rand.NewPCG(1, 2))
	accepted, rejected := 0, 0
	for i := range 400 {
		for range r.IntN(8) {
			k := key(byte(1 + r.IntN(30)))
			tbl := uint64(r.IntN(8))
			amt := r.Uint64N(3000 * Coin)
			if r.IntN(20) == 0 {
				amt = r.Uint64()
			}
			var p types.Payload
			switch r.IntN(9) {
			case 0, 1:
				p = &types.Transfer{To: key(byte(1 + r.IntN(40))).Addr, Amount: amt}
			case 2:
				p = &types.SetName{Name: string([]byte{'n', 'm', byte('a' + r.IntN(8)), byte('a' + r.IntN(8))})}
			case 3:
				p = &types.Faucet{}
			case 4:
				p = &types.CreateTable{Name: "x", SmallBlind: 1, BigBlind: 2, MaxSeats: uint8(r.IntN(8)), MinBuyIn: 10, MaxBuyIn: amt, TurnMs: 5000}
			case 5:
				p = &types.JoinTable{Table: tbl, Seat: uint8(r.IntN(7)), BuyIn: amt}
			case 6:
				p = &types.LeaveTable{Table: tbl}
			case 7:
				p = &types.TopUp{Table: tbl, Amount: amt}
			case 8:
				p = &types.SetSitOut{Table: tbl, Out: r.IntN(2) == 0}
			}
			if e.send(k, p) == nil {
				accepted++
			} else {
				rejected++
			}
		}
		b := e.block()
		if err := follower.Import(b.Encode(), e.now); err != nil {
			t.Fatal(err)
		}
		if i%20 == 0 {
			if err := e.c.Verify(); err != nil {
				t.Fatal(err)
			}
		}
	}
	if accepted < 200 || rejected < 200 {
		t.Fatal("test is not exercising both paths", accepted, rejected)
	}
	root := e.c.Info().Tip.StateRoot
	if follower.Info().Tip.StateRoot != root || follower.Verify() != nil {
		t.Fatal("follower diverged")
	}
	e.c.Close()
	e.open()
	if e.c.Info().Tip.StateRoot != root || e.c.Verify() != nil {
		t.Fatal("restart diverged")
	}
}

func TestLogDamage(t *testing.T) {
	e := newEnv(t)
	for range 5 {
		e.must(key(1), &types.Transfer{To: key(2).Addr, Amount: Coin})
		e.block()
	}
	path := filepath.Join(e.dir, "blocks.log")
	e.c.Close()
	whole, _ := os.ReadFile(path)
	try := func(b []byte) (uint64, error) {
		if err := os.WriteFile(path, b, 0o644); err != nil {
			t.Fatal(err)
		}
		c, err := Open(e.dir, e.gen)
		if err != nil {
			return 0, err
		}
		defer c.Close()
		return c.Info().Tip.Height, c.Verify()
	}
	last := bytes.LastIndex(whole, recMagic[:])
	for _, cut := range []int{len(whole) - 1, last + recHeader + 3, last + 5, last + 1} {
		if h, err := try(whole[:cut]); err != nil || h != 4 {
			t.Fatalf("torn at %d: height %d, %v", cut, h, err)
		}
		if st, _ := os.Stat(path); st.Size() != int64(last) {
			t.Fatal("tail not cut")
		}
	}
	for _, at := range []int{2, 6, 9, 60, last - 1} { // damage before the last record
		bad := bytes.Clone(whole)
		bad[at] ^= 0x40
		if _, err := try(bad); err == nil {
			t.Fatalf("damage at %d went unnoticed", at)
		}
		if now, _ := os.ReadFile(path); !bytes.Equal(now, bad) {
			t.Fatal("damaged log was modified")
		}
	}
	if h, err := try(whole); err != nil || h != 5 {
		t.Fatal(h, err)
	}
	c, err := Open(e.dir, e.gen)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Open(e.dir, e.gen); err == nil {
		t.Fatal("two nodes opened one data directory")
	}
	c.Close()
	e.open()
}

func BenchmarkBlock10kAccounts(b *testing.B) {
	gen := NewGenesis("test", t0, key(250).Pub, key(251).Pub, nil)
	for i := range 10_000 {
		gen.Accounts = append(gen.Accounts, GenesisAccount{Address: crypto.Address{byte(i), byte(i >> 8), 9}, Amount: Coin})
	}
	gen.Accounts = append(gen.Accounts, GenesisAccount{Address: key(1).Addr, Amount: 1e6 * Coin})
	c, err := Open(b.TempDir(), gen)
	if err != nil {
		b.Fatal(err)
	}
	defer c.Close()
	now := t0
	for i := 0; b.Loop(); i++ {
		now += 100
		// a new account every block: the slow path, a full tree rebuild
		if _, err := c.SubmitWith(key(1), &types.Transfer{To: crypto.Address{byte(i), byte(i >> 8), byte(i >> 16), 77}, Amount: 1}, now); err != nil {
			b.Fatal(err)
		}
		if _, err := c.Produce(key(250), now); err != nil {
			b.Fatal(err)
		}
	}
}
