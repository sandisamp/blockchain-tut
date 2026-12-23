package crypto

import "crypto/sha256"

// Merkle tree with distinct leaf/node prefixes. An odd node is promoted unchanged, so no
// two different leaf lists of different length share a root (leaf count is bound by callers
// that need it). The root of zero leaves is the zero hash.

func MerkleLeaf(data Hash) Hash {
	var b [33]byte
	copy(b[1:], data[:])
	return sha256.Sum256(b[:])
}

func merkleNode(l, r *Hash) Hash {
	var b [65]byte
	b[0] = 1
	copy(b[1:], l[:])
	copy(b[33:], r[:])
	return sha256.Sum256(b[:])
}

// MerkleTree keeps all levels so one changed leaf costs only its path.
type MerkleTree struct{ levels [][]Hash }

// Rebuild replaces all leaves (already passed through MerkleLeaf).
func (t *MerkleTree) Rebuild(leaves []Hash) {
	t.levels = t.levels[:0]
	t.levels = append(t.levels, leaves)
	for cur := leaves; len(cur) > 1; {
		next := make([]Hash, 0, (len(cur)+1)/2)
		for i := 0; i < len(cur); i += 2 {
			if i+1 < len(cur) {
				next = append(next, merkleNode(&cur[i], &cur[i+1]))
			} else {
				next = append(next, cur[i])
			}
		}
		t.levels = append(t.levels, next)
		cur = next
	}
}

// Set changes one leaf and its path to the root.
func (t *MerkleTree) Set(i int, leaf Hash) {
	t.levels[0][i] = leaf
	for l := 0; l+1 < len(t.levels); l++ {
		cur := t.levels[l]
		p := i &^ 1
		if p+1 < len(cur) {
			t.levels[l+1][i/2] = merkleNode(&cur[p], &cur[p+1])
		} else {
			t.levels[l+1][i/2] = cur[p]
		}
		i /= 2
	}
}

func (t *MerkleTree) Root() Hash {
	if len(t.levels) == 0 || len(t.levels[0]) == 0 {
		return Hash{}
	}
	return t.levels[len(t.levels)-1][0]
}

// MerkleRoot is the root over raw item hashes.
func MerkleRoot(items []Hash) Hash {
	leaves := make([]Hash, len(items))
	for i := range items {
		leaves[i] = MerkleLeaf(items[i])
	}
	var t MerkleTree
	t.Rebuild(leaves)
	return t.Root()
}
