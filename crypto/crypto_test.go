package crypto

import (
	"strings"
	"testing"
)

func TestAddress(t *testing.T) {
	k := KeyFromSeed(NewSeed())
	s := k.Addr.String()
	if a, err := ParseAddress(s); err != nil || a != k.Addr {
		t.Fatal(a, err)
	}
	for i := range s {
		for _, c := range "0a" {
			if m := s[:i] + string(c) + s[i+1:]; m != s {
				if _, err := ParseAddress(m); err == nil {
					t.Fatalf("typo accepted at %d", i)
				}
			}
		}
	}
	if up := "p2p" + strings.ToUpper(s[3:]); up != s {
		if _, err := ParseAddress(up); err == nil {
			t.Fatal("non-canonical case accepted")
		}
	}
}

func TestDomainsSeparate(t *testing.T) {
	k := KeyFromSeed(NewSeed())
	sig := k.Sign(Sum(DomainTx, []byte("x")))
	if !Verify(k.Pub, Sum(DomainTx, []byte("x")), sig) || Verify(k.Pub, Sum(DomainBlock, []byte("x")), sig) {
		t.Fatal("domain separation")
	}
}

func TestMerkleIncremental(t *testing.T) {
	for n := 1; n <= 40; n++ {
		leaves := make([]Hash, n)
		for i := range leaves {
			leaves[i] = NewSeed()
		}
		var a, b MerkleTree
		a.Rebuild(append([]Hash{}, leaves...))
		for i := range leaves {
			old := a.Root()
			leaves[i] = NewSeed()
			a.Set(i, leaves[i])
			b.Rebuild(append([]Hash{}, leaves...))
			if a.Root() != b.Root() || a.Root() == old {
				t.Fatalf("n=%d i=%d", n, i)
			}
		}
	}
}
