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
- **2D or 3D**: the button at the top right switches at any time, even while 3D is loading. Without a graphics card
  the game starts in 2D.
- **Phones**: upright and sideways each have their own layout. History, settings, account and "Stand up" are in the
  menu at the top right.
- **Watch** any table with the eye button in the lobby.
- **Private rooms**: "Open a table", then "Private room". Share the link or the password. Bets and results are still
  on the public chain; the password decides who can sit down and watch.
- **Seats**: "Stand up" frees your seat after the current hand. Out of chips, you have 10 seconds to add more.
- A `data/` folder from before private rooms no longer opens. Start with a new one, for example `./bin/node -data ./data-v2`.
  Your account key still works; balances start again.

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
