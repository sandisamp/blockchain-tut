package crypto

import (
	"crypto/rand"
	"encoding/base32"
	"encoding/binary"
	"strings"
)

func normalEmail(email string) string { return strings.ToLower(strings.TrimSpace(email)) }

// NewOwnerCode returns a random 100-bit setup code, for example ABCDE-FGHIJ-KLMNO-PQRST.
func NewOwnerCode() string {
	var b [15]byte
	rand.Read(b[:])
	s := base32.StdEncoding.EncodeToString(b[:])[:20]
	return s[:5] + "-" + s[5:10] + "-" + s[10:15] + "-" + s[15:]
}

// OwnerClaimKey is made from the owner's email and the setup code, so claiming needs both.
// Only its public half is published, in the genesis file.
func OwnerClaimKey(email, code string) *Key {
	clean := strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' || r >= '2' && r <= '7' {
			return r
		}
		return -1
	}, strings.ToUpper(code))
	return KeyFromSeed(Sum(DomainOwnerKey, []byte(normalEmail(email)), []byte{0}, []byte(clean)))
}

// OwnerEmailHash lets a client recognise the owner's email without the page containing it.
func OwnerEmailHash(email string) Hash { return Sum(DomainOwnerMail, []byte(normalEmail(email))) }

// OwnerClaimHash is signed with the claim key to make one address the owner. It names the
// address, so a proof seen in the mempool is useless to anyone else.
func OwnerClaimHash(chainID string, who Address) Hash {
	b := binary.BigEndian.AppendUint32(nil, uint32(len(chainID)))
	return Sum(DomainOwnerClaim, append(b, chainID...), who[:])
}
