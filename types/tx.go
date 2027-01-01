// Package types defines transactions and blocks and their canonical encodings.
package types

import (
	"errors"
	"fmt"

	"github.com/sandisamp/blockchain-tut/codec"
	"github.com/sandisamp/blockchain-tut/crypto"
)

type TxType uint8

const (
	TxTransfer    TxType = 1
	TxSetName     TxType = 2
	TxFaucet      TxType = 3
	TxCreateTable TxType = 4
	TxJoinTable   TxType = 5
	TxLeaveTable  TxType = 6
	TxAction      TxType = 7
	TxSetSitOut   TxType = 8
	TxTopUp       TxType = 9
	TxClaimOwner  TxType = 10

	TxDealStart    TxType = 32
	TxDealBoard    TxType = 33
	TxDealShowdown TxType = 34
)

var typeNames = map[TxType]string{
	TxTransfer: "Transfer", TxSetName: "SetName", TxFaucet: "Faucet", TxCreateTable: "CreateTable",
	TxJoinTable: "JoinTable", TxLeaveTable: "LeaveTable", TxAction: "Action", TxSetSitOut: "SetSitOut",
	TxTopUp: "TopUp", TxClaimOwner: "ClaimOwner", TxDealStart: "DealStart", TxDealBoard: "DealBoard", TxDealShowdown: "DealShowdown",
}

func (t TxType) String() string { return typeNames[t] }

// IsDealer reports whether only the genesis dealer key may send this type.
func (t TxType) IsDealer() bool { return t >= TxDealStart && t <= TxDealShowdown }

const (
	MaxChainID    = 64
	MaxPayload    = 1024 // largest legal payload is a 6-handed DealStart (562 bytes)
	MaxTxSize     = 4 + MaxChainID + 32 + 8 + 1 + 4 + MaxPayload + 64
	MaxSeats      = 6
	AnySeat       = 255
	MaxCommitment = 2*MaxSeats + 5
)

// Payload is one of the pointer types below.
type Payload interface {
	Type() TxType
	encode(*codec.Writer)
	decode(*codec.Reader)
}

type Transfer struct {
	To     crypto.Address
	Amount uint64
}
type SetName struct{ Name string }
type Faucet struct{}

// ClaimOwner makes the sender the owner of the game, once per chain. Proof is a signature by
// the genesis claim key over crypto.OwnerClaimHash.
type ClaimOwner struct{ Proof crypto.Sig }

// Room makes a table private. Key is an Ed25519 public key derived from the password and Salt
// in the creator's browser, so the password itself never reaches a node or the chain.
type Room struct {
	Key  crypto.PubKey `json:"key"`
	Salt [16]byte      `json:"salt"`
}
type CreateTable struct {
	Name                 string
	SmallBlind, BigBlind uint64
	MaxSeats             uint8
	MinBuyIn, MaxBuyIn   uint64
	TurnMs               uint32
	Room                 *Room `json:",omitempty"` // nil = public
}
type JoinTable struct {
	Table uint64
	Seat  uint8
	BuyIn uint64
	Proof *crypto.Sig // private tables: room key signature over crypto.RoomJoinHash
}
type LeaveTable struct{ Table uint64 }
type Action struct {
	Table, Hand uint64
	Seq         uint32
	Kind        uint8
	Amount      uint64
}
type SetSitOut struct {
	Table uint64
	Out   bool
}
type TopUp struct{ Table, Amount uint64 }
type DealStart struct {
	Table, Hand uint64
	Commitments []crypto.Hash
}
type CardReveal struct {
	Card uint8
	Salt [32]byte
}
type DealBoard struct {
	Table, Hand uint64
	Cards       []CardReveal
}
type SeatReveal struct {
	Seat  uint8
	Cards [2]CardReveal
}
type DealShowdown struct {
	Table, Hand uint64
	Seats       []SeatReveal
}

func (*Transfer) Type() TxType     { return TxTransfer }
func (*SetName) Type() TxType      { return TxSetName }
func (*Faucet) Type() TxType       { return TxFaucet }
func (*CreateTable) Type() TxType  { return TxCreateTable }
func (*JoinTable) Type() TxType    { return TxJoinTable }
func (*LeaveTable) Type() TxType   { return TxLeaveTable }
func (*Action) Type() TxType       { return TxAction }
func (*SetSitOut) Type() TxType    { return TxSetSitOut }
func (*TopUp) Type() TxType        { return TxTopUp }
func (*ClaimOwner) Type() TxType   { return TxClaimOwner }
func (*DealStart) Type() TxType    { return TxDealStart }
func (*DealBoard) Type() TxType    { return TxDealBoard }
func (*DealShowdown) Type() TxType { return TxDealShowdown }

func (p *Transfer) encode(w *codec.Writer)   { w.Raw(p.To[:]); w.U64(p.Amount) }
func (p *Transfer) decode(r *codec.Reader)   { r.Fixed(p.To[:]); p.Amount = r.U64() }
func (p *SetName) encode(w *codec.Writer)    { w.Str(p.Name) }
func (p *SetName) decode(r *codec.Reader)    { p.Name = r.Str(64) }
func (p *Faucet) encode(*codec.Writer)       {}
func (p *Faucet) decode(*codec.Reader)       {}
func (p *ClaimOwner) encode(w *codec.Writer) { w.Raw(p.Proof[:]) }
func (p *ClaimOwner) decode(r *codec.Reader) { r.Fixed(p.Proof[:]) }
func (p *LeaveTable) encode(w *codec.Writer) { w.U64(p.Table) }
func (p *LeaveTable) decode(r *codec.Reader) { p.Table = r.U64() }
func (p *SetSitOut) encode(w *codec.Writer)  { w.U64(p.Table); w.Bool(p.Out) }
func (p *SetSitOut) decode(r *codec.Reader)  { p.Table = r.U64(); p.Out = r.Bool() }
func (p *TopUp) encode(w *codec.Writer)      { w.U64(p.Table); w.U64(p.Amount) }
func (p *TopUp) decode(r *codec.Reader)      { p.Table = r.U64(); p.Amount = r.U64() }

func (p *JoinTable) encode(w *codec.Writer) {
	w.U64(p.Table)
	w.U8(p.Seat)
	w.U64(p.BuyIn)
	w.Bool(p.Proof != nil)
	if p.Proof != nil {
		w.Raw(p.Proof[:])
	}
}
func (p *JoinTable) decode(r *codec.Reader) {
	p.Table = r.U64()
	p.Seat = r.U8()
	p.BuyIn = r.U64()
	if r.Bool() {
		p.Proof = new(crypto.Sig)
		r.Fixed(p.Proof[:])
	}
}

func (p *CreateTable) encode(w *codec.Writer) {
	w.Str(p.Name)
	w.U64(p.SmallBlind)
	w.U64(p.BigBlind)
	w.U8(p.MaxSeats)
	w.U64(p.MinBuyIn)
	w.U64(p.MaxBuyIn)
	w.U32(p.TurnMs)
	w.Bool(p.Room != nil)
	if p.Room != nil {
		w.Raw(p.Room.Key[:])
		w.Raw(p.Room.Salt[:])
	}
}
func (p *CreateTable) decode(r *codec.Reader) {
	p.Name = r.Str(128)
	p.SmallBlind = r.U64()
	p.BigBlind = r.U64()
	p.MaxSeats = r.U8()
	p.MinBuyIn = r.U64()
	p.MaxBuyIn = r.U64()
	p.TurnMs = r.U32()
	if r.Bool() {
		p.Room = new(Room)
		r.Fixed(p.Room.Key[:])
		r.Fixed(p.Room.Salt[:])
	}
}
func (p *Action) encode(w *codec.Writer) {
	w.U64(p.Table)
	w.U64(p.Hand)
	w.U32(p.Seq)
	w.U8(p.Kind)
	w.U64(p.Amount)
}
func (p *Action) decode(r *codec.Reader) {
	p.Table = r.U64()
	p.Hand = r.U64()
	p.Seq = r.U32()
	p.Kind = r.U8()
	p.Amount = r.U64()
}

func (p *DealStart) encode(w *codec.Writer) {
	w.U64(p.Table)
	w.U64(p.Hand)
	w.U16(uint16(len(p.Commitments)))
	for i := range p.Commitments {
		w.Raw(p.Commitments[i][:])
	}
}
func (p *DealStart) decode(r *codec.Reader) {
	p.Table = r.U64()
	p.Hand = r.U64()
	n := int(r.U16())
	if n > MaxCommitment {
		r.Fail(codec.ErrTooLong)
		return
	}
	p.Commitments = make([]crypto.Hash, n)
	for i := range p.Commitments {
		r.Fixed(p.Commitments[i][:])
	}
}

func (c *CardReveal) encode(w *codec.Writer) { w.U8(c.Card); w.Raw(c.Salt[:]) }
func (c *CardReveal) decode(r *codec.Reader) { c.Card = r.U8(); r.Fixed(c.Salt[:]) }

func (p *DealBoard) encode(w *codec.Writer) {
	w.U64(p.Table)
	w.U64(p.Hand)
	w.U8(uint8(len(p.Cards)))
	for i := range p.Cards {
		p.Cards[i].encode(w)
	}
}
func (p *DealBoard) decode(r *codec.Reader) {
	p.Table = r.U64()
	p.Hand = r.U64()
	n := int(r.U8())
	if n > 3 {
		r.Fail(codec.ErrTooLong)
		return
	}
	p.Cards = make([]CardReveal, n)
	for i := range p.Cards {
		p.Cards[i].decode(r)
	}
}
func (p *DealShowdown) encode(w *codec.Writer) {
	w.U64(p.Table)
	w.U64(p.Hand)
	w.U8(uint8(len(p.Seats)))
	for i := range p.Seats {
		w.U8(p.Seats[i].Seat)
		p.Seats[i].Cards[0].encode(w)
		p.Seats[i].Cards[1].encode(w)
	}
}
func (p *DealShowdown) decode(r *codec.Reader) {
	p.Table = r.U64()
	p.Hand = r.U64()
	n := int(r.U8())
	if n > MaxSeats {
		r.Fail(codec.ErrTooLong)
		return
	}
	p.Seats = make([]SeatReveal, n)
	for i := range p.Seats {
		p.Seats[i].Seat = r.U8()
		p.Seats[i].Cards[0].decode(r)
		p.Seats[i].Cards[1].decode(r)
	}
}

func newPayload(t TxType) Payload {
	switch t {
	case TxTransfer:
		return &Transfer{}
	case TxSetName:
		return &SetName{}
	case TxFaucet:
		return &Faucet{}
	case TxCreateTable:
		return &CreateTable{}
	case TxJoinTable:
		return &JoinTable{}
	case TxLeaveTable:
		return &LeaveTable{}
	case TxAction:
		return &Action{}
	case TxSetSitOut:
		return &SetSitOut{}
	case TxTopUp:
		return &TopUp{}
	case TxClaimOwner:
		return &ClaimOwner{}
	case TxDealStart:
		return &DealStart{}
	case TxDealBoard:
		return &DealBoard{}
	case TxDealShowdown:
		return &DealShowdown{}
	}
	return nil
}

func EncodePayload(p Payload) []byte {
	w := codec.Writer{B: []byte{}}
	p.encode(&w)
	return w.B
}

func DecodePayload(t TxType, b []byte) (Payload, error) {
	p := newPayload(t)
	if p == nil {
		return nil, fmt.Errorf("unknown transaction type %d", t)
	}
	r := codec.NewReader(b)
	p.decode(r)
	return p, r.Done()
}

// Tx is an immutable, signature-checked transaction. Build one with NewTx or DecodeTx only.
type Tx struct {
	ChainID string
	PubKey  crypto.PubKey
	Nonce   uint64
	Payload Payload
	Sig     crypto.Sig

	Raw  []byte
	Hash crypto.Hash // sha256(raw), no domain (protocol)
	From crypto.Address
}

func (t *Tx) Type() TxType { return t.Payload.Type() }

// TxBody is the byte string that is hashed and signed.
func TxBody(chainID string, pub crypto.PubKey, nonce uint64, p Payload) []byte {
	var w codec.Writer
	w.Str(chainID)
	w.Raw(pub[:])
	w.U64(nonce)
	w.U8(uint8(p.Type()))
	w.Bytes(EncodePayload(p))
	return w.B
}

func NewTx(k *crypto.Key, chainID string, nonce uint64, p Payload) *Tx {
	body := TxBody(chainID, k.Pub, nonce, p)
	sig := k.Sign(crypto.Sum(crypto.DomainTx, body))
	raw := append(body, sig[:]...)
	return &Tx{ChainID: chainID, PubKey: k.Pub, Nonce: nonce, Payload: p, Sig: sig,
		Raw: raw, Hash: crypto.Sum("", raw), From: k.Addr}
}

var ErrSignature = errors.New("invalid signature")

// DecodeTx parses strictly and verifies the signature and chain id.
func DecodeTx(raw []byte, chainID string) (*Tx, error) { return decodeTx(raw, chainID, true) }

func decodeTx(raw []byte, chainID string, verify bool) (*Tx, error) {
	if len(raw) > MaxTxSize {
		return nil, codec.ErrTooLong
	}
	r := codec.NewReader(raw)
	t := &Tx{}
	t.ChainID = r.Str(MaxChainID)
	r.Fixed(t.PubKey[:])
	t.Nonce = r.U64()
	typ := TxType(r.U8())
	pl := r.Bytes(MaxPayload)
	r.Fixed(t.Sig[:])
	if err := r.Done(); err != nil {
		return nil, err
	}
	if t.ChainID != chainID {
		return nil, fmt.Errorf("transaction is for chain %q, not %q", t.ChainID, chainID)
	}
	p, err := DecodePayload(typ, pl)
	if err != nil {
		return nil, err
	}
	t.Payload = p
	if verify && !crypto.Verify(t.PubKey, crypto.Sum(crypto.DomainTx, raw[:len(raw)-64]), t.Sig) {
		return nil, ErrSignature
	}
	t.Raw = append([]byte{}, raw...)
	t.Hash = crypto.Sum("", raw)
	t.From = t.PubKey.Address()
	return t, nil
}
