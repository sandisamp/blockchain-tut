// Command smoke plays real hands against a running node over its public API and checks what
// it sees: hole cards against on-chain commitments, chip conservation and final balances.
// It exits non-zero on the first problem.
package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/types"
)

const coin = 1_000_000

type amt uint64

func (a *amt) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err != nil {
		return fmt.Errorf("amounts must be decimal strings: %w", err)
	}
	v, err := strconv.ParseUint(s, 10, 64)
	*a = amt(v)
	return err
}

type account struct {
	Address, Name    string
	Balance, Escrow  amt
	Nonce, NextNonce uint64
}

type table struct {
	ID       uint64
	Name     string
	MinBuyIn amt
	BigBlind amt
	Seats    []*struct {
		Seat       int
		Address    string
		Stack      amt
		SittingOut bool
	}
	Hand *hand
}

type hand struct {
	HandNo  uint64
	Seq     uint32
	Phase   string
	Board   []int
	ToAct   int
	Voided  bool
	Players []struct {
		Seat             int
		Stack, Committed amt
		Folded           bool
	}
	Pots  []struct{ Amount amt }
	Legal *struct {
		CanCheck               bool
		CallAmount             amt
		CanRaise               bool
		MinRaiseTo, MaxRaiseTo amt
	}
	Shown       map[string][2]int
	Commitments []string
}

type message struct {
	T         string
	Challenge string
	ChainID   string
	Address   string
	Error     string
	Table     json.RawMessage
	HandNo    uint64
	Seat      int
	Cards     [2]uint8
	Salts     [2]string
	Indexes   [2]uint8
}

var base string

func call(method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, _ := json.Marshal(in)
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, base+path, body)
	if err != nil {
		return err
	}
	resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	if resp.StatusCode != 200 {
		return fmt.Errorf("%s %s: %s %s", method, path, resp.Status, strings.TrimSpace(string(b)))
	}
	return json.Unmarshal(b, out)
}

type player struct {
	key   *crypto.Key
	chain string
	name  string
	rng   *rand.Rand

	handsDone, showdowns int
	voided               int
}

func (p *player) account() (a account, err error) {
	err = call("GET", "/api/account/"+p.key.Addr.String(), nil, &a)
	return
}

// send submits a transaction without waiting for its block.
func (p *player) send(pl types.Payload) (string, error) {
	a, err := p.account()
	if err != nil {
		return "", err
	}
	tx := types.NewTx(p.key, p.chain, a.NextNonce, pl)
	var out struct{ Hash string }
	if err := call("POST", "/api/tx", map[string]string{"raw": hex.EncodeToString(tx.Raw)}, &out); err != nil {
		return "", fmt.Errorf("%s: %s: %w", p.name, pl.Type(), err)
	}
	if out.Hash != tx.Hash.String() {
		return "", errors.New("node returned a different transaction hash")
	}
	return out.Hash, nil
}

// do submits and waits until the transaction is in a block.
func (p *player) do(pl types.Payload) error {
	h, err := p.send(pl)
	if err != nil {
		return err
	}
	for end := time.Now().Add(8 * time.Second); time.Now().Before(end); time.Sleep(40 * time.Millisecond) {
		if call("GET", "/api/tx/"+h, nil, &struct{}{}) == nil {
			return nil
		}
	}
	return fmt.Errorf("%s: %s was not included", p.name, pl.Type())
}

// play acts legally until `hands` hands completed. It returns the first broken expectation.
func (p *player) play(ctx context.Context, id uint64, hands int) error {
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(base, "http")+"/ws", nil)
	if err != nil {
		return err
	}
	defer ws.CloseNow()
	ws.SetReadLimit(1 << 20)
	write := func(v any) error {
		b, _ := json.Marshal(v)
		return ws.Write(ctx, websocket.MessageText, b)
	}
	me, authed, mySeat := p.key.Addr.String(), false, -1
	holes := map[uint64]message{}
	var actedHand uint64
	actedSeq := -1
	for {
		_, b, err := ws.Read(ctx)
		if err != nil {
			return fmt.Errorf("%s: websocket: %w", p.name, err)
		}
		var m message
		if err := json.Unmarshal(b, &m); err != nil {
			return fmt.Errorf("bad message %s: %w", b, err)
		}
		switch m.T {
		case "hello":
			var ch [32]byte
			if n, err := hex.Decode(ch[:], []byte(m.Challenge)); err != nil || n != 32 || m.ChainID != p.chain {
				return errors.New("bad hello")
			}
			sig := p.key.Sign(crypto.AuthHash(p.chain, ch))
			if err := errors.Join(write(map[string]any{"t": "auth", "pubkey": p.key.Pub.String(), "sig": hex.EncodeToString(sig[:])}),
				write(map[string]any{"t": "sub", "table": id})); err != nil {
				return err
			}
		case "authed":
			authed = m.Address == me
		case "error":
			return fmt.Errorf("%s: server error: %s", p.name, m.Error)
		case "hole":
			if !authed || (mySeat >= 0 && m.Seat != mySeat) {
				return fmt.Errorf("%s: got cards for seat %d, mine is %d", p.name, m.Seat, mySeat)
			}
			holes[m.HandNo] = m
		case "table":
			var t table
			if err := json.Unmarshal(m.Table, &t); err != nil {
				return err
			}
			mySeat = -1
			for _, s := range t.Seats {
				if s != nil && s.Address == me {
					mySeat = s.Seat
				}
			}
			h := t.Hand
			if h == nil || mySeat < 0 {
				continue
			}
			if h.Phase == "complete" {
				hole, ok := holes[h.HandNo]
				if !ok {
					continue // not dealt into this one, or already counted
				}
				delete(holes, h.HandNo)
				if h.Voided {
					p.voided++
					continue
				}
				if err := p.check(id, h, hole); err != nil {
					return err
				}
				if p.handsDone++; p.handsDone >= hands {
					return ws.Close(websocket.StatusNormalClosure, "done")
				}
				continue
			}
			if h.Phase != "betting" || h.ToAct != mySeat || (h.HandNo == actedHand && int(h.Seq) <= actedSeq) {
				continue
			}
			if h.Legal == nil {
				return errors.New("no legal actions given for the player to act")
			}
			actedHand, actedSeq = h.HandNo, int(h.Seq)
			a := &types.Action{Table: id, Hand: h.HandNo, Seq: h.Seq}
			r := p.rng.IntN(100)
			switch l := h.Legal; {
			case l.CanRaise && r < 15:
				a.Kind, a.Amount = 3, uint64(l.MinRaiseTo)
			case l.CanRaise && r < 20:
				a.Kind, a.Amount = 3, uint64(l.MaxRaiseTo)
			case l.CanCheck:
				a.Kind = 1
			case r < 30:
				a.Kind = 0
			default:
				a.Kind = 2
			}
			if _, err := p.send(a); err != nil {
				return err
			}
		}
	}
}

// check verifies a finished hand from the player's point of view.
func (p *player) check(id uint64, h *hand, hole message) error {
	k := slices.IndexFunc(h.Players, func(x struct {
		Seat             int
		Stack, Committed amt
		Folded           bool
	}) bool {
		return x.Seat == hole.Seat
	})
	if k < 0 || hole.Indexes != [2]uint8{uint8(2 * k), uint8(2*k + 1)} {
		return errors.New("hole card indexes do not match the seat order")
	}
	if len(h.Commitments) != 2*len(h.Players)+5 {
		return errors.New("wrong number of commitments")
	}
	seen := map[int]bool{}
	for i, c := range hole.Cards {
		var salt [32]byte
		if n, err := hex.Decode(salt[:], []byte(hole.Salts[i])); err != nil || n != 32 {
			return errors.New("bad salt")
		}
		if crypto.CardCommitment(id, h.HandNo, hole.Indexes[i], c, salt).String() != h.Commitments[hole.Indexes[i]] {
			return fmt.Errorf("%s: hand %d: hole card %d does not match its commitment", p.name, h.HandNo, i)
		}
		seen[int(c)] = true
	}
	if s, ok := h.Shown[strconv.Itoa(hole.Seat)]; ok {
		p.showdowns++
		if s != [2]int{int(hole.Cards[0]), int(hole.Cards[1])} {
			return errors.New("showdown shows different hole cards")
		}
	}
	for seat, s := range h.Shown {
		if seat != strconv.Itoa(hole.Seat) {
			for _, c := range s {
				if seen[c] {
					return errors.New("a card was dealt twice")
				}
				seen[c] = true
			}
		}
	}
	for _, c := range h.Board {
		if seen[c] {
			return errors.New("a board card was dealt twice")
		}
		seen[c] = true
	}
	return nil
}

func run() error {
	hands := flag.Int("hands", 4, "hands to play")
	join := flag.Uint64("table", 0, "join this table (0 = create a private one for the two test accounts)")
	flag.StringVar(&base, "url", "http://127.0.0.1:8545", "node URL")
	limit := flag.Duration("timeout", 3*time.Minute, "overall limit")
	flag.Parse()
	base = strings.TrimRight(base, "/")
	ctx, cancel := context.WithTimeout(context.Background(), *limit)
	defer cancel()

	var st struct {
		ChainID                       string
		Height                        uint64
		Supply, GenesisSupply, Minted amt
	}
	if err := call("GET", "/api/status", nil, &st); err != nil {
		return err
	}
	if st.Supply != st.GenesisSupply+st.Minted {
		return errors.New("supply is not genesis + minted")
	}
	var ps []*player
	for i := range 2 {
		p := &player{key: crypto.KeyFromSeed(crypto.NewSeed()), chain: st.ChainID, name: fmt.Sprintf("Smoke_%06x", rand.Uint32N(1<<24)), rng: rand.New(rand.NewPCG(rand.Uint64(), uint64(i)))}
		if err := errors.Join(p.do(&types.Faucet{}), p.do(&types.SetName{Name: p.name})); err != nil {
			return err
		}
		if _, err := p.send(&types.Faucet{}); err == nil {
			return errors.New("a second faucet claim was accepted")
		}
		a, err := p.account()
		if err != nil || a.Balance != 10_000*coin || a.Name != p.name || a.Nonce != 2 {
			return fmt.Errorf("unexpected account after faucet: %+v %v", a, err)
		}
		ps = append(ps, p)
	}
	log.Printf("accounts %s and %s funded", ps[0].name, ps[1].name)
	if _, err := ps[0].send(&types.Transfer{To: ps[1].key.Addr, Amount: 500 * coin}); err == nil {
		return errors.New("starting chips could be sent to another account")
	}

	id := *join
	private := id == 0
	if private {
		name := "Smoke " + ps[0].name
		if err := ps[0].do(&types.CreateTable{Name: name, SmallBlind: 10 * coin, BigBlind: 20 * coin, MaxSeats: 6,
			MinBuyIn: 400 * coin, MaxBuyIn: 4000 * coin, TurnMs: 15000}); err != nil {
			return err
		}
		var ts struct{ Tables []table }
		if err := call("GET", "/api/tables", nil, &ts); err != nil {
			return err
		}
		for _, t := range ts.Tables {
			if t.Name == name {
				id = t.ID
			}
		}
	}
	var t table
	if err := call("GET", fmt.Sprintf("/api/table/%d", id), nil, &t); err != nil {
		return err
	}
	buy := max(uint64(t.MinBuyIn), min(9000*coin, 100*uint64(t.BigBlind)))
	errs := make(chan error, 2)
	for _, p := range ps {
		if err := p.do(&types.JoinTable{Table: id, Seat: types.AnySeat, BuyIn: buy}); err != nil {
			return err
		}
	}
	log.Printf("both seated at table %d with %d p2pCHIP", id, buy/coin)
	for _, p := range ps {
		go func() { errs <- p.play(ctx, id, *hands) }()
	}
	// A player who goes broke stops being dealt in; that ends the session for both.
	busted := make(chan struct{})
	go func() {
		for ctx.Err() == nil {
			var t table
			if call("GET", fmt.Sprintf("/api/table/%d", id), nil, &t) == nil {
				for _, s := range t.Seats {
					if s != nil && s.Stack == 0 && (s.Address == ps[0].key.Addr.String() || s.Address == ps[1].key.Addr.String()) {
						time.Sleep(time.Second) // let both clients read the final state
						close(busted)
						return
					}
				}
			}
			time.Sleep(500 * time.Millisecond)
		}
	}()
wait:
	for range ps {
		select {
		case err := <-errs:
			if err != nil {
				return err
			}
		case <-busted:
			log.Print("a player went broke; ending the session early")
			break wait
		}
	}
	log.Printf("played %d and %d hands, %d and %d shown down", ps[0].handsDone, ps[1].handsDone, ps[0].showdowns, ps[1].showdowns)
	if ps[0].handsDone+ps[1].handsDone == 0 || ps[0].voided+ps[1].voided > 0 {
		return errors.New("hands were voided or none was completed")
	}

	var total amt
	for _, p := range ps {
		if err := p.do(&types.LeaveTable{Table: id}); err != nil {
			return err
		}
	}
	for _, p := range ps {
		var a account
		var err error
		for { // a payout can wait for the end of a running hand
			if a, err = p.account(); err != nil {
				return err
			}
			if a.Escrow == 0 {
				break
			}
			if ctx.Err() != nil {
				return errors.New("payout never arrived")
			}
			time.Sleep(200 * time.Millisecond)
		}
		log.Printf("%s ends with %.2f p2pCHIP", p.name, float64(a.Balance)/coin)
		total += a.Balance
	}
	if private && total != 20_000*coin {
		return fmt.Errorf("chips not conserved: the two accounts hold %d units", total)
	}
	return nil
}

func main() {
	log.SetFlags(log.Ltime)
	if err := run(); err != nil {
		log.Fatal("SMOKE FAILED: ", err)
	}
	log.Print("SMOKE OK")
}
