package chain

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"

	"github.com/sandisamp/blockchain-tut/types"
)

// blockLog is an append-only file of records: magic[4] || u32 length || u32 crc32c || data.
// Record i is the block at height i+1. Appends are fsynced before the block becomes visible.
type blockLog struct {
	f       *os.File
	offsets []int64 // of data
	sizes   []uint32
	end     int64
	broken  error // set when a failed append could not be rolled back
}

const recHeader = 12

var (
	recMagic = [4]byte{0xB1, 0x0C, 'p', '2'}
	crcTable = crc32.MakeTable(crc32.Castagnoli)
)

// openLog calls visit for every record. A torn final record (crash during an append) is cut
// off, keeping a copy next to the log; damage anywhere else is an error.
func openLog(path string, visit func(i int, data []byte) error) (*blockLog, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	l := &blockLog{f: f}
	if err := l.load(path, visit); err != nil {
		f.Close()
		return nil, err
	}
	return l, nil
}

func (l *blockLog) load(path string, visit func(int, []byte) error) error {
	st, err := l.f.Stat()
	if err != nil {
		return err
	}
	size := st.Size()
	for l.end < size {
		data, err := l.readRecord(l.end, size)
		if err != nil {
			if errors.Is(err, errDamaged) {
				return l.cutTail(path, size)
			}
			return err
		}
		if err := visit(len(l.offsets), data); err != nil {
			return fmt.Errorf("block log: height %d: %w", len(l.offsets)+1, err)
		}
		l.push(len(data))
	}
	return nil
}

func (l *blockLog) push(n int) {
	l.offsets = append(l.offsets, l.end+recHeader)
	l.sizes = append(l.sizes, uint32(n))
	l.end += recHeader + int64(n)
}

var errDamaged = errors.New("damaged record")

func (l *blockLog) readRecord(at, size int64) ([]byte, error) {
	var h [recHeader]byte
	if size-at < recHeader {
		return nil, errDamaged
	}
	if _, err := l.f.ReadAt(h[:], at); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(h[4:])
	if [4]byte(h[:4]) != recMagic || n > types.MaxBlockSize || int64(n) > size-at-recHeader {
		return nil, errDamaged
	}
	data := make([]byte, n)
	if _, err := l.f.ReadAt(data, at+recHeader); err != nil {
		return nil, err
	}
	if crc32.Checksum(data, crcTable) != binary.BigEndian.Uint32(h[8:]) {
		return nil, errDamaged
	}
	return data, nil
}

// cutTail truncates a damaged tail, but only if no intact record follows it.
func (l *blockLog) cutTail(path string, size int64) error {
	if size-l.end > types.MaxBlockSize+recHeader {
		return fmt.Errorf("block log is corrupt at offset %d with %d bytes following", l.end, size-l.end)
	}
	tail := make([]byte, size-l.end)
	if _, err := l.f.ReadAt(tail, l.end); err != nil && err != io.EOF {
		return err
	}
	for i := 1; i < len(tail); i++ {
		j := bytes.Index(tail[i:], recMagic[:])
		if j < 0 {
			break
		}
		i += j
		if _, err := l.readRecord(l.end+int64(i), size); err == nil {
			return fmt.Errorf("block log is corrupt at offset %d: intact blocks follow the damage", l.end)
		}
	}
	if err := os.WriteFile(fmt.Sprintf("%s.torn-%d", path, l.end), tail, 0o600); err != nil {
		return err
	}
	if err := l.f.Truncate(l.end); err != nil {
		return err
	}
	return l.f.Sync()
}

func (l *blockLog) append(data []byte) error {
	if l.broken != nil {
		return l.broken
	}
	rec := make([]byte, recHeader, recHeader+len(data))
	copy(rec, recMagic[:])
	binary.BigEndian.PutUint32(rec[4:], uint32(len(data)))
	binary.BigEndian.PutUint32(rec[8:], crc32.Checksum(data, crcTable))
	_, err := l.f.WriteAt(append(rec, data...), l.end)
	if err == nil {
		err = l.f.Sync()
	}
	if err != nil {
		if terr := l.f.Truncate(l.end); terr != nil {
			l.broken = fmt.Errorf("block log unusable: %w", errors.Join(err, terr))
		}
		return err
	}
	l.push(len(data))
	return nil
}

func (l *blockLog) read(i int) ([]byte, error) {
	b := make([]byte, l.sizes[i])
	_, err := l.f.ReadAt(b, l.offsets[i])
	return b, err
}

func (l *blockLog) close() error { return l.f.Close() }

// WriteFileSync atomically replaces a file and flushes it to disk.
func WriteFileSync(path string, data []byte, perm os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	err = errors.Join(err, f.Chmod(perm), f.Sync(), f.Close())
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
