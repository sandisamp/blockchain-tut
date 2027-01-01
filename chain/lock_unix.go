//go:build unix

package chain

import (
	"fmt"
	"os"
	"syscall"
)

// lockDir stops two processes from extending the same chain.
func lockDir(path string) (func(), error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, fmt.Errorf("data directory is in use by another node: %w", err)
	}
	return func() { f.Close() }, nil
}
