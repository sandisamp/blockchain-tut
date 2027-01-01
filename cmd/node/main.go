// Command node runs a p2pCHIP node: block producer, dealer, bots, API and web client.
package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"
	"syscall"

	"github.com/sandisamp/blockchain-tut/node"
)

func main() {
	var c node.Config
	flag.StringVar(&c.HTTP, "http", ":8545", "listen address for HTTP and websocket")
	flag.StringVar(&c.DataDir, "data", "./data", "data directory (chain, keys, dealer seed: keep it secret)")
	flag.StringVar(&c.WebDir, "web", "web/dist", "directory of the built web client")
	flag.StringVar(&c.ChainID, "chain-id", "", "chain id for a new chain (default: a new unique one)")
	flag.IntVar(&c.Bots, "bots", node.MaxBots, "number of house bots (0-10)")
	flag.BoolVar(&c.BotsAlways, "bots-always", false, "let bots play even when nobody is seated or watching")
	flag.StringVar(&c.Peer, "peer", "", "follower mode: URL of the node to verify and follow (serves no hole cards)")
	flag.StringVar(&c.GenesisFile, "genesis", "", "genesis.json for a new data directory (pins the chain a follower accepts)")
	flag.Float64Var(&c.TxRate, "tx-rate", 10, "transactions per second allowed per client IP (burst 5x)")
	flag.BoolVar(&c.TrustProxy, "trust-proxy", false, "take the client IP from the last X-Forwarded-For entry")
	flag.Parse()
	if flag.NArg() > 0 {
		log.Fatalf("unexpected argument %q", flag.Arg(0))
	}
	n, err := node.New(c)
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := n.Run(ctx); err != nil {
		log.Fatal(err)
	}
	log.Print("stopped")
}
