package node

import (
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/sandisamp/blockchain-tut/chain"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/engine"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

func roomTable(key *crypto.Key) *types.CreateTable {
	return &types.CreateTable{Name: "Back Room", SmallBlind: coin, BigBlind: 2 * coin, MaxSeats: 3, MinBuyIn: 80 * coin,
		MaxBuyIn: 400 * coin, TurnMs: 10_000, Room: &types.Room{Key: key.Pub, Salt: [16]byte{1}}}
}

func TestPrivateRoomJoin(t *testing.T) {
	s := newSim(t, 21)
	room := tkey(77)
	s.must(tkey(1), roomTable(room))
	s.step(150)
	proof := func(k *crypto.Key, chainID string, table uint64, who crypto.Address) *crypto.Sig {
		p := k.Sign(crypto.RoomJoinHash(chainID, table, who))
		return &p
	}
	join := func(p *crypto.Sig) *types.JoinTable {
		return &types.JoinTable{Table: 4, Seat: types.AnySeat, BuyIn: 100 * coin, Proof: p}
	}
	good := proof(room, "sim", 4, tkey(1).Addr)
	s.must(tkey(1), join(good))
	for what, p := range map[string]*crypto.Sig{"none": nil, "copied from player 1": good, "wrong password": proof(tkey(78), "sim", 4, tkey(2).Addr),
		"other table": proof(room, "sim", 5, tkey(2).Addr), "other chain": proof(room, "sin", 4, tkey(2).Addr)} {
		if _, err := s.c.SubmitWith(tkey(2), join(p), s.now); err == nil || !strings.Contains(err.Error(), "wrong room password") {
			t.Fatalf("proof %q: %v", what, err)
		}
	}
	s.must(tkey(2), join(proof(room, "sim", 4, tkey(2).Addr)))
	s.until("private hand", betting, 4)
	for range 200 { // bots never come in
		s.bots.Step(s.now)
		s.step(100)
	}
	if n := s.c.Table(4).Seated(); n > 2 {
		t.Fatal("a bot sat down in a private room")
	}
}

func TestPrivateRoomWatching(t *testing.T) {
	n, url, _ := startNode(t, Config{DataDir: t.TempDir(), TxRate: 100})
	a, room := tkey(1), tkey(77)
	for i, p := range []types.Payload{&types.Faucet{}, roomTable(room)} {
		if code, body := postTx(t, url, types.NewTx(a, testChain, uint64(i), p).Raw); code != 200 {
			t.Fatal(body)
		}
	}
	eventually(t, "room opens", func() bool { return n.chain.Table(4) != nil })
	view := func(c *wsConn, k *crypto.Key) string {
		p := k.Sign(crypto.RoomViewHash(testChain, 4, c.ch))
		return hex.EncodeToString(p[:])
	}
	c, other := dial(t, url), dial(t, url)
	for _, bad := range []string{"", "zz", view(c, tkey(78)), view(other, room)} {
		c.write(msg{"t": "sub", "table": 4, "room": bad})
		if c.wait("locked", 3*time.Second) == nil {
			t.Fatalf("watched with proof %q", bad)
		}
	}
	c.write(msg{"t": "sub", "table": 4, "room": view(c, room)})
	if c.wait("table", 3*time.Second) == nil {
		t.Fatal("the password does not open the room")
	}
	// A seated player needs no password, for example after reopening the browser.
	p := room.Sign(crypto.RoomJoinHash(testChain, 4, a.Addr))
	if code, body := postTx(t, url, types.NewTx(a, testChain, 2, &types.JoinTable{Table: 4, Seat: 0, BuyIn: 100 * coin, Proof: &p}).Raw); code != 200 {
		t.Fatal(body)
	}
	eventually(t, "seated", func() bool { return n.chain.Table(4).Seated() == 1 })
	other.auth(a)
	other.write(msg{"t": "sub", "table": 4})
	if other.wait("table", 3*time.Second) == nil {
		t.Fatal("seated player locked out")
	}
	if _, _, body := get(t, url+"/api/table/4"); !strings.Contains(body, `"hand":null`) || !strings.Contains(body, room.Pub.String()) {
		t.Fatal(body)
	}
}

// A player without chips, and one who sits out, give up the seat within seconds of the hand.
func TestSeatsAreFreed(t *testing.T) {
	s := newSim(t, 22)
	s.seat(3, 2000*coin, 1, 2)
	var tb *poker.Table
	busted := func() int {
		for i, x := range tb.Seats {
			if x != nil && x.Stack == 0 {
				return i
			}
		}
		return -1
	}
	for tb = s.c.Table(3); busted() < 0; {
		tb = s.until("betting", betting, 3)
		s.act(tb, engine.Raise, tb.Hand.E.LegalActions(tb.Hand.E.ToAct).MaxRaiseTo)
		s.act(s.c.Table(3), engine.Call, 0)
		tb = s.until("complete", phase(engine.PhaseComplete), 3)
	}
	lost := busted()
	loser := s.keyAt(tb, lost)
	s.fails(loser, &types.TopUp{Table: 3, Amount: coin}) // below the minimum buy-in
	end := s.now
	s.until("seat freed", func(t *poker.Table) bool { return t.Seats[lost] == nil }, 3)
	if d := s.now - end; d < 8000 || d > 12_000 {
		t.Fatalf("busted seat freed after %d ms", d)
	}
	s.must(tkey(3), &types.JoinTable{Table: 3, Seat: uint8(lost), BuyIn: 2000 * coin})
	tb = s.until("betting", betting, 3)
	s.must(tkey(3), &types.SetSitOut{Table: 3, Out: true})
	s.step(150)
	if !s.c.Table(3).InHand(lost) {
		t.Fatal("sitting out must not abandon the hand")
	}
	for s.c.Table(3).Hand.Live() {
		if tb = s.c.Table(3); betting(tb) {
			s.passive(tb)
		}
		s.step(150)
	}
	end = s.now
	s.until("sit-out seat freed", func(t *poker.Table) bool { return t.Seats[lost] == nil }, 3)
	if d := s.now - end; d > 7000 || s.escrow(3) != 0 {
		t.Fatalf("sit-out seat freed after %d ms, escrow %d", d, s.escrow(3))
	}
}

// Missing one decision and then acting in the same hand keeps the seat.
func TestActingAfterTimeoutKeepsSeat(t *testing.T) {
	s := newSim(t, 23)
	s.seat(3, 2000*coin, 1, 2)
	tb := s.until("betting", betting, 3)
	s.act(tb, engine.Call, 0) // the button completes; the big blind may check
	s.step(150)
	bb := s.c.Table(3).Hand.E.ToAct
	s.until("timed out", func(t *poker.Table) bool { return t.Seats[bb].SittingOut }, 3)
	tb = s.until("flop", func(t *poker.Table) bool { return betting(t) && t.Hand.E.ToAct == bb }, 3)
	s.act(tb, engine.Check, 0)
	s.step(150)
	if x := s.c.Table(3).Seats[bb]; x.SittingOut || x.AutoOut || x.Away {
		t.Fatal("still sitting out after acting")
	}
}

func TestOldChainIsRefused(t *testing.T) {
	dir := t.TempDir()
	g := chain.NewGenesis("old", 1, tkey(1).Pub, tkey(2).Pub, nil)
	g.Rules = 0
	c, err := chain.Open(dir, g)
	if err == nil {
		c.Close()
		t.Fatal("opened a chain with other rules")
	}
	if !strings.Contains(err.Error(), "-data") {
		t.Fatal("unhelpful error:", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "blocks.log")); err == nil {
		t.Fatal("touched the block log")
	}
}
