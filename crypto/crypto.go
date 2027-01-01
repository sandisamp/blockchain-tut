// Package crypto holds keys, addresses and domain-separated hashing. Signatures are always
// made over a 32-byte domain-separated sha256 digest, never over raw messages.
package crypto

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"strings"
)

// Domain tags. Each kind of signed or hashed object has its own.
const (
	DomainAddr     = "p2pchip/addr/v1"
	DomainAddrSum  = "p2pchip/addrsum/v1"
	DomainTx       = "p2pchip/tx/v1"
	DomainAuth     = "p2pchip/auth/v1"
	DomainRoomJoin = "p2pchip/roomjoin/v1"
	DomainRoomView = "p2pchip/roomview/v1"
	DomainCard     = "p2pchip/card/v1"
	DomainBlock    = "p2pchip/block/v1"
	DomainGenesis  = "p2pchip/genesis/v1"
	DomainKV       = "p2pchip/kv/v1"
	DomainDeckRNG  = "p2pchip/deck/v1"
	DomainDeckSalt = "p2pchip/salt/v1"
	DomainBotKey   = "p2pchip/botkey/v1"

	DomainOwnerKey   = "p2pchip/ownerkey/v1"
	DomainOwnerMail  = "p2pchip/ownermail/v1"
	DomainOwnerClaim = "p2pchip/ownerclaim/v1"
)

type Hash [32]byte
type Address [20]byte
type PubKey [32]byte
type Sig [64]byte

func (h Hash) String() string     { return hex.EncodeToString(h[:]) }
func (p PubKey) String() string   { return hex.EncodeToString(p[:]) }
func (a Address) IsZero() bool    { return a == Address{} }
func (h Hash) IsZero() bool       { return h == Hash{} }
func (p PubKey) Address() Address { h := Sum(DomainAddr, p[:]); return Address(h[:20]) }

// Sum is sha256(domain || parts...).
func Sum(domain string, parts ...[]byte) Hash {
	h := sha256.New()
	h.Write([]byte(domain))
	for _, p := range parts {
		h.Write(p)
	}
	var out Hash
	h.Sum(out[:0])
	return out
}

const addrPrefix = "p2p"

// String is the checksummed text form of an address.
func (a Address) String() string {
	c := Sum(DomainAddrSum, a[:])
	return addrPrefix + hex.EncodeToString(a[:]) + hex.EncodeToString(c[:4])
}

var ErrAddress = errors.New("invalid address")

// ParseAddress verifies the prefix, canonical lowercase hex and checksum.
func ParseAddress(s string) (Address, error) {
	var a Address
	if len(s) != 51 || !strings.HasPrefix(s, addrPrefix) {
		return a, ErrAddress
	}
	b, err := hex.DecodeString(s[3:])
	if err != nil {
		return a, ErrAddress
	}
	copy(a[:], b)
	if a.String() != s {
		return Address{}, ErrAddress
	}
	return a, nil
}

func (a Address) MarshalText() ([]byte, error) { return []byte(a.String()), nil }
func (a *Address) UnmarshalText(b []byte) error {
	v, err := ParseAddress(string(b))
	*a = v
	return err
}

func unhex(dst, src []byte) error {
	if len(src) != 2*len(dst) {
		return errors.New("wrong hex length")
	}
	_, err := hex.Decode(dst, src)
	return err
}

func (h Hash) MarshalText() ([]byte, error)    { return []byte(h.String()), nil }
func (h *Hash) UnmarshalText(b []byte) error   { return unhex(h[:], b) }
func (p PubKey) MarshalText() ([]byte, error)  { return []byte(p.String()), nil }
func (p *PubKey) UnmarshalText(b []byte) error { return unhex(p[:], b) }

// Key is an Ed25519 signing key made from a 32-byte seed.
type Key struct {
	priv ed25519.PrivateKey
	Pub  PubKey
	Addr Address
}

func KeyFromSeed(seed [32]byte) *Key {
	k := &Key{priv: ed25519.NewKeyFromSeed(seed[:])}
	copy(k.Pub[:], k.priv.Public().(ed25519.PublicKey))
	k.Addr = k.Pub.Address()
	return k
}

func NewSeed() (s [32]byte) { rand.Read(s[:]); return }

func (k *Key) Seed() (s [32]byte) { copy(s[:], k.priv.Seed()); return }

// Sign signs a digest. Accepting only Hash makes signing un-hashed data impossible.
func (k *Key) Sign(h Hash) (s Sig) { copy(s[:], ed25519.Sign(k.priv, h[:])); return }

func Verify(p PubKey, h Hash, s Sig) bool { return ed25519.Verify(p[:], h[:], s[:]) }

// AuthHash is what a client signs to prove key ownership on a websocket.
func AuthHash(chainID string, challenge [32]byte) Hash {
	var n [4]byte
	binary.BigEndian.PutUint32(n[:], uint32(len(chainID)))
	return Sum(DomainAuth, n[:], []byte(chainID), challenge[:])
}

// CardCommitment binds one card to its table, hand and deck position.
func CardCommitment(table, hand uint64, index, card uint8, salt [32]byte) Hash {
	var b [18]byte
	binary.BigEndian.PutUint64(b[0:], table)
	binary.BigEndian.PutUint64(b[8:], hand)
	b[16], b[17] = index, card
	return Sum(DomainCard, b[:], salt[:])
}
