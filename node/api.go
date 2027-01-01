package node

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/sandisamp/blockchain-tut/crypto"
	"github.com/sandisamp/blockchain-tut/types"
)

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	w.Write(enc(v))
}

func httpError(w http.ResponseWriter, code int, s string) { writeJSON(w, code, msg{"error": s}) }

// Handler is the complete HTTP surface.
func (n *Node) Handler() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /api/status", n.getStatus)
	m.HandleFunc("GET /api/account/{address}", n.getAccount)
	m.HandleFunc("GET /api/name/{name}", n.getName)
	m.HandleFunc("GET /api/tables", n.getTables)
	m.HandleFunc("GET /api/table/{id}", n.getTable)
	m.HandleFunc("POST /api/tx", n.postTx)
	m.HandleFunc("GET /api/tx/{hash}", n.getTx)
	m.HandleFunc("GET /api/blocks", n.costly(n.getBlocks))
	m.HandleFunc("GET /api/block/{height}/raw", n.costly(n.getRawBlock))
	m.HandleFunc("GET /api/rawblocks", n.costly(n.getRawBlocks))
	m.HandleFunc("GET /api/genesis", func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, 200, n.chain.Genesis()) })
	m.HandleFunc("GET /api/richlist", n.costly(n.getRich))
	m.HandleFunc("GET /api/players", n.costly(n.getPlayers))
	m.HandleFunc("GET /ws", n.hub.serve)
	m.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) { httpError(w, 404, "no such endpoint") })
	m.HandleFunc("/", n.static)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY") // the page holds a wallet key
		h.Set("Referrer-Policy", "no-referrer")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			h.Set("Access-Control-Allow-Origin", "*")
			h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			h.Set("Access-Control-Allow-Headers", "Content-Type")
			h.Set("Access-Control-Max-Age", "86400")
			if r.Method == http.MethodOptions {
				w.WriteHeader(204)
				return
			}
		}
		m.ServeHTTP(w, r)
	})
}

func (n *Node) getStatus(w http.ResponseWriter, _ *http.Request) {
	i, g := n.chain.Info(), n.chain.Genesis()
	faucet := i.Globals.Faucet + i.Globals.Treasury
	if !i.Globals.Owner.IsZero() { // starting chips come out of the owner's wallet
		acc, _, _ := n.chain.Account(i.Globals.Owner)
		faucet = acc.Balance
	}
	owner := ""
	if !i.Globals.Owner.IsZero() {
		owner = i.Globals.Owner.String()
	}
	v := msg{"owner": owner, "ownerKey": g.OwnerKey, "ownerEmailHash": crypto.OwnerEmailHash(OwnerEmail), "chainId": g.ChainID, "height": i.Tip.Height, "clockMs": i.Tip.ClockMs, "timestampMs": i.Tip.TimestampMs,
		"supply": amount(i.Globals.Supply()), "genesisSupply": amount(i.Globals.Genesis), "minted": amount(i.Globals.Minted),
		"faucetRemaining": amount(faucet), "treasury": amount(i.Globals.Treasury),
		"proposer": g.Proposer.Address().String(), "dealer": g.Dealer.Address().String(), "peers": n.peerCount(),
		"readOnly": n.cfg.Peer != "", "genesisHash": g.Hash(), "tipHash": i.Tip.Hash, "stateRoot": i.Tip.StateRoot}
	if s := n.syncError(); s != "" {
		v["syncError"] = s
	}
	writeJSON(w, 200, v)
}

func (n *Node) getAccount(w http.ResponseWriter, r *http.Request) {
	a, err := crypto.ParseAddress(r.PathValue("address"))
	if err != nil {
		httpError(w, 400, "invalid address")
		return
	}
	acc, next, _ := n.chain.Account(a) // an unused address is a valid, empty account
	writeJSON(w, 200, viewAccount(a, acc, next))
}

func (n *Node) getName(w http.ResponseWriter, r *http.Request) {
	a, ok := n.chain.Lookup(r.PathValue("name"))
	if !ok {
		httpError(w, 404, "no account has that name")
		return
	}
	acc, next, _ := n.chain.Account(a)
	writeJSON(w, 200, viewAccount(a, acc, next))
}

func (n *Node) getTables(w http.ResponseWriter, _ *http.Request) {
	out := []tableSummary{}
	for _, t := range n.chain.Tables() {
		out = append(out, viewSummary(t))
	}
	writeJSON(w, 200, msg{"tables": out})
}

func (n *Node) getTable(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseUint(r.PathValue("id"), 10, 64)
	t := n.chain.Table(id)
	if err != nil || t == nil {
		httpError(w, 404, "no such table")
		return
	}
	v := n.viewTable(t, n.chain.Info().Tip.ClockMs)
	if t.Room != nil {
		v.Hand = nil // play in a private room is shown over WebSocket to those with the password
	}
	writeJSON(w, 200, v)
}

func tooMany(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "1")
	httpError(w, http.StatusTooManyRequests, "too many requests, slow down")
}

// refuse answers a malformed request, which counts against the sender's IP address.
func (n *Node) refuse(w http.ResponseWriter, r *http.Request, why string) {
	if !n.txLimit.allow(n.clientIP(r)) {
		tooMany(w)
		return
	}
	httpError(w, 400, why)
}

// costly limits queries that read many blocks or accounts.
func (n *Node) costly(f http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !n.reads.allow(n.clientIP(r)) {
			tooMany(w)
			return
		}
		f(w, r)
	}
}

func (n *Node) postTx(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Raw string `json:"raw"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2*types.MaxTxSize+256)).Decode(&in); err != nil {
		n.refuse(w, r, "invalid request body")
		return
	}
	raw, err := hex.DecodeString(in.Raw)
	if err != nil {
		n.refuse(w, r, "raw must be hex")
		return
	}
	tx, err := types.DecodeTx(raw, n.chain.Genesis().ChainID)
	if err != nil {
		n.refuse(w, r, "invalid transaction: "+err.Error())
		return
	}
	// Players with chips on a table have their own allowance. Otherwise anyone sharing their IP
	// address could use it up and make them time out.
	ip := n.clientIP(r)
	who := ip
	if acc, _, _ := n.chain.Account(tx.From); acc.Escrow > 0 {
		who = tx.From.String()
	}
	if !n.txLimit.allow(who) {
		tooMany(w)
		return
	}
	if n.cfg.Peer != "" {
		n.forward(w, r, tx)
		return
	}
	if err := n.submitFrom(tx, ip); err != nil {
		httpError(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, msg{"hash": tx.Hash})
}

func (n *Node) getTx(w http.ResponseWriter, r *http.Request) {
	var h crypto.Hash
	if h.UnmarshalText([]byte(r.PathValue("hash"))) != nil {
		httpError(w, 400, "invalid hash")
		return
	}
	height, index, ok := n.chain.FindTx(h)
	if !ok {
		httpError(w, 404, "transaction is pending or unknown")
		return
	}
	writeJSON(w, 200, msg{"hash": h, "height": height, "index": index})
}

func queryInt(r *http.Request, key string, def uint64) (uint64, error) {
	s := r.URL.Query().Get(key)
	if s == "" {
		return def, nil
	}
	return strconv.ParseUint(s, 10, 64)
}

func (n *Node) getBlocks(w http.ResponseWriter, r *http.Request) {
	tip := n.chain.Info().Tip.Height
	from, err1 := queryInt(r, "from", tip)
	limit, err2 := queryInt(r, "limit", 20)
	if err := errors.Join(err1, err2); err != nil {
		httpError(w, 400, "from and limit must be numbers")
		return
	}
	from, limit = min(from, tip), min(limit, 100)
	out := []blockView{}
	for i := uint64(0); i < limit && i <= from; i++ {
		b, err := n.chain.Block(from - i)
		if err != nil || b == nil {
			log.Printf("read block %d: %v", from-i, err)
			httpError(w, 500, "cannot read block")
			return
		}
		out = append(out, n.viewBlock(b))
	}
	writeJSON(w, 200, msg{"blocks": out})
}

func (n *Node) getRawBlock(w http.ResponseWriter, r *http.Request) {
	h, err := strconv.ParseUint(r.PathValue("height"), 10, 64)
	if err != nil {
		httpError(w, 400, "invalid height")
		return
	}
	raw, err := n.chain.RawBlock(h)
	if err != nil {
		httpError(w, 500, "cannot read block")
	} else if raw == nil {
		httpError(w, 404, "no such block")
	} else {
		writeJSON(w, 200, msg{"raw": hex.EncodeToString(raw)})
	}
}

// getRawBlocks returns consecutive ascending raw blocks for followers, up to about 4 MB.
func (n *Node) getRawBlocks(w http.ResponseWriter, r *http.Request) {
	from, err := queryInt(r, "from", 1)
	if err != nil {
		httpError(w, 400, "invalid height")
		return
	}
	n.sawPeer(n.clientIP(r))
	out := []string{}
	for size := 0; len(out) < 200 && size < 2<<20; from++ {
		raw, err := n.chain.RawBlock(from)
		if err != nil {
			httpError(w, 500, "cannot read block")
			return
		}
		if raw == nil {
			break
		}
		size += len(raw)
		out = append(out, hex.EncodeToString(raw))
	}
	writeJSON(w, 200, msg{"blocks": out})
}

func (n *Node) getRich(w http.ResponseWriter, _ *http.Request) {
	out := []accountView{}
	for _, h := range n.chain.Rich(20) {
		out = append(out, viewAccount(h.Addr, h.Account, h.NextNonce))
	}
	writeJSON(w, 200, msg{"accounts": out})
}

// getPlayers lists people for the owner's give-chips screen. It is as public as the chain itself.
func (n *Node) getPlayers(w http.ResponseWriter, _ *http.Request) {
	out := []accountView{}
	for _, h := range n.chain.Players(1000) {
		out = append(out, viewAccount(h.Addr, h.Account, h.NextNonce))
	}
	writeJSON(w, 200, msg{"accounts": out})
}

// Content types are fixed here because the system's mime table varies between machines.
var contentTypes = map[string]string{
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".json": "application/json", ".map": "application/json", ".webmanifest": "application/manifest+json",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
	".avif": "image/avif", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
	".wasm": "application/wasm", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".ktx2": "image/ktx2",
	".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".txt": "text/plain; charset=utf-8",
}

// static serves the single-page app: files that exist, otherwise index.html for page routes.
func (n *Node) static(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		httpError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	p := path.Clean("/" + r.URL.Path)
	if strings.Contains(p, "/.") || strings.Contains(p, "\\") {
		httpError(w, 404, "not found")
		return
	}
	root, err := os.OpenRoot(n.cfg.WebDir) // refuses to follow anything out of the directory
	if err != nil {
		httpError(w, 404, "the web client is not built (see README: cd web && npm run build)")
		return
	}
	defer root.Close()
	name := strings.TrimPrefix(p, "/")
	if name == "" {
		name = "index.html"
	}
	f, err := root.Open(filepath.FromSlash(name))
	if err == nil {
		if st, serr := f.Stat(); serr != nil || !st.Mode().IsRegular() {
			f.Close()
			err = os.ErrNotExist
		}
	}
	if err != nil {
		if path.Ext(name) != "" { // a missing asset must not look like a page
			httpError(w, 404, "not found")
			return
		}
		name = "index.html"
		if f, err = root.Open(name); err != nil {
			httpError(w, 404, "the web client is not built (see README: cd web && npm run build)")
			return
		}
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		httpError(w, 500, "cannot read file")
		return
	}
	if ct := contentTypes[strings.ToLower(path.Ext(name))]; ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	if strings.HasPrefix(name, "assets/") { // Vite puts content-hashed files here
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	http.ServeContent(w, r, name, st.ModTime(), f)
}
