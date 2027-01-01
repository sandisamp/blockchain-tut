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

Open <http://localhost:8545> and set up the owner first (below). After that anyone can create an account and take a
seat. New accounts get 10,000 test p2pCHIP from the owner's wallet, and 10 bots keep the tables busy. Open a second browser profile to play against yourself.

- **Other players must reach the page over HTTPS** (or `localhost`): browsers only allow the wallet's encryption there.
- `data/` holds the chain and the node's secret keys, including the dealer seed, which reveals every deck. Never share
  it. Deleting it starts a new chain.
- `./bin/node -http :8546 -data ./data2 -peer http://localhost:8545` runs a second node that re-verifies every block.
- **Help** (the question mark at the top right) shows the hand rankings and, during a hand, your chances. They are
  worked out in your browser from your own cards and the board.
- **2D or 3D**: the button at the top right switches at any time, even while 3D is loading. Without a graphics card
  the game starts in 2D.
- **Phones**: upright and sideways each have their own layout. History, settings, account and "Stand up" are in the
  menu at the top right.
- **Watch** any table with the eye button in the lobby.
- **Private rooms**: "Open a table", then "Private room". Share the link or the password. Bets and results are still
  on the public chain; the password decides who can sit down and watch.
- **Private game history**: each private room keeps its own complete record (who sat down, every bet, board, shown hand
  and result), apart from public tables. The clock button lists your private games, also after the room has closed, and
  saves one as text. Readable by those who played there or have the password. Files: `data/rooms/`. Cards that were
  never shown are not in it.
- **Fair play**: one player per IP address at a public table (this computer itself and private rooms are exempt). Whoever
  missed a hand or sits down mid-game posts a big blind. Within 30 minutes of leaving, you come back with the stack you
  left with, up to the maximum buy-in. Starting chips cannot be sent to others, only what you hold above them.
- **Behind an HTTPS proxy or tunnel** start the node with `-trust-proxy`, and make sure players can reach it only through
  the proxy. Without the flag all players look like one address and the one-player rule is off.
- **Seats**: "Stand up" frees your seat after the current hand. Out of chips, you have 10 seconds to add more.
- A `data/` folder made by an earlier version no longer opens. Start with a new one, for example `./bin/node -data ./data-v2`.
  Your account key still works; balances start again.

## The owner

The owner's email is `OwnerEmail` in `node/node.go`. On a new chain nobody has chips and no bots play until the owner
has signed up:

1. Read the setup code: `cat data/owner.code`
2. Create an account in the browser with the owner's email and that code. The game sends no email, so the code is what
   proves it is you.
3. Save the recovery key (Account, "Save recovery key"). It is the only way back into the owner account.

The owner then holds the whole pool of 90M p2pCHIP, less 500,000 for each of the 10 bots. Starting chips for new
players are paid from the owner's wallet. "Give chips to players" in the owner's Account panel sends any amount to
anyone. A chain has one owner, for good.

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

- Friends who tell each other their cards, or one person using several networks, cannot be detected by software alone.
- The node operator deals and could see the cards. Commitments on the chain stop them changing any card after the deal.
- One node produces blocks. Others can verify the chain but not extend it.
