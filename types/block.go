package types

import (
	"errors"

	"github.com/sandisamp/blockchain-tut/codec"
	"github.com/sandisamp/blockchain-tut/crypto"
)

const (
	BlockVersion  = 1
	MaxBlockTxs   = 1000
	MaxBlockSize  = 2 << 20
	MaxHeaderSize = 512
)

// Header is what the proposer signs.
type Header struct {
	Version     uint32
	ChainID     string
	Height      uint64
	PrevHash    crypto.Hash // block 0: the genesis hash
	TimestampMs uint64
	TxRoot      crypto.Hash
	StateRoot   crypto.Hash
	Proposer    crypto.PubKey
	ClockMs     uint64
}

func (h *Header) Encode() []byte {
	var w codec.Writer
	w.U32(h.Version)
	w.Str(h.ChainID)
	w.U64(h.Height)
	w.Raw(h.PrevHash[:])
	w.U64(h.TimestampMs)
	w.Raw(h.TxRoot[:])
	w.Raw(h.StateRoot[:])
	w.Raw(h.Proposer[:])
	w.U64(h.ClockMs)
	return w.B
}

func decodeHeader(b []byte) (h Header, err error) {
	r := codec.NewReader(b)
	h.Version = r.U32()
	h.ChainID = r.Str(MaxChainID)
	h.Height = r.U64()
	r.Fixed(h.PrevHash[:])
	h.TimestampMs = r.U64()
	r.Fixed(h.TxRoot[:])
	r.Fixed(h.StateRoot[:])
	r.Fixed(h.Proposer[:])
	h.ClockMs = r.U64()
	return h, r.Done()
}

// Block is a signed header plus its transactions in execution order.
type Block struct {
	Header
	Sig  crypto.Sig
	Txs  []*Tx
	Hash crypto.Hash // sha256("p2pchip/block/v1" || header), the digest that is signed
}

func TxRoot(txs []*Tx) crypto.Hash {
	hs := make([]crypto.Hash, len(txs))
	for i, t := range txs {
		hs[i] = t.Hash
	}
	return crypto.MerkleRoot(hs)
}

// Seal hashes and signs. Header fields and Txs must be final.
func (b *Block) Seal(k *crypto.Key) {
	b.Hash = crypto.Sum(crypto.DomainBlock, b.Header.Encode())
	b.Sig = k.Sign(b.Hash)
}

// Encode is the wire and disk form: bytes(header) || sig[64] || u32 n || n*bytes(tx).
func (b *Block) Encode() []byte {
	var w codec.Writer
	w.Bytes(b.Header.Encode())
	w.Raw(b.Sig[:])
	w.U32(uint32(len(b.Txs)))
	for _, t := range b.Txs {
		w.Bytes(t.Raw)
	}
	return w.B
}

// DecodeBlock parses strictly. It verifies transaction signatures, the tx root and the
// proposer's signature; authority, linkage and the state root are the chain's job.
func DecodeBlock(raw []byte, chainID string) (*Block, error) { return decodeBlock(raw, chainID, true) }

// DecodeStoredBlock parses a block from our own verified log, skipping signature checks.
func DecodeStoredBlock(raw []byte, chainID string) (*Block, error) {
	return decodeBlock(raw, chainID, false)
}

func decodeBlock(raw []byte, chainID string, verify bool) (*Block, error) {
	if len(raw) > MaxBlockSize {
		return nil, codec.ErrTooLong
	}
	r := codec.NewReader(raw)
	hb := r.Bytes(MaxHeaderSize)
	b := &Block{}
	r.Fixed(b.Sig[:])
	n := r.U32()
	if r.Err() == nil && n > MaxBlockTxs {
		return nil, codec.ErrTooLong
	}
	var raws [][]byte
	for i := uint32(0); i < n && r.Err() == nil; i++ {
		raws = append(raws, r.Bytes(MaxTxSize))
	}
	if err := r.Done(); err != nil {
		return nil, err
	}
	h, err := decodeHeader(hb)
	if err != nil {
		return nil, err
	}
	if h.Version != BlockVersion || h.ChainID != chainID {
		return nil, errors.New("wrong block version or chain")
	}
	b.Header = h
	b.Hash = crypto.Sum(crypto.DomainBlock, hb)
	if verify && !crypto.Verify(h.Proposer, b.Hash, b.Sig) {
		return nil, ErrSignature
	}
	for _, x := range raws {
		t, err := decodeTx(x, chainID, verify)
		if err != nil {
			return nil, err
		}
		b.Txs = append(b.Txs, t)
	}
	if TxRoot(b.Txs) != h.TxRoot {
		return nil, errors.New("transaction root mismatch")
	}
	return b, nil
}
