package node

import (
	"fmt"
	"log"
	"math/rand/v2"
	"slices"

	"github.com/sandisamp/blockchain-tut/bot"
	"github.com/sandisamp/blockchain-tut/chain"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/engine"
	"github.com/sandisamp/blockchain-tut/poker"
	"github.com/sandisamp/blockchain-tut/types"
)

// Personas are the built-in opponents. All are funded when the owner claims the game, so -bots can change later.
var personas = []struct {
	name  string
	style bot.Style
}{
	{"Marlowe", bot.Style{Tight: 75, Aggression: 55, Bluff: 20}},
	{"Vesper", bot.Style{Tight: 60, Aggression: 75, Bluff: 40}},
	{"Doc_Halloran", bot.Style{Tight: 88, Aggression: 40, Bluff: 10}},
	{"Lucky_Nadia", bot.Style{Tight: 35, Aggression: 60, Bluff: 45}},
	{"Sable", bot.Style{Tight: 70, Aggression: 80, Bluff: 30}},
	{"Old_Kasimir", bot.Style{Tight: 95, Aggression: 35, Bluff: 5}},
	{"Tex_Moreau", bot.Style{Tight: 45, Aggression: 70, Bluff: 35}},
	{"Ingrid_V", bot.Style{Tight: 80, Aggression: 65, Bluff: 25}},
	{"Bishop", bot.Style{Tight: 65, Aggression: 45, Bluff: 15}},
	{"Mirabelle", bot.Style{Tight: 50, Aggression: 50, Bluff: 30}},
}

const (
	MaxBots     = 10
	botBankroll = 500_000 * chain.Coin
)

type botPlayer struct {
	key   *crypto.Key
	name  string
	style bot.Style
}

type botJob struct {
	hand  uint64
	seq   uint32
	dueMs uint64
}

type botSeat struct {
	bot   int
	table uint64
}

// Bots plays ordinary accounts through ordinary signed transactions. Hole cards come from
// Dealer.Hole for the bot's own address, exactly what the owner of that key would receive.
type Bots struct {
	all    []botPlayer
	n      int  // active
	funded bool // the owner exists and has paid the bots
	c      *chain.Chain
	d      *Dealer
	rng    *rand.Rand
	acts   map[botSeat]botJob
	idle   map[botSeat]uint64 // earliest time of the next non-action transaction
	perTab map[uint64]uint64  // same per table, so bots arrive one by one
	think  func(*rand.Rand) uint64
}

// botKeys derives every persona's key from one secret.
func botKeys(secret [32]byte) []botPlayer {
	out := make([]botPlayer, len(personas))
	for i, p := range personas {
		out[i] = botPlayer{crypto.KeyFromSeed(crypto.Sum(crypto.DomainBotKey, secret[:], []byte{byte(i)})), p.name, p.style}
	}
	return out
}

func botAccounts(all []botPlayer) []chain.GenesisAccount {
	var out []chain.GenesisAccount
	for _, b := range all {
		out = append(out, chain.GenesisAccount{Address: b.key.Addr, Name: b.name, Amount: botBankroll, Bot: true})
	}
	return out
}

func newBots(c *chain.Chain, d *Dealer, all []botPlayer, n int, rng *rand.Rand) *Bots {
	return &Bots{all: all, n: min(n, len(all)), c: c, d: d, rng: rng, acts: map[botSeat]botJob{}, idle: map[botSeat]uint64{},
		perTab: map[uint64]uint64{}, think: func(r *rand.Rand) uint64 {
			ms := 800 + r.Uint64N(1400)
			if r.IntN(4) == 0 { // a tougher decision now and then
				ms += r.Uint64N(1800)
			}
			return ms
		}}
}

// roster assigns bots to the permanent tables: one waits at each heads-up table, three (four
// once there are plenty of bots) play at each larger one. A bot may play several tables.
func (b *Bots) roster(tables []*poker.Table) map[uint64][]int {
	out := map[uint64][]int{}
	next := 0
	per := 3
	if b.n >= 9 {
		per = 4
	}
	for _, t := range tables {
		if !t.Permanent || b.n == 0 {
			continue
		}
		want := per
		if len(t.Seats) == 2 {
			want = 1
		}
		want = min(want, b.n)
		for i := 0; i < want; i++ {
			out[t.ID] = append(out[t.ID], next%b.n)
			next++
		}
	}
	return out
}

// Step runs from one goroutine, which also keeps each bot's nonces in order.
func (b *Bots) Step(nowMs uint64) {
	if !b.funded {
		if b.funded = !b.c.Info().Globals.Owner.IsZero(); !b.funded {
			return
		}
	}
	tables := b.c.Tables()
	roster := b.roster(tables)
	for _, t := range tables {
		if t.Permanent {
			b.manage(t, roster[t.ID], nowMs)
		}
		for i := range b.all { // also bots left over from a run with more of them
			if seat := t.SeatOf(b.all[i].key.Addr); seat >= 0 {
				b.play(t, i, seat, nowMs)
			}
		}
	}
}

func (b *Bots) isBot(a crypto.Address) bool {
	return slices.ContainsFunc(b.all, func(p botPlayer) bool { return p.key.Addr == a })
}

func (b *Bots) submit(i int, p types.Payload, nowMs uint64) bool {
	_, err := b.c.SubmitWith(b.all[i].key, p, nowMs)
	if err != nil {
		log.Printf("bot %s: %s: %v", b.all[i].name, p.Type(), err)
	}
	return err == nil
}

// manage brings the number of bots at a table to its target, always keeping seats for humans.
func (b *Bots) manage(t *poker.Table, roster []int, nowMs uint64) {
	if nowMs < b.perTab[t.ID] {
		return
	}
	humans := 0
	var seated []int
	for _, s := range t.Seats {
		if s == nil {
			continue
		}
		if i := slices.IndexFunc(b.all, func(p botPlayer) bool { return p.key.Addr == s.Addr }); i < 0 {
			humans++
		} else if !s.Leaving {
			seated = append(seated, i)
		}
	}
	want := min(len(roster), max(0, len(t.Seats)-2-humans))
	if len(t.Seats) == 2 {
		want = 0
		if humans < 2 {
			want = min(len(roster), 1)
		}
	}
	switch {
	case len(seated) > want:
		if t.Hand.Live() {
			return // go between hands rather than fold mid-hand
		}
		b.perTab[t.ID] = nowMs + 1000
		out := seated[len(seated)-1]
		for _, i := range seated { // prefer sending away bots that are not on the roster
			if !slices.Contains(roster, i) {
				out = i
			}
		}
		b.submit(out, &types.LeaveTable{Table: t.ID}, nowMs)
	case len(seated) < want && t.Seated() < len(t.Seats):
		for _, i := range roster {
			at := botSeat{i, t.ID}
			if t.SeatOf(b.all[i].key.Addr) >= 0 || nowMs < b.idle[at] {
				continue
			}
			acc, _, _ := b.c.Account(b.all[i].key.Addr)
			buy := min(t.BigBlind*(70+b.rng.Uint64N(100)), t.MaxBuyIn, acc.Balance/chain.Coin*chain.Coin)
			need := max(t.MinBuyIn, t.ReturnMin(b.all[i].key.Addr, b.c.ClockAt(nowMs)))
			buy = min(max(buy, need), acc.Balance)
			if buy < need {
				b.idle[at] = nowMs + 15_000
				if acc.Balance+acc.Escrow < chain.FaucetMaxHolding {
					b.submit(i, &types.Faucet{}, nowMs)
				}
				continue
			}
			b.perTab[t.ID] = nowMs + 700 + b.rng.Uint64N(1800)
			b.submit(i, &types.JoinTable{Table: t.ID, Seat: b.randomSeat(t), BuyIn: buy}, nowMs)
			return
		}
	}
}

func (b *Bots) randomSeat(t *poker.Table) uint8 {
	var free []int
	for i, s := range t.Seats {
		if s == nil {
			free = append(free, i)
		}
	}
	return uint8(free[b.rng.IntN(len(free))])
}

func (b *Bots) play(t *poker.Table, i, seat int, nowMs uint64) {
	at := botSeat{i, t.ID}
	s, h := t.Seats[seat], t.Hand
	if t.InHand(seat) {
		if h.E.Phase != engine.PhaseBetting || h.E.ToAct != seat {
			return
		}
		j, ok := b.acts[at]
		if !ok || j.hand != h.No || j.seq != h.Seq {
			b.acts[at] = botJob{h.No, h.Seq, nowMs + b.think(b.rng)}
			return
		}
		if nowMs < j.dueMs {
			return
		}
		j.dueMs = nowMs + 500
		b.acts[at] = j
		a := b.decide(t, i, seat)
		act := func(a engine.Action) bool {
			return b.submit(i, &types.Action{Table: t.ID, Hand: h.No, Seq: h.Seq, Kind: uint8(a.Kind), Amount: a.Amount}, nowMs)
		}
		if !act(a) {
			act(passive(h.E.LegalActions(seat)))
		}
		return
	}
	if s.Leaving || nowMs < b.idle[at] {
		return
	}
	switch {
	case s.Stack > 3*t.MaxBuyIn: // cash out and come back with a normal stack
		b.idle[at] = nowMs + 10_000 + b.rng.Uint64N(10_000)
		b.submit(i, &types.LeaveTable{Table: t.ID}, nowMs)
	case s.Stack < 20*t.BigBlind:
		b.idle[at] = nowMs + 4000 + b.rng.Uint64N(3000)
		acc, _, _ := b.c.Account(s.Addr)
		amt := min(t.BigBlind*(80+b.rng.Uint64N(60)), acc.Balance/chain.Coin*chain.Coin)
		switch {
		case amt > 0 && s.Stack+amt >= t.MinBuyIn:
			b.submit(i, &types.TopUp{Table: t.ID, Amount: amt}, nowMs)
		case s.Stack > 0: // play on with the short stack
			if s.SittingOut {
				b.submit(i, &types.SetSitOut{Table: t.ID}, nowMs)
			}
		case acc.Balance+acc.Escrow < chain.FaucetMaxHolding:
			b.submit(i, &types.Faucet{}, nowMs)
		default:
			b.submit(i, &types.LeaveTable{Table: t.ID}, nowMs)
		}
	case s.SittingOut:
		b.idle[at] = nowMs + 3000
		b.submit(i, &types.SetSitOut{Table: t.ID}, nowMs)
	}
}

func passive(l engine.Legal) engine.Action {
	if l.CanCheck {
		return engine.Action{Kind: engine.Check}
	}
	return engine.Action{Kind: engine.Fold}
}

func (b *Bots) decide(t *poker.Table, i, seat int) (a engine.Action) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("bot %s: decide: %v", b.all[i].name, r)
			a = passive(t.Hand.E.LegalActions(seat))
		}
	}()
	_, _, cards, ok := b.d.Hole(t, b.all[i].key.Addr)
	if !ok {
		panic(fmt.Sprintf("no hole cards at table %d", t.ID))
	}
	hand := t.Clone().Hand.E // committed state must never be modified
	return bot.Decide(bot.View{Hand: hand, Seat: seat, Hole: [2]engine.Card{engine.Card(cards[0].Card), engine.Card(cards[1].Card)}},
		b.all[i].style, b.rng)
}
