package node

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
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
	claimNode(t, n)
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
	// The history opens with the password, or to someone who took part; to nobody else.
	history := func(c *wsConn, proof string) map[string]any {
		c.write(msg{"t": "history", "table": 4, "room": proof})
		return c.wait("history", 3*time.Second)
	}
	stranger := dial(t, url)
	stranger.auth(tkey(9))
	for _, proof := range []string{"", view(c, room), view(stranger, tkey(78))} {
		if m := history(stranger, proof); m == nil || m["denied"] != true || m["lines"] != nil {
			t.Fatal("history leaked", m)
		}
	}
	if m := history(stranger, view(stranger, room)); m["total"] != 2.0 {
		t.Fatal("password does not open the history", m)
	}
	if m := history(other, ""); m["total"] != 2.0 { // opened, sat down
		t.Fatal("player cannot see the history", m)
	}
	for c, want := range map[*wsConn]int{other: 1, stranger: 0} {
		c.write(msg{"t": "rooms"})
		if m := c.wait("rooms", 3*time.Second); m == nil || len(m["rooms"].([]any)) != want {
			t.Fatal("wrong list of private games", m)
		}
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

// Every chip that moves in a private game can be followed in its history, and the history file
// comes back exactly after damage, because it is derived from the chain.
func TestPrivateRoomHistory(t *testing.T) {
	s := newSim(t, 31)
	room := tkey(77)
	s.must(tkey(1), &types.SetName{Name: "Host"})
	s.must(tkey(1), roomTable(room))
	s.step(150)
	join := func(k byte) {
		p := room.Sign(crypto.RoomJoinHash("sim", 4, tkey(k).Addr))
		s.must(tkey(k), &types.JoinTable{Table: 4, Seat: types.AnySeat, BuyIn: max(100*coin, s.c.Table(4).ReturnMin(tkey(k).Addr, s.c.ClockAt(s.now))), Proof: &p})
	}
	for k := byte(1); k <= 3; k++ {
		join(k)
	}
	s.step(150)
	for n := 0; s.c.Table(4).HandNo < 25; n++ {
		tb := s.c.Table(4)
		if n > 20_000 {
			t.Fatal("the game got stuck at hand", tb.HandNo)
		}
		if !betting(tb) {
			for k := byte(1); k <= 3 && tb.Seated() < 2; k++ {
				if tb.SeatOf(tkey(k).Addr) < 0 {
					join(k)
					break
				}
			}
			s.step(150)
			continue
		}
		switch l := tb.Hand.E.LegalActions(tb.Hand.E.ToAct); {
		case s.rng.IntN(25) == 0:
			for range 4 { // times out; the chain clock counts at most 5 s per block
				s.step(4000)
			}
		case l.CanRaise && s.rng.IntN(4) == 0:
			s.act(tb, engine.Raise, l.MaxRaiseTo)
		case s.rng.IntN(6) == 0:
			s.act(tb, engine.Fold, 0)
		default:
			s.passive(tb)
		}
	}
	s.dealing = false
	s.step(100)
	read := func() (all []roomLine) {
		for after := 0; ; {
			from, total, raw, err := s.rooms.page(4, &after, 0)
			if err != nil || from != after {
				t.Fatal(from, err)
			}
			for _, b := range raw {
				var l roomLine
				if err := json.Unmarshal(b, &l); err != nil {
					t.Fatal(err)
				}
				all = append(all, l)
			}
			if after += len(raw); after == total {
				return
			}
		}
	}
	stacks, kinds := map[string]amount{}, map[string]int{}
	inHand := map[string]amount{}
	for _, l := range read() {
		for _, e := range l.Events {
			kinds[e.Kind]++
			switch e.Kind {
			case "join":
				stacks[e.Address] = e.Amount
			case "leave":
				if stacks[e.Address] != e.Amount {
					t.Fatalf("%s left with %d, history says %d", e.Address, e.Amount, stacks[e.Address])
				}
				delete(stacks, e.Address)
			case "hand", "end":
				var sum amount
				for _, p := range e.Players {
					if e.Kind == "hand" && stacks[p.Address] != p.Stack {
						t.Fatalf("hand %d starts with other stacks", e.Hand)
					}
					stacks[p.Address] = p.Stack
					sum += p.Stack
				}
				if e.Kind == "end" && sum != inHand["sum"] {
					t.Fatalf("hand %d does not add up", e.Hand)
				}
				inHand["sum"] = sum
			case "fold", "check", "call", "bet", "raise", "sb", "bb", "board", "show", "win":
				if e.Hand == 0 || (e.Kind != "board" && e.Address == "") {
					t.Fatalf("incomplete event %+v", e)
				}
			}
		}
	}
	tb := s.c.Table(4)
	if kinds["hand"] != int(tb.HandNo) || kinds["open"] != 1 || kinds["win"] == 0 || kinds["show"] == 0 || kinds["timeout"] == 0 || kinds["raise"]+kinds["bet"] == 0 {
		t.Fatal(tb.HandNo, kinds)
	}
	for _, st := range tb.Seats {
		if st != nil && !tb.Hand.Live() && stacks[st.Addr.String()] != amount(st.Stack) {
			t.Fatal("final stacks differ")
		}
	}
	if of := s.rooms.of(tkey(2).Addr); len(of) != 1 || of[0].Hands != tb.HandNo || of[0].Name != "Back Room" {
		t.Fatalf("%+v", of)
	}
	if len(s.rooms.of(tkey(6).Addr)) != 0 {
		t.Fatal("listed for an outsider")
	}
	if ents, _ := os.ReadDir(filepath.Join(s.dir, "rooms")); len(ents) != 1 {
		t.Fatal("public tables must not have a history file", ents)
	}

	path := s.rooms.path(4)
	want, err := os.ReadFile(path)
	if err != nil || !strings.Contains(string(want), `"name":"Host"`) {
		t.Fatal(err)
	}
	for what, damage := range map[string]func() error{
		"nothing": func() error { return nil },
		"deleted": func() error { return os.Remove(path) },
		"cut":     func() error { return os.Truncate(path, int64(len(want)*2/3)) },
		"zeros": func() error {
			return os.WriteFile(path, append(want[:len(want)/2:len(want)/2], make([]byte, 500)...), 0o600)
		},
		"no start": func() error { return os.WriteFile(path, []byte("garbage\n"), 0o600) },
	} {
		s.c.Close()
		if err := damage(); err != nil {
			t.Fatal(err)
		}
		s.open(4)
		if got, err := os.ReadFile(path); err != nil || !bytes.Equal(got, want) {
			t.Fatalf("%s: history was not restored (%d of %d bytes, %v)", what, len(got), len(want), err)
		}
	}
	// Paging backwards meets paging forwards.
	n := len(read())
	for before := 0; ; {
		from, total, raw, err := s.rooms.page(4, nil, before)
		if err != nil || total != n || len(raw) == 0 {
			t.Fatal(from, total, err)
		}
		if n2 := len(raw); before == 0 && from+n2 != n || before > 0 && from+n2 != before {
			t.Fatal("gap between pages")
		}
		if before = from; from == 0 {
			break
		}
	}
}
