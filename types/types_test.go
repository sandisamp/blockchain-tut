package types

import (
	"bytes"
	"testing"

	"github.com/sandisamp/blockchain-tut/crypto"
)

const testChain = "test-chain"

func samples() []Payload {
	h := crypto.Sum("x")
	c := CardReveal{Card: 7, Salt: h}
	return []Payload{
		&Transfer{crypto.Address{1}, 5}, &SetName{"abc"}, &Faucet{}, &CreateTable{"T", 1, 2, 6, 40, 400, 25000, nil}, &CreateTable{"T", 1, 2, 6, 40, 400, 25000, &Room{crypto.PubKey{4}, [16]byte{5}}},
		&JoinTable{1, 2, 3, nil}, &JoinTable{1, 2, 3, &crypto.Sig{6}}, &LeaveTable{1}, &Action{1, 2, 3, 3, 9}, &SetSitOut{1, true}, &TopUp{1, 2}, &ClaimOwner{crypto.Sig{7}},
		&DealStart{1, 2, []crypto.Hash{h, h}}, &DealBoard{1, 2, []CardReveal{c, c, c}}, &DealShowdown{1, 2, []SeatReveal{{1, [2]CardReveal{c, c}}}},
	}
}

func TestTxTamper(t *testing.T) {
	k := crypto.KeyFromSeed(crypto.NewSeed())
	for _, p := range samples() {
		tx := NewTx(k, testChain, 3, p)
		got, err := DecodeTx(tx.Raw, testChain)
		if err != nil || got.Hash != tx.Hash || got.From != k.Addr || !bytes.Equal(EncodePayload(got.Payload), EncodePayload(p)) {
			t.Fatalf("%s: %v", p.Type(), err)
		}
		for i := range tx.Raw {
			for _, bit := range []byte{1, 0x80} {
				bad := bytes.Clone(tx.Raw)
				bad[i] ^= bit
				if _, err := DecodeTx(bad, testChain); err == nil {
					t.Fatalf("%s: flipped byte %d accepted", p.Type(), i)
				}
			}
			if _, err := DecodeTx(tx.Raw[:i], testChain); err == nil {
				t.Fatal("truncated tx accepted")
			}
		}
		if _, err := DecodeTx(append(bytes.Clone(tx.Raw), 0), testChain); err == nil {
			t.Fatal("trailing byte accepted")
		}
		if _, err := DecodeTx(tx.Raw, "other-chain"); err == nil {
			t.Fatal("cross-chain replay accepted")
		}
	}
}

func TestBlockTamper(t *testing.T) {
	k := crypto.KeyFromSeed(crypto.NewSeed())
	b := &Block{Header: Header{Version: BlockVersion, ChainID: testChain, Height: 9, TimestampMs: 5, Proposer: k.Pub, ClockMs: 4}}
	for i, p := range samples()[:3] {
		b.Txs = append(b.Txs, NewTx(k, testChain, uint64(i), p))
	}
	b.TxRoot = TxRoot(b.Txs)
	b.Seal(k)
	raw := b.Encode()
	got, err := DecodeBlock(raw, testChain)
	if err != nil || got.Hash != b.Hash || !bytes.Equal(got.Encode(), raw) {
		t.Fatal(err)
	}
	for i := range raw {
		bad := bytes.Clone(raw)
		bad[i] ^= 1
		if _, err := DecodeBlock(bad, testChain); err == nil {
			t.Fatalf("flipped byte %d accepted", i)
		}
	}
	b.Txs[0], b.Txs[1] = b.Txs[1], b.Txs[0]
	if _, err := DecodeBlock(b.Encode(), testChain); err == nil {
		t.Fatal("reordered transactions accepted")
	}
}

// Any accepted payload must re-encode to exactly the input: one value, one encoding.
func FuzzPayload(f *testing.F) {
	for _, p := range samples() {
		f.Add(uint8(p.Type()), EncodePayload(p))
	}
	f.Fuzz(func(t *testing.T, typ uint8, b []byte) {
		p, err := DecodePayload(TxType(typ), b)
		if err == nil && !bytes.Equal(EncodePayload(p), b) {
			t.Fatalf("type %d: %x is not canonical", typ, b)
		}
	})
}

func FuzzStoredBlock(f *testing.F) {
	k := crypto.KeyFromSeed([32]byte{1})
	b := &Block{Header: Header{Version: BlockVersion, ChainID: testChain, Proposer: k.Pub}, Txs: []*Tx{NewTx(k, testChain, 0, &Faucet{})}}
	b.TxRoot = TxRoot(b.Txs)
	b.Seal(k)
	f.Add(b.Encode())
	f.Fuzz(func(t *testing.T, raw []byte) {
		if b, err := DecodeStoredBlock(raw, testChain); err == nil && !bytes.Equal(b.Encode(), raw) {
			t.Fatal("block encoding is not canonical")
		}
	})
}
