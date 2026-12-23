// Package codec is the canonical binary encoding used for everything that is hashed or signed.
// Every value has exactly one encoding and decoding is strict: no trailing bytes, no
// over-long lengths, and no allocation larger than the input that was actually supplied.
package codec

import (
	"encoding/binary"
	"errors"
	"unicode/utf8"
)

var (
	ErrShort    = errors.New("codec: unexpected end of input")
	ErrTrailing = errors.New("codec: trailing bytes")
	ErrTooLong  = errors.New("codec: length exceeds limit")
	ErrUTF8     = errors.New("codec: invalid utf-8")
	ErrBool     = errors.New("codec: invalid boolean")
)

// Writer appends canonical values to a buffer.
type Writer struct{ B []byte }

func (w *Writer) U8(v uint8)     { w.B = append(w.B, v) }
func (w *Writer) U16(v uint16)   { w.B = binary.BigEndian.AppendUint16(w.B, v) }
func (w *Writer) U32(v uint32)   { w.B = binary.BigEndian.AppendUint32(w.B, v) }
func (w *Writer) U64(v uint64)   { w.B = binary.BigEndian.AppendUint64(w.B, v) }
func (w *Writer) Raw(b []byte)   { w.B = append(w.B, b...) }
func (w *Writer) Bytes(b []byte) { w.U32(uint32(len(b))); w.Raw(b) }
func (w *Writer) Str(s string)   { w.U32(uint32(len(s))); w.B = append(w.B, s...) }
func (w *Writer) Bool(v bool) {
	if v {
		w.U8(1)
	} else {
		w.U8(0)
	}
}

// Reader consumes canonical values. The first error sticks; check it with Done.
type Reader struct {
	b   []byte
	err error
}

func NewReader(b []byte) *Reader { return &Reader{b: b} }

func (r *Reader) take(n int) []byte {
	if r.err != nil {
		return nil
	}
	if n < 0 || n > len(r.b) {
		r.err = ErrShort
		return nil
	}
	out := r.b[:n:n]
	r.b = r.b[n:]
	return out
}

func (r *Reader) U8() uint8 {
	if b := r.take(1); b != nil {
		return b[0]
	}
	return 0
}

func (r *Reader) U16() uint16 {
	if b := r.take(2); b != nil {
		return binary.BigEndian.Uint16(b)
	}
	return 0
}

func (r *Reader) U32() uint32 {
	if b := r.take(4); b != nil {
		return binary.BigEndian.Uint32(b)
	}
	return 0
}

func (r *Reader) U64() uint64 {
	if b := r.take(8); b != nil {
		return binary.BigEndian.Uint64(b)
	}
	return 0
}

// Bool accepts only 0 and 1.
func (r *Reader) Bool() bool {
	v := r.U8()
	if v > 1 && r.err == nil {
		r.err = ErrBool
	}
	return v == 1
}

// Fixed fills dst.
func (r *Reader) Fixed(dst []byte) { copy(dst, r.take(len(dst))) }

// Bytes reads a length-prefixed byte string of at most max bytes. The result is a copy.
func (r *Reader) Bytes(max int) []byte {
	n := r.U32()
	if r.err != nil {
		return nil
	}
	if uint64(n) > uint64(max) {
		r.err = ErrTooLong
		return nil
	}
	b := r.take(int(n))
	if r.err != nil {
		return nil
	}
	return append([]byte{}, b...)
}

// Str reads a length-prefixed UTF-8 string of at most max bytes.
func (r *Reader) Str(max int) string {
	s := string(r.Bytes(max))
	if r.err == nil && !utf8.ValidString(s) {
		r.err = ErrUTF8
		return ""
	}
	return s
}

func (r *Reader) Len() int   { return len(r.b) }
func (r *Reader) Err() error { return r.err }

// Fail records an error unless one is already set.
func (r *Reader) Fail(err error) {
	if r.err == nil {
		r.err = err
	}
}

// Done returns the first error, or ErrTrailing if input is left over.
func (r *Reader) Done() error {
	if r.err != nil {
		return r.err
	}
	if len(r.b) != 0 {
		return ErrTrailing
	}
	return nil
}
