package crypto

import "encoding/binary"

func roomPrefix(chainID string, table uint64) []byte {
	b := binary.BigEndian.AppendUint32(nil, uint32(len(chainID)))
	b = append(b, chainID...)
	return binary.BigEndian.AppendUint64(b, table)
}

// RoomJoinHash is signed with a private table's room key to let one address sit down there.
// It names the address, so a proof copied from the public chain is useless to anyone else.
func RoomJoinHash(chainID string, table uint64, who Address) Hash {
	return Sum(DomainRoomJoin, roomPrefix(chainID, table), who[:])
}

// RoomViewHash is signed with the room key to watch a private table over one connection.
func RoomViewHash(chainID string, table uint64, challenge [32]byte) Hash {
	return Sum(DomainRoomView, roomPrefix(chainID, table), challenge[:])
}
