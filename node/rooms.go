package node

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sync"

	"github.com/sandisamp/blockchain-tut/chain"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/poker"
)

// Every private game has its own history file, data/rooms/<chain>-<table>.jsonl: a header line,
// then one line per block that changed the table. It outlives the table. The chain is replayed at
// start-up and reproduces every event, so lines missing from a file are simply written again.

const roomPage = 100 << 10 // bytes of history per answer

type roomHeader struct {
	ID         uint64   `json:"id"`
	Name       string   `json:"name"`
	SmallBlind amount   `json:"smallBlind"`
	BigBlind   amount   `json:"bigBlind"`
	MaxSeats   int      `json:"maxSeats"`
	Creator    string   `json:"creator"`
	Room       roomView `json:"room"`
	StartedMs  uint64   `json:"startedMs"`
}

type roomPlayer struct {
	Seat    int    `json:"seat"`
	Address string `json:"address"`
	Name    string `json:"name"`
	Stack   amount `json:"stack"`
}

type roomEvent struct {
	Kind    string       `json:"kind"`
	Hand    uint64       `json:"hand,omitempty"`
	Seat    int          `json:"seat"`
	Address string       `json:"address,omitempty"`
	Name    string       `json:"name,omitempty"`
	Amount  amount       `json:"amount"`
	Text    string       `json:"text,omitempty"`
	Cards   []int        `json:"cards,omitempty"`
	AllIn   bool         `json:"allIn,omitempty"`
	Players []roomPlayer `json:"players,omitempty"`
}

type roomLine struct {
	Height uint64      `json:"height"`
	TimeMs uint64      `json:"timeMs"`
	Events []roomEvent `json:"events"`
}

type room struct {
	roomHeader
	key     crypto.PubKey
	path    string
	ends    []int64 // end offset of the header and of each line after it
	pending [][]byte
	last    uint64 // height of the last line, written or pending
	lastMs  uint64
	hands   uint64
	members map[string]bool // addresses of the creator and everyone who ever sat down
}

type rooms struct {
	mu   sync.Mutex
	dir  string
	pre  string
	byID map[uint64]*room
}

func openRooms(dataDir string, genesis crypto.Hash) (*rooms, error) {
	rs := &rooms{dir: filepath.Join(dataDir, "rooms"), pre: genesis.String()[:12] + "-", byID: map[uint64]*room{}}
	if err := os.MkdirAll(rs.dir, 0o700); err != nil {
		return nil, err
	}
	paths, err := filepath.Glob(filepath.Join(rs.dir, rs.pre+"*.jsonl"))
	if err != nil {
		return nil, err
	}
	for _, p := range paths {
		if err := rs.load(p); err != nil {
			return nil, fmt.Errorf("room history: %w", err)
		}
	}
	return rs, nil
}

func (rs *rooms) path(id uint64) string {
	return filepath.Join(rs.dir, fmt.Sprintf("%s%d.jsonl", rs.pre, id))
}

// load indexes a file up to its first incomplete or damaged line; the replay rewrites the rest.
func (rs *rooms) load(path string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var r *room
	for off := 0; ; {
		n := bytes.IndexByte(data[off:], '\n')
		if n < 0 {
			break
		}
		raw := data[off : off+n]
		if r == nil {
			var h roomHeader
			if json.Unmarshal(raw, &h) != nil || rs.path(h.ID) != path {
				break
			}
			if r = newRoom(h, path); r == nil {
				break
			}
		} else {
			var l roomLine
			if json.Unmarshal(raw, &l) != nil || l.Height <= r.last {
				break
			}
			r.note(&l)
		}
		off += n + 1
		r.ends = append(r.ends, int64(off))
	}
	if r != nil {
		rs.byID[r.ID] = r
	}
	return nil
}

func newRoom(h roomHeader, path string) *room {
	r := &room{roomHeader: h, path: path, lastMs: h.StartedMs, members: map[string]bool{h.Creator: true}}
	if r.key.UnmarshalText([]byte(h.Room.Key)) != nil {
		return nil
	}
	return r
}

func (r *room) note(l *roomLine) {
	r.last, r.lastMs = l.Height, l.TimeMs
	for _, e := range l.Events {
		switch e.Kind {
		case "join":
			r.members[e.Address] = true
		case "hand":
			r.hands++
		}
	}
}

// record is called by the chain, in block order, also while it replays its log.
func (rs *rooms) record(j chain.Journal) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	t := j.Table
	r := rs.byID[t.ID]
	if r == nil {
		r = newRoom(roomHeader{t.ID, t.Name, amount(t.SmallBlind), amount(t.BigBlind), len(t.Seats), t.Creator.String(),
			roomView{t.Room.Key.String(), hex.EncodeToString(t.Room.Salt[:])}, j.TimestampMs}, rs.path(t.ID))
		rs.byID[t.ID] = r
		r.pending = append(r.pending, append(enc(r.roomHeader), '\n'))
	}
	if j.Height > r.last {
		l := roomLine{j.Height, j.TimestampMs, make([]roomEvent, len(j.Events))}
		for i, e := range j.Events {
			l.Events[i] = viewRoomEvent(e, j.Names)
		}
		r.note(&l)
		r.pending = append(r.pending, append(enc(l), '\n'))
	}
	if err := r.flush(); err != nil { // kept in memory and tried again with the next event
		log.Printf("history of room %d: %v", r.ID, err)
	}
}

func viewRoomEvent(e poker.Event, names map[crypto.Address]string) roomEvent {
	v := roomEvent{Kind: e.Kind, Hand: e.Hand, Seat: e.Seat, Amount: amount(e.Amount), Text: e.Text, Cards: ints(e.Cards), AllIn: e.AllIn}
	if !e.Addr.IsZero() {
		v.Address, v.Name = e.Addr.String(), names[e.Addr]
	}
	for _, p := range e.Players {
		v.Players = append(v.Players, roomPlayer{p.Seat, p.Addr.String(), names[p.Addr], amount(p.Stack)})
	}
	return v
}

func (r *room) flush() error {
	if len(r.pending) == 0 {
		return nil
	}
	f, err := os.OpenFile(r.path, os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	var end int64
	if len(r.ends) > 0 {
		end = r.ends[len(r.ends)-1]
	}
	if err := f.Truncate(end); err != nil { // whatever a crash left behind
		return err
	}
	for len(r.pending) > 0 {
		b := r.pending[0]
		if _, err := f.WriteAt(b, end); err != nil {
			return err
		}
		end += int64(len(b))
		r.ends = append(r.ends, end)
		r.pending = r.pending[1:]
	}
	return nil
}

// page returns whole lines [from, to) as raw JSON. With after set it reads forward from that
// line, otherwise backward from before (0 = the end).
func (rs *rooms) page(id uint64, after *int, before int) (from, total int, lines []json.RawMessage, err error) {
	rs.mu.Lock()
	r := rs.byID[id]
	if r == nil || len(r.ends) == 0 {
		rs.mu.Unlock()
		return 0, 0, nil, os.ErrNotExist
	}
	path, ends := r.path, r.ends // only ever appended to
	rs.mu.Unlock()
	total = len(ends) - 1
	to := total
	if after != nil {
		from = min(max(*after, 0), total)
		for to = from; to < total && (to == from || ends[to+1]-ends[from] <= roomPage); to++ {
		}
	} else {
		if before > 0 {
			to = min(before, total)
		}
		for from = to; from > 0 && (from == to || ends[to]-ends[from-1] <= roomPage); from-- {
		}
	}
	lines = []json.RawMessage{}
	if from == to {
		return
	}
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	buf := make([]byte, ends[to]-ends[from])
	if _, err = io.ReadFull(io.NewSectionReader(f, ends[from], int64(len(buf))), buf); err != nil {
		return
	}
	for i := from; i < to; i++ {
		lines = append(lines, json.RawMessage(buf[ends[i]-ends[from]:ends[i+1]-ends[from]-1]))
	}
	return
}

type roomSummary struct {
	roomHeader
	Hands  uint64 `json:"hands"`
	LastMs uint64 `json:"lastMs"`
	Open   bool   `json:"open"`
}

// of lists the private games an address created or played in, latest first.
func (rs *rooms) of(a crypto.Address) []roomSummary {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	out := []roomSummary{}
	for _, r := range rs.byID {
		if r.members[a.String()] {
			out = append(out, roomSummary{r.roomHeader, r.hands, r.lastMs, false})
		}
	}
	slices.SortFunc(out, func(a, b roomSummary) int { return int(b.ID) - int(a.ID) })
	return out[:min(len(out), 200)]
}

// access returns a room's key and whether an address took part in the game.
func (rs *rooms) access(id uint64, a *crypto.Address) (key crypto.PubKey, member, ok bool) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r := rs.byID[id]
	if r == nil {
		return key, false, false
	}
	return r.key, a != nil && r.members[a.String()], true
}

// sendRooms answers "rooms". Private games are listed only to those who took part.
func (h *hub) sendRooms(c *client) {
	h.mu.Lock()
	a := c.authed
	h.mu.Unlock()
	list := []roomSummary{}
	if a != nil {
		list = h.n.rooms.of(*a)
		for i := range list {
			list[i].Open = h.n.chain.Table(list[i].ID) != nil
		}
	}
	b := enc(msg{"t": "rooms", "rooms": list})
	h.mu.Lock()
	defer h.mu.Unlock()
	c.push(b)
}

// sendHistory answers "history" for those who took part or can prove the room password.
func (h *hub) sendHistory(c *client, id uint64, proof string, after *int, before int) {
	h.mu.Lock()
	a := c.authed
	h.mu.Unlock()
	var b []byte
	key, member, ok := h.n.rooms.access(id, a)
	if !ok || !(member || h.provesRoom(c, id, key, proof)) {
		b = enc(msg{"t": "history", "table": id, "denied": true}) // does not say whether the room exists
	} else if from, total, lines, err := h.n.rooms.page(id, after, before); err != nil {
		log.Printf("history of room %d: %v", id, err)
		b = errMsg("cannot read this history")
	} else {
		b = enc(msg{"t": "history", "table": id, "from": from, "total": total, "lines": lines})
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	c.push(b)
}
