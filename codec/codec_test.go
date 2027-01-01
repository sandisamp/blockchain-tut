package codec

import (
	"bytes"
	"errors"
	"testing"
)

func TestStrict(t *testing.T) {
	var w Writer
	w.U8(1)
	w.U16(2)
	w.U32(3)
	w.U64(4)
	w.Bool(true)
	w.Str("héllo")
	w.Bytes(nil)
	read := func(b []byte) error {
		r := NewReader(b)
		if r.U8() != 1 || r.U16() != 2 || r.U32() != 3 || r.U64() != 4 || !r.Bool() || r.Str(10) != "héllo" || len(r.Bytes(0)) != 0 {
			r.Fail(errors.New("wrong value"))
		}
		return r.Done()
	}
	if err := read(w.B); err != nil {
		t.Fatal(err)
	}
	for i := range w.B {
		if read(w.B[:i]) == nil {
			t.Fatalf("accepted truncation at %d", i)
		}
	}
	if err := read(append(bytes.Clone(w.B), 0)); err != ErrTrailing {
		t.Fatal(err)
	}
	for _, c := range []struct {
		in   []byte
		want error
		f    func(*Reader)
	}{
		{[]byte{0xff, 0xff, 0xff, 0xff}, ErrTooLong, func(r *Reader) { r.Bytes(100) }},
		{[]byte{0, 0, 0, 50, 1}, ErrShort, func(r *Reader) { r.Bytes(100) }},
		{[]byte{2}, ErrBool, func(r *Reader) { r.Bool() }},
		{[]byte{0, 0, 0, 1, 0xff}, ErrUTF8, func(r *Reader) { r.Str(5) }},
	} {
		r := NewReader(c.in)
		c.f(r)
		if r.Done() != c.want {
			t.Errorf("%x: got %v, want %v", c.in, r.Done(), c.want)
		}
	}
}
