package node

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/types"
)

// startNode serves a node on a free local port and returns its URL and a stop function.
func startNode(t *testing.T, cfg Config) (*Node, string, func()) {
	t.Helper()
	if cfg.ChainID == "" {
		cfg.ChainID = testChain
	}
	n, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- n.Serve(ctx, ln) }()
	stopped := false
	stop := func() {
		if !stopped {
			stopped = true
			cancel()
			if err := <-done; err != nil {
				t.Error(err)
			}
		}
	}
	t.Cleanup(stop)
	return n, "http://" + ln.Addr().String(), stop
}

// claimNode makes tkey(211) the owner, the way the owner's browser does.
func claimNode(t *testing.T, n *Node) {
	t.Helper()
	path := filepath.Join(n.cfg.DataDir, ownerCodeFile)
	code, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if st, _ := os.Stat(path); st.Mode().Perm() != 0o600 {
		t.Fatal("setup code is readable by others")
	}
	k := tkey(211)
	if err := n.Submit(types.NewTx(k, testChain, 0, claimFor(testChain, crypto.OwnerClaimKey("someone@else.com", string(code)), k))); err == nil {
		t.Fatal("claimed with another email")
	}
	if err := n.Submit(types.NewTx(k, testChain, 0, claimFor(testChain, crypto.OwnerClaimKey(OwnerEmail, string(code)), k))); err != nil {
		t.Fatal(err)
	}
	eventually(t, "owner", func() bool { return n.chain.Info().Globals.Owner == k.Addr })
}

func get(t *testing.T, url string) (int, http.Header, string) {
	t.Helper()
	r, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Body.Close()
	b, _ := io.ReadAll(r.Body)
	return r.StatusCode, r.Header, string(b)
}

const testChain = "p2pchip-test"

func postTx(t *testing.T, url string, raw []byte) (int, string) {
	t.Helper()
	r, err := http.Post(url+"/api/tx", "application/json", strings.NewReader(`{"raw":"`+hex.EncodeToString(raw)+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Body.Close()
	b, _ := io.ReadAll(r.Body)
	return r.StatusCode, string(b)
}

func eventually(t *testing.T, what string, f func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if f() {
			return
		}
	}
	t.Fatal("timed out: " + what)
}

type wsConn struct {
	t  *testing.T
	ws *websocket.Conn
	ch [32]byte
}

func dial(t *testing.T, url string) *wsConn {
	t.Helper()
	ws, _, err := websocket.Dial(context.Background(), "ws"+url[4:]+"/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	ws.SetReadLimit(1 << 20)
	t.Cleanup(func() { ws.CloseNow() })
	c := &wsConn{t: t, ws: ws}
	hello := c.wait("hello", 5*time.Second)
	hex.Decode(c.ch[:], []byte(hello["challenge"].(string)))
	return c
}

func (c *wsConn) write(v any) {
	c.t.Helper()
	if err := c.ws.Write(context.Background(), websocket.MessageText, enc(v)); err != nil {
		c.t.Fatal(err)
	}
}

func (c *wsConn) auth(k *crypto.Key) {
	sig := k.Sign(crypto.AuthHash(testChain, c.ch))
	c.write(msg{"t": "auth", "pubkey": k.Pub, "sig": hex.EncodeToString(sig[:])})
}

// wait returns the next message of a type, or nil after the time limit.
func (c *wsConn) wait(typ string, d time.Duration) map[string]any {
	ctx, cancel := context.WithTimeout(context.Background(), d)
	defer cancel()
	for {
		_, b, err := c.ws.Read(ctx)
		if err != nil {
			return nil
		}
		var m map[string]any
		if err := json.Unmarshal(b, &m); err != nil {
			c.t.Fatal(err)
		}
		if m["t"] == typ {
			return m
		}
	}
}

func TestNodeEndToEnd(t *testing.T) {
	web := t.TempDir()
	os.MkdirAll(filepath.Join(web, "assets"), 0o755)
	os.WriteFile(filepath.Join(web, "index.html"), []byte("<app>"), 0o644)
	os.WriteFile(filepath.Join(web, "assets", "x-1a2b.js"), []byte("js"), 0o644)
	os.WriteFile(filepath.Join(web, ".secret"), []byte("no"), 0o644)
	os.Symlink("/etc/passwd", filepath.Join(web, "leak.txt"))
	dir := t.TempDir()
	n, url, stop := startNode(t, Config{DataDir: dir, WebDir: web, TxRate: 100})
	f, furl, _ := startNode(t, Config{DataDir: t.TempDir(), WebDir: web, Peer: url})
	claimNode(t, n)

	// static files
	for _, c := range []struct {
		path string
		code int
		body string
	}{{"/", 200, "<app>"}, {"/table/3", 200, "<app>"}, {"/assets/x-1a2b.js", 200, "js"}, {"/assets/gone.js", 404, ""},
		{"/.secret", 404, ""}, {"/leak.txt", 404, ""}, {"/assets/", 200, "<app>"}, {"/api/nope", 404, ""}} {
		code, h, body := get(t, url+c.path)
		if code != c.code || (c.body != "" && body != c.body) {
			t.Errorf("GET %s: %d %q", c.path, code, body)
		}
		if strings.HasSuffix(c.path, "1a2b.js") && (!strings.HasPrefix(h.Get("Content-Type"), "text/javascript") || !strings.Contains(h.Get("Cache-Control"), "immutable")) {
			t.Errorf("asset headers: %v", h)
		}
	}
	if _, h, _ := get(t, url+"/api/status"); h.Get("Access-Control-Allow-Origin") != "*" {
		t.Error("CORS")
	}

	// bad input
	a, b := tkey(1), tkey(2)
	good := types.NewTx(a, testChain, 0, &types.Faucet{})
	bad := bytes.Clone(good.Raw)
	bad[len(bad)-1] ^= 1
	if code, _ := postTx(t, url, bad); code != 400 {
		t.Error("tampered tx accepted")
	}
	if code, _ := postTx(t, url, make([]byte, 1<<20)); code != 400 {
		t.Error("huge body accepted")
	}

	// Submitting through the follower reaches the proposer and comes back as a verified block.
	if code, body := postTx(t, furl, good.Raw); code != 200 || !strings.Contains(body, good.Hash.String()) {
		t.Fatal(code, body)
	}
	if code, body := postTx(t, url, types.NewTx(b, testChain, 0, &types.Faucet{}).Raw); code != 200 {
		t.Fatal(body)
	}
	eventually(t, "follower has the tx", func() bool { c, _, _ := get(t, furl+"/api/tx/"+good.Hash.String()); return c == 200 })
	if _, _, body := get(t, furl+"/api/account/"+a.Addr.String()); !strings.Contains(body, `"balance":"10000000000"`) || !strings.Contains(body, `"nextNonce":1`) {
		t.Fatal(body)
	}

	// Two players sit down; only the authenticated owner receives hole cards.
	ca, cb, spy, cheat := dial(t, url), dial(t, url), dial(t, url), dial(t, url)
	for _, c := range []*wsConn{ca, cb, spy, cheat} {
		c.write(msg{"t": "sub", "table": 3})
	}
	ca.auth(a)
	cb.auth(b)
	// Signature by one key presented with the other's public key.
	sig := b.Sign(crypto.AuthHash(testChain, cheat.ch))
	cheat.write(msg{"t": "auth", "pubkey": a.Pub, "sig": hex.EncodeToString(sig[:])})
	if m := cheat.wait("error", 3*time.Second); m == nil {
		t.Fatal("forged auth accepted")
	}
	for i, k := range []*crypto.Key{a, b} {
		if code, body := postTx(t, url, types.NewTx(k, testChain, 1, &types.JoinTable{Table: 3, Seat: uint8(i), BuyIn: 5000 * coin}).Raw); code != 200 {
			t.Fatal(body)
		}
	}
	ha, hb := ca.wait("hole", 8*time.Second), cb.wait("hole", 8*time.Second)
	if ha == nil || hb == nil || ha["seat"] != 0.0 || hb["seat"] != 1.0 {
		t.Fatal("missing hole cards", ha, hb)
	}
	tb := n.chain.Table(3)
	for i, h := range []map[string]any{ha, hb} {
		for j := range 2 {
			var salt [32]byte
			hex.Decode(salt[:], []byte(h["salts"].([]any)[j].(string)))
			if crypto.CardCommitment(3, 1, uint8(2*i+j), uint8(h["cards"].([]any)[j].(float64)), salt) != tb.Hand.Commitments[2*i+j] {
				t.Fatal("commitment mismatch")
			}
		}
	}
	if spy.wait("hole", 300*time.Millisecond) != nil || cheat.wait("hole", 300*time.Millisecond) != nil {
		t.Fatal("hole cards leaked")
	}
	_, _, body := get(t, url+"/api/table/3")
	if !strings.Contains(body, `"shown":{}`) || strings.Contains(body, ha["salts"].([]any)[0].(string)) {
		t.Fatal("table view leaks", body)
	}

	// Reconnecting mid-hand gives the same cards, also after a restart of the node.
	again := func(url string) {
		t.Helper()
		c := dial(t, url)
		c.auth(a)
		c.write(msg{"t": "sub", "table": 3})
		if h := c.wait("hole", 3*time.Second); h == nil || h["salts"].([]any)[0] != ha["salts"].([]any)[0] || h["handNo"] != 1.0 {
			t.Fatal("cards changed on reconnect")
		}
	}
	again(url)

	// flooding and oversized frames close the connection
	flood := dial(t, url)
	for range 200 {
		if flood.ws.Write(context.Background(), websocket.MessageText, []byte(`{"t":"unsub"}`)) != nil {
			break
		}
	}
	if flood.wait("never", 3*time.Second) != nil || flood.ws.Ping(context.Background()) == nil {
		t.Fatal("flooding client kept")
	}

	tip := n.chain.Info().Tip
	eventually(t, "follower catches up", func() bool { return f.chain.Info().Tip.Height >= tip.Height })
	if fb, _ := f.chain.Block(tip.Height); fb.Hash != tip.Hash || f.chain.Verify() != nil {
		t.Fatal("follower diverged")
	}
	stop()
	tip = n.chain.Info().Tip
	n2, url2, _ := startNode(t, Config{DataDir: dir, WebDir: web})
	if b, _ := n2.chain.Block(tip.Height); b == nil || b.StateRoot != tip.StateRoot {
		t.Fatal("restart lost blocks")
	}
	again(url2)
}

func TestRateLimit(t *testing.T) {
	_, url, _ := startNode(t, Config{DataDir: t.TempDir(), TxRate: 1})
	limited := false
	for range 10 {
		code, _ := postTx(t, url, []byte{1})
		limited = limited || code == 429
	}
	if !limited {
		t.Fatal("no rate limit")
	}
}

func TestMissingKeysAreNotReplaced(t *testing.T) {
	dir := t.TempDir()
	n, err := New(Config{DataDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	n.Close()
	os.Remove(filepath.Join(dir, "dealer.seed"))
	if _, err := New(Config{DataDir: dir}); err == nil {
		t.Fatal("silently replaced a missing secret")
	}
}

func TestCoins(t *testing.T) {
	for v, want := range map[uint64]string{0: "0", 1500000: "1.5", 1234567 * coin: "1,234,567", 100 * coin: "100", 1: "0.000001"} {
		if got := coins(v); got != want {
			t.Errorf("%d: %s", v, got)
		}
	}
}

func TestBotsWaitForAnAudience(t *testing.T) {
	t.Parallel()
	n, url, _ := startNode(t, Config{DataDir: t.TempDir(), Bots: 4})
	time.Sleep(300 * time.Millisecond)
	if n.chain.Table(1).Seated() != 0 {
		t.Fatal("bots played before there was an owner")
	}
	claimNode(t, n)
	tb := n.chain.Table(1)
	eventually(t, "bots sit down", func() bool { tb = n.chain.Table(1); return tb.Seated() == 3 && tb.NextHandMs != 0 })
	time.Sleep(2500 * time.Millisecond)
	if n.chain.Table(1).HandNo != 0 {
		t.Fatal("bots played for nobody")
	}
	c := dial(t, url)
	c.write(msg{"t": "sub", "table": 1})
	eventually(t, "hand starts for a spectator", func() bool { return n.chain.Table(1).HandNo == 1 })
	if hd := n.chain.Table(3); hd.Seated() != 1 {
		t.Fatal("one bot should wait at the heads-up table")
	}
}
