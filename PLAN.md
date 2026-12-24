# p2poker: plan

Peer-to-peer No-Limit Hold'em on our own blockchain. All stakes are in the chain's
native coin, **p2pCHIP**, which we mint. There is no dealer, no house server
and no custodian.

Status: the first playable (phase 3 below, plus the browser client) is being built; its exact wire
format is in [docs/PROTOCOL.md](docs/PROTOCOL.md). Numbers marked *(param)* are starting values to tune.

---

## 1. The design in one page

**The chain is the bank and the judge. The table is played directly between the players.**

1. Players lock p2pCHIP into a table on-chain.
2. They shuffle, deal and bet directly with each other. Every message is signed, so a move
   takes one network round trip and no block and no fee.
3. When everyone cooperates, the chain sees only the buy-ins and the final payout.
4. When someone stalls, cheats or vanishes, any opponent posts the signed history. The
   chain replays it with the same rules engine, starts a clock, and finishes the hand.

The property everything else serves:

> **No-hostage rule.** Once a hand is live, no player, and no group of players, can
> prevent it from ending in a correct payout, whether by going silent, crashing or refusing
> to reveal a card. Quitting is never better than folding.

This is the hard part of peer-to-peer poker. In the classic protocols each card needs
every player's key, so one sore loser can freeze the pot. Section 5 is how we avoid that.

### Alternatives rejected

| Approach | Why not |
|---|---|
| Every move is a transaction | Waits for a block per move and spends chain capacity on play (section 9). We keep it as the *fallback* path. |
| A server or a rotating player deals | The dealer sees the cards. |
| Classic mental poker, no fallback | One disconnect freezes the pot. |
| On disconnect, void and refund the hand | Exploitable: when you are about to lose, have a friend at the table "disconnect". |
| Let the other players jointly recover a missing key | Colluding opponents could read an honest player's cards. |
| Trusted hardware | Moves trust to a vendor, and a break is silent. |
| Contract on an existing chain | Conflicts with the goal: our own chain and our own coin. |

---

## 2. Architecture

```
 Player A <---- signed messages, full mesh ----> Player B ... (2-6 seats)
    |  engine + cards + write-ahead log              |
    |                                                |
    +------ open / join / dispute / settle ----------+
                          |
              +-----------v------------+
              |        L1 chain        |  accounts, staking, tables, disputes
              |  same poker engine     |  used to replay disputed hands
              |  validator committee   |  releases missing card shares, only on L1 order
              +------------------------+
```

- **Language: Go**, from scratch. Poker is a native module of the chain; there is no
  general-purpose VM. That is less to build and less to attack.
- **One engine, two users.** `engine` is a pure function
  `(state, action) -> state | error`. Clients and validators run the same code, so a
  dispute cannot be judged under different rules.

### L1 chain

| Topic | Choice |
|---|---|
| Consensus | Proof of stake, Tendermint-style BFT: more than 2/3 of stake signs each block |
| Finality | Immediate. No reorgs, so a payout or fold ruling never reverses |
| Block time | 1 s *(param)* |
| State | Accounts (balance + nonce), stakes, tables; Merkle state root in every header |
| Signatures | Ed25519 over a domain-tagged hash of a canonical encoding |
| Clock | **Block height**, never wall time. If the chain halts, every poker clock pauses with it |

Transactions: `Transfer`, `Stake`, `Unstake`, `CreateTable`, `JoinTable`, `LeaveTable`,
`Checkpoint`, `CloseTable`, `AbortHand`, `Challenge`, `Respond`, `Evidence`.

Consensus sits behind an interface. We write our own to learn from and for the testnet; I
recommend swapping in CometBFT before the coin has real value.

---

## 3. Life of a table

1. **Create.** `CreateTable` fixes blinds, seats, min/max buy-in and timeouts.
2. **Join.** `JoinTable` moves the buy-in plus a small **bond** (larger of 10 big blinds or
   10% of buy-in, *(param)*) into escrow, and authorises a **session key**. The wallet
   key is used once, with no popup per move, and a stolen session key can only touch
   that table.
3. **Play** hands off-chain (section 4).
4. **Settle.**

| Situation | How funds move | Time |
|---|---|---|
| Everyone signs the final stacks | `CloseTable` / `LeaveTable` pays out | about 1 block |
| A dealt-in player will not sign the result | Post the hand log; the chain replays and pays | about 2 blocks if the hand is complete |
| Leaving while others are unresponsive | Post latest state; anyone may answer with a newer one | 300 blocks *(param)* |
| Everybody vanishes | After 24 h idle, anyone triggers refund of the last provable stacks | 24 h *(param)* |

Two rules keep settlement simple:

- **Certificates chain together.** Starting hand *k+1* requires every dealt-in player to sign
  a certificate containing the stacks after hand *k*. Each new hand is therefore a free
  checkpoint of everything before it.
- **An unsigned result is anchored first.** If someone disappears without signing a hand's
  result, the rest post it to L1 before dealing again. At most one hand is ever in doubt.

Each payout checks `sum(stacks) + rake == escrow`. The poker module cannot mint.

---

## 4. Playing a hand

### 4.1 Cards nobody can see or rig

Cards are points on the ristretto255 curve, encrypted with ElGamal to a joint key.

1. **Keys.** Each player makes a fresh key for the hand and proves knowledge of it, which
   prevents choosing a key that cancels out the others. The joint key is their sum.
2. **Shuffle.** Each player in turn permutes and re-encrypts the deck with a proof that no
   card was swapped. **One honest shuffler makes the deck random.**
3. **Escrow.** Each player prepares the safety shares described in section 5.
4. **Go live.** Everyone verifies all of the above, then signs `HandLive`: stacks, blinds,
   button, deck commitment, escrow commitment. *No one has seen a card yet*, so nobody
   can abort because of a bad hand.
5. **Deal.** To deal you a card, every *other* player publishes a decryption share with a
   proof. Only you can add the last share, so only you see it.
6. **Board.** Everyone publishes shares for the flop, turn and river when due.
7. **Showdown.** Publish your own shares to show; decline and you muck.

Failure before `HandLive` costs no chips: drop the offender and reshuffle. Someone who
signed but cannot see the full certificate must use `AbortHand`, which fails if anybody
produces that certificate. A hand is thus never both live and aborted.

### 4.2 Moves and finality

Each action is signed and contains the table, hand, sequence number and hash of the
previous state. Every player still in the hand countersigns the new state.

- An action is **final** when all live players have signed it. Clients never act on a
  non-final action, so signing two different actions ("I raised" to one player, "I folded"
  to another) gains nothing and is provable cheating.
- If signatures are missing, the action is posted to L1, which makes it final.
- On L1, final beats non-final, then the higher sequence number wins.
- Folded players are not needed again. When folding, a player hands over all their remaining
  board shares.

### 4.3 Is it fast enough?

Measured on one 2.1 GHz Xeon core with `gtank/ristretto255`:

| Operation | Cost |
|---|---|
| Verify an Ed25519 signature | 0.05 ms |
| Verify one card-share proof (curve operations only) | 0.10 ms |
| Re-encrypt a 52-card deck | 3.5 ms |

Estimates derived from those:

- **A move:** one round trip plus under 1 ms of crypto, so network latency dominates.
- **Shuffle proof:** the simple cut-and-choose proof at 128 rounds costs about 0.45 s to
  make and the same to verify, per player. A six-seat table needs a few CPU-seconds.
  We hide this by **shuffling the next hand during the current one**. A Bayer-Groth proof
  is the later optimisation if we need it.
- **Dispute replay:** about 100 share proofs plus 200 signatures, roughly 20 ms per validator.

Shuffle proofs never go on-chain, because every player checks them before signing
`HandLive`.

---

## 5. When a player fails to act

### 5.1 Three layers of clock

| Layer | Trigger | Result |
|---|---|---|
| **1. Own client** | Human is slow: 20 s turn + 60 s time bank per session *(param)* | *Your own client* signs check if free, otherwise fold. Play continues at once, no chain |
| **2. Challenge** | The client itself is silent | An opponent posts `Challenge` with the latest state and who is missing. They have **30 blocks** *(param)* to respond |
| **3. Ruling** | Window expires | The chain folds the silent player, releases their missing card shares, and play resumes off-chain from that state |

- Peers cannot prove to a chain when an off-chain clock ran out. So **only layer 2 is
  enforced**, and layer 1 is a client convention. The window is longer than a normal turn, so
  a premature challenge cannot rob anyone of thinking time.
- When heartbeats stop, clients can challenge immediately. A dead connection costs the table
  about 32 s once. After that hand the player is sat out.
- One challenge covers everything a player can owe: an action, a signature, a card share
  or a reveal.
- Each window either gets a response or removes a player, so silence can delay a six-seat
  hand by at most five windows, about 3 minutes.

### 5.2 The missing-card problem

A silent player's card shares are still needed for the board. Before `HandLive`, each player
therefore encrypts their shares to the **validator committee's threshold key**, with a proof
that the contents are correct. The committee opens a share only when an L1 ruling orders it.

What is escrowed matters:

- **Included:** your shares for the board and for *other* players' hole cards.
- **Excluded:** your share for *your own* hole cards.

So even a fully corrupt committee **cannot read anyone's hole cards**. At worst, more than
2/3 of it could see the board early, and validators controlling that much stake could already
rewrite the chain. In normal play the committee is never contacted.

The shares take about 3 KB per player per hand and stay off-chain unless disputed.

### 5.3 Outcomes

| Failure | Result |
|---|---|
| Silent on their turn | Folded. Chips already in the pot stay there |
| Withholds a board share or another player's card | Folded; committee supplies the share |
| Silent at showdown | Mucked; loses any claim to the pot |
| **All-in, then disconnects** | Never folded. They can opt in, when going all-in, to escrow their own hole cards so that the hand is shown for them. This widens trust to the committee for that hand only |
| Disconnects heads-up | Opponent wins the pot |
| Several silent at once | One challenge names them all; the last live player wins |
| Whole table loses connection | No challenge, so no clock runs. Resume from logs, or refund to hand-start stacks after 24 h |
| Client crashes | Restarts from its log and rejoins within the window |
| Answers only on-chain, to be annoying | Fees on each forced move; removed after 3 in a session *(param)* |

**Silence is never slashed.** The chain cannot tell a staller from a victim of a network
failure, so silence costs only the hand and a small fee. **Bonds are slashed only for
provable faults:** signing two conflicting states, or submitting a state that a newer one
signed by the same player disproves.

---

## 6. Game-state failsafes

- **Write before send.** Clients save every message to disk before transmitting it. Without
  this, a crash and restart could sign a second, conflicting move and look like cheating.
- **Recoverable secrets.** Hand keys are derived from the session seed, table, hand and
  attempt number, so a restart can rebuild them.
- **Resync.** Any peer can supply missing messages; hashes and signatures prove them.
- **Watchtower (optional).** A player can hand their latest signed states to a third party
  that contests stale settlements while they are offline. It receives no card secrets and
  cannot play or move funds.
- **Conservation check** after each engine step and each payout; a violation rejects it.
- **Rules version** is pinned per table, so an upgrade never changes a hand in progress. The
  committee key is pinned per hand and kept until that hand can no longer be disputed.
- **Congestion.** 25% of block space is reserved for poker disputes *(param)*. If that lane
  is full, open windows extend.

---

## 7. Security

| Threat | Defence | What remains |
|---|---|---|
| Rigged deck | Proven shuffles; one honest player suffices | none known |
| Peeking at hole cards | Your own share is needed and never leaves your client | Malware on your machine |
| Quitting to avoid a loss | No-hostage rule | none beyond the delay |
| Conflicting moves | Finality rule, evidence, slashing | none |
| Settling with an old state | Contest window, watchtower, slashing | You are offline with no watchtower |
| Replaying signatures elsewhere | Chain, table, hand and sequence in each signature | none |
| Knocking an opponent offline to fold them | Relays hide player IPs; can respond via any L1 node | A determined network attack |
| Validators censoring a response | Rotating proposers; 30 blocks means about 30 proposers | Needs over 1/3 hostile stake |
| Bribing validators over a huge pot | Cap table escrow at 1% of total stake *(param)* | Cap is weak while total stake is small |
| Dispute spam | Fees; one open challenge per table | Bounded delay |
| **Players sharing cards privately** | **Cryptography cannot stop this** | Private tables, heads-up, random seating, history analysis |
| Bots and multiple accounts | Same | Same |

Collusion and bots are the honest limit of this design: an anonymous peer-to-peer table
cannot detect two friends on a phone call. Public high-stakes tables should wait until we
have a policy for this.

### Lessons from the existing `main` branch

I checked the current code and these must not carry over:

- **Signatures cover only the first 32 bytes.** `PrivateKey.Sign` passes raw data to ECDSA,
  which truncates it. In a test, a signed transaction ending `amount=1` still verified after I
  changed it to `amount=1000000`, and a signed block still verified with a different height and
  previous hash. Always hash first.
- **`Block.Verify` never compares `DataHash` with the transactions**, so they can be swapped.
- **`gob` is not a canonical encoding.** Consensus needs exactly one byte form per value.

---

## 8. The coin

- **Unit:** 1 p2pCHIP = 1,000,000 base units in a `uint64`. No floating point anywhere.
- **Genesis:** 100M p2pCHIP *(param)* to a published allocation: faucet, validators, treasury.
- **Minting:** only block rewards, about 3% a year to stakers *(param)*. One function mints,
  and it is reachable only from block production.
- **Rake:** 0 by default. If enabled, it is a fixed table setting and goes to stakers.
- **Fees:** paid to the block proposer. Ordinary off-chain play has none.

Invariant checked on every block:

```
supply = balances + stakes + table escrows + bonds + treasury
       = genesis + total block rewards - total slashed
```

---

## 9. What a game does to the whole chain

**Supply: nothing.** Poker only moves coins between holders. A non-player's balance and
share of supply are identical before and after any hand.

**Liquidity: temporarily lower.** Buy-ins and bonds cannot be spent or staked while locked.
If 5% of supply is seated, 5% less circulates. The 24 h rule means none is locked forever.

**Load: very small.** Assume 1,000 tables, 60 hands an hour, about 40 messages a hand:

| | Transactions per second |
|---|---|
| Every move on-chain | about 670 |
| This design: about 20 transactions per two-hour table session | **about 3** |

Disputes add load in proportion to failures. Closed tables are reduced to a result hash, so
permanent state does not grow with hands played.

**Governance: the real side effect.** p2pCHIP is both the poker chip and the stake that secures
the chain, so **a big winner can buy consensus power**.

- Coins at a table never count as stake, so voting power cannot swing mid-hand.
- New stake activates only at the next epoch, and unstaking takes 7 days *(param)*, so a
  winner cannot win, attack and leave quickly.
- Validators may play, but a table's escrow cap keeps a pot far below what misbehaving would
  cost them in slashed stake.
- We publish stake concentration. A per-validator cap would help only a little, because one
  holder can split across accounts.

**If the chain halts:** tables can continue off-chain while everyone cooperates. Buy-ins,
payouts and disputes wait, and their clocks pause.

**Market effects:** a winner selling can move the price. The protocol cannot prevent that.

---

## 10. Build order

Each phase is usable and testable before the next one starts.

| # | Deliver | Done when |
|---|---|---|
| 0 | `types`, `crypto`, canonical encoding | Changing any byte of a signed object fails verification; encoding fuzz tests pass |
| 1 | `engine`: full hold'em rules, side pots, hand ranking | Random play conserves chips over 1M hands; side-pot and heads-up cases covered |
| 2 | `chain`: accounts, minting, blocks, single validator | Restart reproduces the same state root; supply invariant holds |
| 3 | `poker` module with tables, every move on-chain. The node operator deals, bound by on-chain card commitments | Bots play a full session and are paid correctly. **First playable version**, with the browser client |
| 4 | `cards`: shuffle, deal, reveal, escrow proofs | Tampered shuffles, shares and escrows are all rejected; shuffle time benchmarked |
| 5 | `table`: off-chain play, write-ahead log, resync | A move is final in one round trip; `kill -9` at any point recovers without conflict |
| 6 | `dispute`: challenge, replay, ruling, slashing | **At every message of a hand, silencing any player still yields the correct payout** |
| 7 | `consensus`: BFT validators, committee key generation, share release | 4 validators survive 1 failure; phase 6 tests pass on the real committee |
| 8 | Networking hardening, relays, watchtower | Six machines play over the internet with random disconnects |
| 9 | Public testnet, card cryptography in the browser client (WASM) | External security review complete |

**TODO before production: no bots.** Bots stay for now because they make testing easy. A chain with real
value must be player against player only: ship with `-bots 0` as the default, no bot accounts or bot
funds in the genesis block, and the bot code left out of the production build.

Phase 3 comes early on purpose: it proves the money logic before any cryptography, and its
on-chain move path becomes the dispute path in phase 6. Until phase 7 a **local stand-in**
plays the committee, so those builds are for development only.

### Layout

```
types/ crypto/ codec/       primitives
engine/                     pure poker rules (no I/O, no clock, no randomness)
cards/                      shuffle, deal, reveal, escrow proofs
chain/ consensus/ mempool/  L1
modules/bank|stake|poker/   on-chain logic, disputes
table/                      off-chain play, log, resync
p2p/                        networking (libp2p, for NAT traversal and relays)
cmd/node  cmd/poker         validator and player programs
sim/                        fault-injection simulator
```

### Testing

The core tool is `sim`: a deterministic simulator running players, chain and network in one
process with a controlled clock and seed. It can drop, delay, reorder and forge messages at
any step. The phase 6 exit test sweeps *every message x every player x every fault* and
compares payouts with a reference run.

---

## 11. Decisions for you

I will go with the default unless you say otherwise.

| Question | Default |
|---|---|
| Real value or play money? | **Play-money testnet.** Real value brings gambling and money-transmission law in most places, and needs legal advice and an audit first |
| Game and seats | No-Limit Hold'em cash game, 2-6 seats. Tournaments later |
| Coin | **Decided:** p2pCHIP, own chain, no exchange listing while we test. Genesis supply 100M |
| Rake | 0 |
| Own consensus or CometBFT? | Own for learning and testnet, CometBFT before real value |
| Client | **Decided:** browser, photorealistic 3D |
| Accounts | **Decided:** the player's on-chain address is their identity; the key lives in the browser |

### Main risks

1. **Cryptography mistakes.** The escrow proof and committee are custom compositions. They
   need a written spec before phase 4 and external review before any real value.
2. **Small validator set.** With few validators, committee secrecy and dispute fairness are
   only as good as those few operators.
3. **Collusion** has no technical fix (section 7).
