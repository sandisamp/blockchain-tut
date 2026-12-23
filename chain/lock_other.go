//go:build !unix

package chain

func lockDir(string) (func(), error) { return func() {}, nil }
