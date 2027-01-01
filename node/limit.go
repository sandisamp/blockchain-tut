package node

import (
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

type bucket struct {
	tokens float64
	last   time.Time
}

func (b *bucket) take(now time.Time, rate, burst float64) bool {
	b.tokens = min(burst, b.tokens+now.Sub(b.last).Seconds()*rate)
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// limiter is a token bucket per IP.
type limiter struct {
	mu          sync.Mutex
	rate, burst float64
	m           map[string]*bucket
}

func newLimiter(rate, burst float64) *limiter {
	return &limiter{rate: rate, burst: burst, m: map[string]*bucket{}}
}

func (l *limiter) allow(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	b := l.m[ip]
	if b == nil {
		if len(l.m) >= 10_000 {
			for k, v := range l.m {
				if now.Sub(v.last).Seconds()*l.rate >= l.burst { // full again, so nothing is forgotten
					delete(l.m, k)
				}
			}
			if len(l.m) >= 100_000 {
				return false
			}
		}
		b = &bucket{tokens: l.burst, last: now}
		l.m[ip] = b
	}
	return b.take(now, l.rate, l.burst)
}

func (n *Node) clientIP(r *http.Request) string {
	if n.cfg.TrustProxy {
		if parts := strings.Split(r.Header.Get("X-Forwarded-For"), ","); parts[len(parts)-1] != "" {
			return strings.TrimSpace(parts[len(parts)-1])
		}
	}
	if !n.cfg.TrustProxy && r.Header.Get("X-Forwarded-For") != "" {
		n.proxied.Do(func() {
			log.Print("requests arrive through a proxy: start with -trust-proxy, or the one-player-per-address rule cannot work")
		})
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	if ip := net.ParseIP(host); ip != nil && ip.To4() == nil {
		return ip.Mask(net.CIDRMask(64, 128)).String() // one IPv6 customer = one /64
	}
	return host
}
