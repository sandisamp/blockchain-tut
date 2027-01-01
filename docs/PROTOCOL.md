# p2pCHIP node protocol (v1, first playable)

Frozen contract between the Go node and the browser client. Amounts are integers in **base
units**; 1 p2pCHIP = 1,000,000 units. In JSON every amount is a **decimal string** ("1500000").
Heights, nonces, hand numbers and millisecond times are JSON numbers. Cards are ints 0..51
(rank=c%13 with 0=2..12=A, suit=c/13 with clubs,diamonds,hearts,spades). Bytes are lowercase hex.

## Identity
- Key: Ed25519. The 32-byte seed is the wallet secret; the client generates and keeps it.
- Address bytes: `addr = sha256("p2pchip/addr/v1" || pubkey)[0:20]`.
- Address text: `"p2p" + hex(addr || sha256("p2pchip/addrsum/v1" || addr)[0:4])` (51 chars). Checksum MUST be verified.

## Transactions
Binary, big-endian. `bytes(x)` = u32 length || x. `str` = bytes of UTF-8.

    body = str(chainId) || pubkey[32] || u64 nonce || u8 type || bytes(payload)
    sig  = ed25519_sign(seed, sha256("p2pchip/tx/v1" || body))
    raw  = body || sig[64]
    txHash = sha256(raw)

nonce = the account's current nonce (starts at 0, +1 per included tx). Trailing bytes are rejected at
every level. A tx whose execution fails is not included (it is rejected at submission or dropped).

| type | name | payload |
|---|---|---|
| 1 | Transfer | to[20] u64 amount. Not to oneself; at least 10 p2pCHIP to an address the chain has not seen. Wallet+escrow must stay at or above the starting chips still locked, see Fair play |
| 2 | SetName | str name (3-16 chars, [a-zA-Z0-9_], unique case-insensitively and among lookalikes; at most 5 per account, not while seated) |
| 3 | Faucet | empty. Pays 10,000 p2pCHIP from the owner's wallet when wallet+escrow < 100 p2pCHIP, at most once per 60 s of chain clock per account |
| 4 | CreateTable | str name(1-32), u64 smallBlind, u64 bigBlind, u8 maxSeats(2-6), u64 minBuyIn, u64 maxBuyIn, u32 turnMs(5000-120000), bool private [, roomKey[32], salt[16]] |
| 5 | JoinTable | u64 tableId, u8 seat (255=any), u64 buyIn, bool hasProof [, proof sig[64]] |
| 6 | LeaveTable | u64 tableId. Paid out immediately if not in a live hand; otherwise the hand is folded when their turn comes and the payout follows the hand |
| 7 | Action | u64 tableId, u64 handNo, u32 seq, u8 kind(0 fold,1 check,2 call,3 raise-to), u64 amount |
| 8 | SetSitOut | u64 tableId, u8 0/1 |
| 9 | TopUp | u64 tableId, u64 amount (not while in a live hand; stack must end <= maxBuyIn) |
| 10 | ClaimOwner | proof sig[64], see Owner |
| 32 | DealStart | dealer only: u64 tableId, u64 handNo, u16 n, n*commitment[32] |
| 33 | DealBoard | dealer only: u64 tableId, u64 handNo, u8 n, n*(u8 card, salt[32]) |
| 34 | DealShowdown | dealer only: u64 tableId, u64 handNo, u8 n, n*(u8 seat, u8 c1, salt1[32], u8 c2, salt2[32]) |

Card commitment: `sha256("p2pchip/card/v1" || u64 tableId || u64 handNo || u8 index || u8 card || salt[32])`.
Indexes: k-th dealt-in seat in ascending seat order (k from 0) owns 2k and 2k+1; board cards follow at 2n..2n+4.

## Blocks and clock
Header: version, chainId, height, prevHash, timestampMs, txRoot, stateRoot, proposer, clockMs; signed by the
proposer (genesis authority list; round-robin comes later). Blocks are produced ~immediately when txs are
pending (min gap 100 ms) plus a heartbeat (1 s while any table has 2+ seated, else 5 s).
**Chain clock**: `clockMs += min(timestampMs - prev.timestampMs, 5000)`, so an outage pauses poker clocks.
All deadlines are in chain-clock ms. On turn timeout the chain checks if free, otherwise folds, and marks the player
sitting out. After a hand completes the next starts no sooner than 6000 clock-ms later (so clients can animate).

## HTTP  (CORS open; JSON; errors are `{"error":"..."}` with 4xx)
- `GET /api/status` -> `{chainId,height,clockMs,timestampMs,supply,genesisSupply,minted,faucetRemaining,proposer,dealer,peers,readOnly}`
- `GET /api/account/{address}` -> Account
- `GET /api/name/{name}` -> Account
- `GET /api/tables` -> `{tables:[TableSummary]}`; `GET /api/table/{id}` -> Table
- `POST /api/tx` `{"raw":"hex"}` -> `{"hash":"hex"}` after it passed validation against pending state
- `GET /api/tx/{hash}` -> `{hash,height,index}` or 404 while pending/unknown
- `GET /api/blocks?from=H&limit=N` -> `{blocks:[BlockInfo]}` descending from H (default tip, max 100)
- `GET /api/block/{height}/raw` -> `{raw}` for follower nodes
- `GET /api/players` -> `{accounts:[Account]}` people only, by name, max 1000
- `GET /api/richlist` -> `{accounts:[Account]}` top 20

Account: `{address,name,balance,escrow,nonce,nextNonce,faucetReadyAtMs}` (nextNonce counts pending txs)
TableSummary: `{id,name,smallBlind,bigBlind,maxSeats,minBuyIn,maxBuyIn,turnMs,seated,handNo,creator,room: null|{key,salt}}`
BlockInfo: `{height,hash,prevHash,timestampMs,proposer,stateRoot,txs:[{hash,type,typeName,from,fromName,summary}]}`

Table:

    { ...TableSummary fields,
      clockMs, nextHandAtMs,            // chain clock now; nextHandAtMs 0 when none is scheduled
      seats: [ null | {seat,address,name,stack,sittingOut,leaving,isBot} ],   // length maxSeats
      hand: null | {                    // current hand, or the last one until the next starts
        handNo, seq,                    // seq must be echoed in Action; +1 on every state change
        phase: "betting"|"awaitBoard"|"showdown"|"complete", street: "preflop"|"flop"|"turn"|"river",
        button, sbSeat, bbSeat, board:[int], toAct (seat|-1), deadlineMs, currentBet, minRaise,
        players:[{seat,stack,streetBet,committed,folded,allIn,lastAction: null|{kind:"fold"|"check"|"call"|"bet"|"raise"|"sb"|"bb"|"post",amount}}],
        pots:[{amount,eligible:[seat]}],
        legal: {canCheck,callAmount,canRaise,minRaiseTo,maxRaiseTo} | null,   // for toAct
        payouts:[{seat,amount,handName,best:[int]}],
        shown: {"<seat>":[int,int]},    // hands revealed at showdown
        commitments:[hex] } }

During a hand the live chip count is hand.players[].stack; seats[].stack is the stack at hand start, and is updated
when the hand completes.

## WebSocket `GET /ws`  (JSON both ways)
Client -> server:
- `{"t":"sub","table":ID,"room":hex?}` / `{"t":"unsub"}` (one table per connection; `room` is the view proof of a private table) ; `{"t":"watch","address":"p2p..."}` for account pushes
- `{"t":"auth","pubkey":hex,"sig":hex}` with sig over `sha256("p2pchip/auth/v1" || str(chainId) || challenge[32])`; unlocks own hole cards

Server -> client:
- `{"t":"hello","chainId","challenge":hex}` first
- `{"t":"block","height","hash","txCount","timestampMs","clockMs"}` every block
- `{"t":"table","table":Table}` on sub and on every change (each block that changed it gives one message)
- `{"t":"account","account":Account}` on watch and change
- `{"t":"hole","table":ID,"handNo","seat","cards":[int,int],"salts":[hex,hex],"indexes":[int,int]}` only to the authed owner, on deal and again on auth/sub
- `{"t":"locked","table":ID}` instead of `table` when a private table was asked for without a valid proof
- `{"t":"authed","address"}` , `{"t":"error","error"}`

## Known limits of v1
The node operator deals, so the operator *could* see cards. Commitments are on-chain before betting, so it cannot
change them afterwards. Trustless dealing (PLAN.md section 4) replaces the DealStart/DealBoard/DealShowdown path.

## Additions implemented by the node
- `GET /api/genesis`, `GET /api/rawblocks?from=H` (up to 200 consecutive raw blocks, for followers).
- Hand `voided` (dealer failed: everyone refunded, `payouts` empty), hand players `address`, Account `isBot`,
  BlockInfo `clockMs`, Status `treasury, genesisHash, tipHash, stateRoot, syncError,
  owner` ("" until claimed)`, ownerKey, ownerEmailHash`. `faucetRemaining` is the owner's wallet balance once claimed.
- `creator` is `""` for genesis tables. An unused address returns an empty account; an unknown name returns 404.
- `lastAction.amount` is the total street bet (0 for fold/check) and clears on a new street, except folds.
- `deadlineMs` is the dealer's 30 s limit while `toAct` is -1.
- Transactions in a block run before timeouts, so an included action beats its own deadline.
- Seats are freed quickly, always on the chain clock and never during a hand. A player who sits out finishes the hand
  they are in; 5 s later the seat is open and the stack is back in the wallet. A player without chips has 10 s to add at
  least the minimum buy-in. A timeout sits the player out the same way (with 5 s turns meanwhile), but acting later in
  the same hand cancels it. `SetSitOut(false)` keeps the seat.
  Empty user-made tables are deleted after 10 minutes. At most 3 open tables per account.

## Owner
One account per chain can become the owner. The genesis holds `ownerKey`, the public half of the claim key with
seed = `sha256("p2pchip/ownerkey/v1" || lowercase trimmed email || 0x00 || code)`, where code is the setup code in
upper case with only A-Z and 2-7 kept (100 random bits, in `owner.code` in the data directory).
- Claim proof: signature by the claim key over `sha256("p2pchip/ownerclaim/v1" || str(chainId) || address[20])`.
- The claim moves the faucet and treasury allocations to the owner and pays each account in the genesis `bots` list
  out of them. Before it, Faucet is refused and the bots have no chips.
- `ownerEmailHash` = `sha256("p2pchip/ownermail/v1" || lowercase trimmed email)` lets the page recognise the email.

## Private tables
The browser turns the room password into an Ed25519 key: seed = PBKDF2-HMAC-SHA256(NFKC(trimmed password),
`"p2pchip/room/v1" || salt[16]`, 600000 iterations, 32 bytes). Only the public key and the salt go on the chain.
- Join proof: signature by the room key over `sha256("p2pchip/roomjoin/v1" || str(chainId) || u64 table || address[20])`.
  It names the joining address, so a copied proof is useless to anyone else. Checked by every node.
- View proof: signature over `sha256("p2pchip/roomview/v1" || str(chainId) || u64 table || challenge[32])`, valid for
  one connection. An authenticated seated player needs none.
- `GET /api/table/ID` returns `hand: null` for a private table.
- What stays public: the room's name, stakes and players, and every bet and shown card, because blocks are public.
  The password controls who may sit and whom the node serves a live view. It does not encrypt the game.
- The key and salt are public, so a weak password can be guessed offline. The client suggests a random one.

## Private game history
The node keeps one file per private table, `rooms/<genesis hash, 12 digits>-<table>.jsonl` in the data directory: a header
line, then one line per block that changed the table. It is derived from the chain, outside the state root, and lines
missing at start-up are written again. Public tables have none. The bets themselves are on the public chain either way.
- `{"t":"rooms"}` -> `{"t":"rooms","rooms":[{id,name,smallBlind,bigBlind,maxSeats,creator,room,startedMs,lastMs,hands,open}]}`:
  games the authed account created or sat in, latest first, max 200.
- `{"t":"history","table":ID,"room":hex?,"after":N?|"before":N?}` -> `{"t":"history","table","from","total","lines":[Line]}`,
  about 100 KB of whole lines: from line `after` on, or those ending at line `before` (default: the end). Allowed for
  accounts that created or sat in the room, or with a view proof; otherwise `{"t":"history","table","denied":true}`.
- Line: `{height,timeMs,events:[{kind,hand?,seat,address?,name?,amount,text?,cards?,allIn?,players?:[{seat,address,name,stack}]}]}`.
  Kinds: open, join, leave, leaving, topup, sitout, back, hand (starting stacks), button, sb, bb, post, timeout, fold, check,
  call (amount added), bet and raise (street total), board, show, win, void, end (final stacks). `seat` is -1 if none.

## Fair play
Enforced by every node:
- A seat that missed a hand, or was taken after the table's first hand, posts a full big blind when next dealt in (kind
  `post`). Not heads-up, where everybody pays a blind anyway.
- A player who was dealt in and leaves with more than the minimum buy-in must bring back at least that stack (capped at
  the maximum buy-in) for 30 minutes of chain clock.
- Coming back from sitting out without playing a hand does not restart the 5 s limit.
- Faucet chips are locked: `locked = min(locked, holdings) + 10,000`, and a transfer may not take holdings below it.
- Old names stay reserved for their account. Names equal after dropping `_` and mapping 0=o, 1=i=l, 5=s count as the same.
- CreateTable needs holdings of the minimum buy-in and of 1,000 p2pCHIP; transfers may not go below 1,000 while the table exists. It cannot use the name of a permanent table.
- SetName needs some chips. Together with the transfer minimum this means nobody can fill the chain with free accounts.
- If players drop below two and are back within 1.5 s, the next hand keeps its time, so this cannot delay the deal.
- The chain id of a new chain is unique, so signatures from another chain are worthless.

Enforced by the block-producing node, because blocks carry no network addresses (loopback is exempt):
- One player per IP address (IPv6: per /64) at a public table. All users of one follower count as one address.
- Starting chips: 10 claims per IP address, then one per 10 minutes.
- Accounts with chips on a table have their own transaction allowance and bypass a full mempool (the dealer also has no per-account limit), so a flood from a shared
  address cannot make them time out. Queries for blocks and account lists are limited per IP address.

## Rules version
`Genesis.Rules` (now 5) names the rules a chain was made with. A node refuses a data folder with other rules, because
replaying old blocks under new rules would give different results.
