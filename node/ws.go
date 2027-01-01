package node

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/sandisamp/blockchain-tut/chain"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/poker"
)

const (
	wsReadLimit  = 4096
	wsQueue      = 128 // messages; a client this far behind is dropped
	wsMaxConns   = 2000
	wsMaxPerIP   = 40
	wsPingEvery  = 25 * time.Second
	wsWriteLimit = 10 * time.Second
)

// client is one websocket. Fields below mu belong to the hub's lock.
type client struct {
	send      chan []byte
	cancel    context.CancelFunc
	challenge [32]byte

	table    uint64 // 0 = none
	watch    *crypto.Address
	authed   *crypto.Address
	holeHand uint64 // hand whose hole cards were sent for the subscribed table
}

type hub struct {
	n     *Node
	mu    sync.Mutex
	conns map[*client]bool
	perIP map[string]int
}

func newHub(n *Node) *hub {
	return &hub{n: n, conns: map[*client]bool{}, perIP: map[string]int{}}
}

// push queues without blocking. Call with the hub lock held.
func (c *client) push(b []byte) {
	select {
	case c.send <- b:
	default:
		c.cancel()
	}
}

func enc(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err) // our own plain structs
	}
	return b
}

type msg map[string]any

func errMsg(s string) []byte { return enc(msg{"t": "error", "error": s}) }

// watchers reports whether anyone is subscribed to a table.
func (h *hub) watchers(table uint64) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.conns {
		if c.table == table {
			return true
		}
	}
	return false
}

func (h *hub) tableMsg(id uint64) []byte {
	t := h.n.chain.Table(id)
	if t == nil {
		return errMsg("this table does not exist")
	}
	return enc(msg{"t": "table", "table": h.n.viewTable(t, h.n.chain.Info().Tip.ClockMs)})
}

func (h *hub) accountMsg(a crypto.Address) []byte {
	acc, next, _ := h.n.chain.Account(a)
	return enc(msg{"t": "account", "account": viewAccount(a, acc, next)})
}

// pushHole sends the authenticated owner's cards for the subscribed table's current hand.
func (h *hub) pushHole(c *client, force bool) {
	if h.n.dealer == nil || c.authed == nil || c.table == 0 {
		return
	}
	t := h.n.chain.Table(c.table)
	if t == nil || t.Hand == nil || (!force && t.Hand.No == c.holeHand) {
		return
	}
	c.holeHand = t.Hand.No
	seat, k, cards, ok := h.n.dealer.Hole(t, *c.authed)
	if !ok {
		return
	}
	c.push(enc(msg{"t": "hole", "table": t.ID, "handNo": t.Hand.No, "seat": seat, "cards": []int{int(cards[0].Card), int(cards[1].Card)},
		"salts": []string{hex.EncodeToString(cards[0].Salt[:]), hex.EncodeToString(cards[1].Salt[:])}, "indexes": []int{2 * k, 2*k + 1}}))
}

// onBlock fans out one committed block.
func (h *hub) onBlock(e chain.Event) {
	b := e.Block
	head := enc(msg{"t": "block", "height": b.Height, "hash": b.Hash, "txCount": len(b.Txs), "timestampMs": b.TimestampMs, "clockMs": b.ClockMs})
	tables := map[uint64][]byte{}
	accounts := map[crypto.Address][]byte{}
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.conns {
		c.push(head)
		if c.table != 0 {
			if _, changed := slices.BinarySearch(e.Tables, c.table); changed {
				m, ok := tables[c.table]
				if !ok {
					m = h.tableMsg(c.table)
					tables[c.table] = m
				}
				c.push(m)
				h.pushHole(c, false)
			}
		}
		if c.watch != nil && slices.Contains(e.Accounts, *c.watch) {
			m, ok := accounts[*c.watch]
			if !ok {
				m = h.accountMsg(*c.watch)
				accounts[*c.watch] = m
			}
			c.push(m)
		}
	}
}

func (h *hub) closeAll() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.conns {
		c.cancel()
	}
}

func (h *hub) serve(w http.ResponseWriter, r *http.Request) {
	ip := h.n.clientIP(r)
	h.mu.Lock()
	full := len(h.conns) >= wsMaxConns || h.perIP[ip] >= wsMaxPerIP
	h.mu.Unlock()
	if full {
		httpError(w, http.StatusServiceUnavailable, "too many connections")
		return
	}
	// Any origin may connect: nothing here relies on cookies, private data needs a signature.
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(wsReadLimit)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c := &client{send: make(chan []byte, wsQueue), cancel: cancel}
	rand.Read(c.challenge[:])

	h.mu.Lock()
	h.conns[c] = true
	h.perIP[ip]++
	c.push(enc(msg{"t": "hello", "chainId": h.n.chain.Genesis().ChainID, "challenge": hex.EncodeToString(c.challenge[:])}))
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.conns, c)
		if h.perIP[ip]--; h.perIP[ip] == 0 {
			delete(h.perIP, ip)
		}
		h.mu.Unlock()
	}()

	go func() {
		defer cancel()
		tick := time.NewTicker(wsPingEvery)
		defer tick.Stop()
		for {
			var err error
			select {
			case <-ctx.Done():
				return
			case b := <-c.send:
				wc, stop := context.WithTimeout(ctx, wsWriteLimit)
				err = ws.Write(wc, websocket.MessageText, b)
				stop()
			case <-tick.C:
				pc, stop := context.WithTimeout(ctx, wsWriteLimit)
				err = ws.Ping(pc)
				stop()
			}
			if err != nil {
				return
			}
		}
	}()

	lim := bucket{tokens: 40, last: time.Now()}
	for {
		typ, data, err := ws.Read(ctx)
		if err != nil {
			return
		}
		if typ != websocket.MessageText || !lim.take(time.Now(), 20, 40) {
			ws.Close(websocket.StatusPolicyViolation, "unexpected or too many messages")
			return
		}
		h.handle(c, data)
	}
}

// mayWatch reports whether a client may follow a table: private ones need a seat or the room key.
func (h *hub) mayWatch(c *client, t *poker.Table, proof string) bool {
	if t.Room == nil || (c.authed != nil && t.SeatOf(*c.authed) >= 0) {
		return true
	}
	return h.provesRoom(c, t.ID, t.Room.Key, proof)
}

// provesRoom checks a view proof, made with the room password for this connection.
func (h *hub) provesRoom(c *client, table uint64, key crypto.PubKey, proof string) bool {
	var sig crypto.Sig
	b, err := hex.DecodeString(proof)
	if err != nil || len(b) != len(sig) {
		return false
	}
	copy(sig[:], b)
	return crypto.Verify(key, crypto.RoomViewHash(h.n.chain.Genesis().ChainID, table, c.challenge), sig)
}

func (h *hub) handle(c *client, data []byte) {
	var m struct {
		T       string `json:"t"`
		Table   uint64 `json:"table"`
		Address string `json:"address"`
		PubKey  string `json:"pubkey"`
		Sig     string `json:"sig"`
		Room    string `json:"room"`
		After   *int   `json:"after"`
		Before  int    `json:"before"`
	}
	err := json.Unmarshal(data, &m)
	switch { // these read files, so not under the hub lock
	case err == nil && m.T == "rooms":
		h.sendRooms(c)
		return
	case err == nil && m.T == "history":
		h.sendHistory(c, m.Table, m.Room, m.After, m.Before)
		return
	}
	// Snapshots are read and queued under the hub lock, so they cannot overtake or trail the
	// updates that onBlock sends.
	h.mu.Lock()
	defer h.mu.Unlock()
	if err != nil {
		c.push(errMsg("invalid message"))
		return
	}
	switch m.T {
	case "sub":
		t := h.n.chain.Table(m.Table)
		if t == nil {
			c.push(errMsg("this table does not exist"))
			return
		}
		if !h.mayWatch(c, t, m.Room) {
			c.table = 0
			c.push(enc(msg{"t": "locked", "table": t.ID}))
			return
		}
		c.table = m.Table
		c.push(h.tableMsg(m.Table))
		h.pushHole(c, true)
	case "unsub":
		c.table = 0
	case "watch":
		a, err := crypto.ParseAddress(m.Address)
		if err != nil {
			c.push(errMsg("invalid address"))
			return
		}
		c.watch = &a
		c.push(h.accountMsg(a))
	case "auth":
		var pub crypto.PubKey
		var sig crypto.Sig
		if pub.UnmarshalText([]byte(m.PubKey)) != nil || len(m.Sig) != 128 {
			c.push(errMsg("invalid auth message"))
			return
		}
		sb, err := hex.DecodeString(m.Sig)
		copy(sig[:], sb)
		if err != nil || !crypto.Verify(pub, crypto.AuthHash(h.n.chain.Genesis().ChainID, c.challenge), sig) {
			c.push(errMsg("authentication failed"))
			return
		}
		a := pub.Address()
		c.authed = &a
		c.push(enc(msg{"t": "authed", "address": a.String()}))
		h.pushHole(c, true)
	default:
		c.push(errMsg("unknown message type"))
	}
}
