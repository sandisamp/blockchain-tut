package node

import (
	"errors"
	"net"
	"sync"
	"time"

	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/types"
)

// Rules the chain cannot enforce because blocks carry no network addresses.

type joinedFrom struct {
	ip string
	at time.Time
}

// joinGuard remembers from which address each player sat down at a public table.
type joinGuard struct {
	mu   sync.Mutex
	seen map[uint64]map[crypto.Address]joinedFrom
}

const joinPending = 10 * time.Second // a join may not be in a block yet

func loopback(ip string) bool { p := net.ParseIP(ip); return p != nil && p.IsLoopback() }

// submitFrom is Submit for a transaction that came from a client. At public tables it allows
// one player per IP address, because one person with two hands sees four hole cards. Private
// rooms are for people who know each other, and this computer itself is for trying things out.
func (n *Node) submitFrom(tx *types.Tx, ip string) error {
	if loopback(ip) {
		return n.Submit(tx)
	}
	switch p := tx.Payload.(type) {
	case *types.Faucet:
		if !n.faucets.allow(ip) {
			return errors.New("too many accounts collected starting chips from your network, try again later")
		}
	case *types.JoinTable:
		t := n.chain.Table(p.Table)
		if t == nil || t.Room != nil {
			break
		}
		g := &n.joins
		g.mu.Lock()
		defer g.mu.Unlock()
		for id := range g.seen {
			if n.chain.Table(id) == nil {
				delete(g.seen, id)
			}
		}
		at := g.seen[t.ID]
		if at == nil {
			at = map[crypto.Address]joinedFrom{}
			g.seen[t.ID] = at
		}
		for a, j := range at {
			if t.SeatOf(a) < 0 && time.Since(j.at) > joinPending {
				delete(at, a)
			} else if a != tx.From && j.ip == ip {
				return errors.New("another player from your network is at this table; pick another one or open a private room")
			}
		}
		err := n.Submit(tx)
		if err == nil {
			at[tx.From] = joinedFrom{ip, time.Now()}
		}
		return err
	}
	return n.Submit(tx)
}
