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
| 1 | Transfer | to[20] u64 amount |
| 2 | SetName | str name (3-16 chars, [a-zA-Z0-9_], unique case-insensitively, may be changed) |
| 3 | Faucet | empty. Pays 10,000 p2pCHIP from the faucet allocation when wallet+escrow < 100 p2pCHIP, at most once per 60 s of chain clock per account |
| 4 | CreateTable | str name(1-32), u64 smallBlind, u64 bigBlind, u8 maxSeats(2-6), u64 minBuyIn, u64 maxBuyIn, u32 turnMs(5000-120000) |
| 5 | JoinTable | u64 tableId, u8 seat (255=any), u64 buyIn |
| 6 | LeaveTable | u64 tableId. Paid out immediately if not in a live hand; otherwise the hand is folded when their turn comes and the payout follows the hand |
| 7 | Action | u64 tableId, u64 handNo, u32 seq, u8 kind(0 fold,1 check,2 call,3 raise-to), u64 amount |
| 8 | SetSitOut | u64 tableId, u8 0/1 |
| 9 | TopUp | u64 tableId, u64 amount (not while in a live hand; stack must end <= maxBuyIn) |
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
- `GET /api/richlist` -> `{accounts:[Account]}` top 20

Account: `{address,name,balance,escrow,nonce,nextNonce,faucetReadyAtMs}` (nextNonce counts pending txs)
TableSummary: `{id,name,smallBlind,bigBlind,maxSeats,minBuyIn,maxBuyIn,turnMs,seated,handNo,creator}`
BlockInfo: `{height,hash,prevHash,timestampMs,proposer,stateRoot,txs:[{hash,type,typeName,from,fromName,summary}]}`

Table:

    { ...TableSummary fields,
      clockMs, nextHandAtMs,            // chain clock now; nextHandAtMs 0 when none is scheduled
      seats: [ null | {seat,address,name,stack,sittingOut,leaving,isBot} ],   // length maxSeats
      hand: null | {                    // current hand, or the last one until the next starts
        handNo, seq,                    // seq must be echoed in Action; +1 on every state change
        phase: "betting"|"awaitBoard"|"showdown"|"complete", street: "preflop"|"flop"|"turn"|"river",
        button, sbSeat, bbSeat, board:[int], toAct (seat|-1), deadlineMs, currentBet, minRaise,
        players:[{seat,stack,streetBet,committed,folded,allIn,lastAction: null|{kind:"fold"|"check"|"call"|"bet"|"raise"|"sb"|"bb",amount}}],
        pots:[{amount,eligible:[seat]}],
        legal: {canCheck,callAmount,canRaise,minRaiseTo,maxRaiseTo} | null,   // for toAct
        payouts:[{seat,amount,handName,best:[int]}],
        shown: {"<seat>":[int,int]},    // hands revealed at showdown
        commitments:[hex] } }

During a hand the live chip count is hand.players[].stack; seats[].stack is the stack at hand start, and is updated
when the hand completes.

## WebSocket `GET /ws`  (JSON both ways)
Client -> server:
- `{"t":"sub","table":ID}` / `{"t":"unsub"}` (one table per connection) ; `{"t":"watch","address":"p2p..."}` for account pushes
- `{"t":"auth","pubkey":hex,"sig":hex}` with sig over `sha256("p2pchip/auth/v1" || str(chainId) || challenge[32])`; unlocks own hole cards

Server -> client:
- `{"t":"hello","chainId","challenge":hex}` first
- `{"t":"block","height","hash","txCount","timestampMs","clockMs"}` every block
- `{"t":"table","table":Table}` on sub and on every change (each block that changed it gives one message)
- `{"t":"account","account":Account}` on watch and change
- `{"t":"hole","table":ID,"handNo","seat","cards":[int,int],"salts":[hex,hex],"indexes":[int,int]}` only to the authed owner, on deal and again on auth/sub
- `{"t":"authed","address"}` , `{"t":"error","error"}`

## Known limits of v1
The node operator deals, so the operator *could* see cards. Commitments are on-chain before betting, so it cannot
change them afterwards. Trustless dealing (PLAN.md section 4) replaces the DealStart/DealBoard/DealShowdown path.

## Additions implemented by the node
- `GET /api/genesis`, `GET /api/rawblocks?from=H` (up to 200 consecutive raw blocks, for followers).
- Hand `voided` (dealer failed: everyone refunded, `payouts` empty), hand players `address`, Account `isBot`,
  BlockInfo `clockMs`, Status `treasury, genesisHash, tipHash, stateRoot, syncError`.
- `creator` is `""` for genesis tables. An unused address returns an empty account; an unknown name returns 404.
- `lastAction.amount` is the total street bet (0 for fold/check) and clears on a new street, except folds.
- `deadlineMs` is the dealer's 30 s limit while `toAct` is -1.
- Transactions in a block run before timeouts, so an included action beats its own deadline.
- After a timeout a player gets 5 s turns until they act. Busted players are removed after 3 minutes, sit-outs after 5.
  Empty user-made tables are deleted after 10 minutes. At most 3 open tables per account.
