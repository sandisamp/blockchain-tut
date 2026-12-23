# p2poker

No-Limit Hold'em on its own blockchain, played in the browser. The coin is **p2pCHIP**; your
account is an on-chain address whose key is created and encrypted in your browser.
Play money only: the coin is not listed anywhere.

## Play

Needs Go 1.26+ and Node 22+.

```bash
make web build
```

```bash
./bin/node
```

Open <http://localhost:8545>, create an account, and take a seat. New accounts get 10,000 test p2pCHIP, and
bots keep the tables busy. Open a second browser profile to play against yourself.

- **Other players must reach the page over HTTPS** (or `localhost`): browsers only allow the wallet's encryption there.
- `data/` holds the chain and the node's secret keys, including the dealer seed, which reveals every deck. Never share
  it. Deleting it starts a new chain.
- `./bin/node -http :8546 -data ./data2 -peer http://localhost:8545` runs a second node that re-verifies every block.
- `http://localhost:8545/?scene=2d` uses a simple 2D table if 3D is too slow.

## Layout

| Path | What |
|---|---|
| `engine/`, `bot/` | Poker rules; computer players |
| `types/ crypto/ codec/ chain/` | Transactions, signatures, blocks, state, minting |
| `poker/` | On-chain tables, escrow, deadlines, card checks |
| `node/`, `cmd/` | HTTP/WebSocket API, dealer, follower; programs |
| `web/` | Browser client: `scene/` (3D), `ui/`, `wallet/`, `net/`, `audio/` |

Design: [PLAN.md](PLAN.md). Wire format: [docs/PROTOCOL.md](docs/PROTOCOL.md).

## Test

```bash
make test
```

```bash
cd web && npm test && node dev/e2e.mjs
```

## Limits of this version

- The node operator deals and could see the cards. Commitments on the chain stop them changing any card after the deal.
- One node produces blocks. Others can verify the chain but not extend it.
