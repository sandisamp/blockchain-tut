package node

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/sandisamp/blockchain-tut/chain"
	"github.com/sandisamp/blockchain-tut/types"
)

// Follower mode keeps an independent copy of the chain: every block is fetched raw and fully
// re-executed, so a wrong signature, transition or state root from the peer is refused.
// Followers cannot serve hole cards (only the dealer's node has them); play through the peer.

const followPoll = 200 * time.Millisecond

var peerClient = &http.Client{Timeout: 15 * time.Second}

func checkPeerURL(s string) (string, error) {
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("-peer must be an http(s) URL, got %q", s)
	}
	return strings.TrimRight(s, "/"), nil
}

func peerGet(ctx context.Context, url string, max int64, out any) error {
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return err
	}
	resp, err := peerClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("peer answered %s", resp.Status)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, max)).Decode(out)
}

func fetchGenesis(peer string) (*chain.Genesis, error) {
	var g chain.Genesis
	if err := peerGet(context.Background(), peer+"/api/genesis", 1<<20, &g); err != nil {
		return nil, fmt.Errorf("fetch genesis from peer: %w", err)
	}
	return &g, nil
}

func (n *Node) follow(ctx context.Context) {
	delay := time.Duration(0)
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		got, err := n.followOnce(ctx)
		n.setSync(err)
		var bad *badBlockError
		switch {
		case ctx.Err() != nil:
			return
		case errors.As(err, &bad):
			log.Printf("follower: REFUSED block from peer: %v", err)
			delay = 30 * time.Second
		case err != nil:
			log.Printf("follower: %v", err)
			delay = 2 * time.Second
		case got > 1:
			delay = 0
		default:
			delay = followPoll
		}
	}
}

type badBlockError struct{ error }

func (n *Node) followOnce(ctx context.Context) (int, error) {
	next := n.chain.Info().Tip.Height + 1
	var res struct {
		Blocks []string `json:"blocks"`
	}
	if err := peerGet(ctx, n.cfg.Peer+"/api/rawblocks?from="+strconv.FormatUint(next, 10), 4*types.MaxBlockSize+1<<20, &res); err != nil {
		return 0, err
	}
	for i, s := range res.Blocks {
		raw, err := hex.DecodeString(s)
		if err != nil {
			return i, &badBlockError{err}
		}
		if err := n.chain.Import(raw, nowMs()); err != nil {
			return i, &badBlockError{fmt.Errorf("height %d: %w", next+uint64(i), err)}
		}
	}
	return len(res.Blocks), nil
}

// forward relays a transaction to the peer and returns its answer.
func (n *Node) forward(w http.ResponseWriter, r *http.Request, tx *types.Tx) {
	req, err := http.NewRequestWithContext(r.Context(), "POST", n.cfg.Peer+"/api/tx", bytes.NewReader(enc(msg{"raw": hex.EncodeToString(tx.Raw)})))
	if err != nil {
		httpError(w, 500, "internal error")
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := peerClient.Do(req)
	if err != nil {
		httpError(w, http.StatusBadGateway, "the peer node is not reachable")
		return
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		httpError(w, http.StatusBadGateway, "the peer node did not answer")
		return
	}
	if resp.StatusCode == 200 {
		// Best effort: lets nextNonce count it before the block arrives.
		_ = n.chain.Submit(tx, nowMs())
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	w.Write(body)
}
