# Tokenomics: who earns what in the open market

Sealy (technical name `sealcell`) is an open market: anyone can publish a sealed skill, every paid
call is split on Hedera, and a review only exists if it stands on a real payment. On top of the
per-call split, a **creators' pool** pays the verified, best-voted skills from the platform's own
share, every epoch. This page says what is live on Hedera testnet, what is not, and how anyone can
check an epoch without trusting us.

Everything here is **Hedera testnet**, Circle USDC (`0.0.429274`, 6 decimals). There is no token of
our own: "paid in tokens" means paid in Circle USDC, an HTS token.

## 1. What is live

| Piece | Where | Live on testnet |
|---|---|---|
| Anyone publishes a skill (`docs/creators.md`, and the site's Publish page, `/publish`); the verifier marks each version `verified` or `flagged` | `SkillRegistry` (`0.0.11735602`) | yes: `trapped-demo` (flagged) and `video-cut` (verified) |
| Every paid call is split **85 % creator, 10 % operator, 5 % platform**, in one HTS transfer made by the skill's own sealed machine | the machine's account, its ledger topic (`docs/contracts/skill-machine.md`) | yes: `video-cut` paid calls |
| Votes bound to paid receipts: only the payer can vote, once per paid receipt signed by the admitted machine, rating 1 to 5, weighted by the amount paid | `ReceiptVotes` (`0.0.11735603`) | the contract, yes; **one vote so far** (December 5, 17:50 UTC: 5/5 on `video-cut`, by our own test wallet that paid for a cut, [the vote](https://hashscan.io/testnet/transaction/0x846144659c3cccd9df7b37e44c4d60c49f3fe2c3124e67e25998542ee1893495)) |
| The creators' pool, rule v1 | `ops/scripts/rewards-epoch.ts`, `rewards-epoch` messages on the `skills` topic (`0.0.11735631`) | the script and its dry run against testnet, yes; **epoch 1 recorded** (December 5, 17:50 UTC, [its message](https://hashscan.io/testnet/transaction/0.0.11735479-1796493053-472598720) on the `skills` topic): nothing paid, since its only eligible skill, `video-cut`, is ours |

### The split of one call

A call to a sealed skill pays the skill's machine (x402). The machine then pays out, in one
transaction: 85 % to the creator, 10 % to the operator who runs the machine, 5 % to the platform.
The machine writes a `revenue` line on its own ledger topic for the payment. The indexer counts a
line only when the mirror node shows the payment really moved that amount from the payer to the
machine.

### Votes that cost something

`ReceiptVotes.vote` takes the receipt the machine signed for a paid call. It checks the signature
against `EnclaveRegistry` (an admitted machine of that skill), that the caller is the receipt's
payer, and that the receipt never voted before (also on an earlier deployment). Each vote is
weighted by the amount paid. A fake review therefore costs a real call: at least the price minus
the creator's share, since a creator voting for its own skill gets 85 % back.

## 2. The creators' pool, rule v1

The platform account receives the 5 % of every paid call. Part of that money, which the market
generated, goes back to the creators whose skills are verified, used and well rated. One epoch is
one run of the script; its window starts where the previous epoch stopped.

**The pool.** The platform account's Circle USDC, minus a reserve, times a share, capped:

```
pool = min( REWARDS_MAX_USDC , max(0, balance − REWARDS_RESERVE_USDC) × REWARDS_POOL_SHARE )
```

Defaults: reserve 0, share 0.5, cap 5 USDC. Rounded down to the base unit.

**Eligible skills.** A skill is weighted when, at the time of the epoch:

- its latest version on `SkillRegistry` is `verified` (a `flagged` skill never; `pending`,
  `rejected` and `revoked` neither);
- it had **at least one paid call in the window**: a `revenue` line written by one of its admitted
  machines on that machine's ledger topic, whose settlement the mirror node shows (succeeded,
  moved at least the line's amount from the line's payer to the machine; lines naming one
  transaction, such as a credit pack, count within what it paid). **The creator's own payments do
  not count**;
- it has **at least one vote** on `ReceiptVotes` (tallies summed over the deployment chain).

**The weight.**

```
weight = votes × average rating (× 100, as ReceiptVotes.averageRatingX100) × paid calls in the window
```

Votes only count where there is real use in this epoch: a well-rated skill nobody paid for this
epoch gets nothing this epoch.

**The shares.** `share = pool × weight / total weight`, rounded down, in base units. A skill's share
is paid to its creator's account as recorded on `SkillRegistry` (`creatorOf`, resolved to its
`0.0.x` on the mirror node). One transfer pays every creator; a creator with several skills gets
one credit, their sum.

**Never paid, share kept in the pool.** A weighted skill whose creator is one of **our own
accounts** (every role in `services/api/config/accounts.hedera-testnet.json`: the team, the
platform, the operators, the verifier, the faucet, the demo runner, our test agents) is shown as
`excluded (ours)`; so is a creator with no account (`no-creator-account`) or whose account cannot
receive Circle USDC (`usdc-not-receivable`). Their share is computed and shown, and it **stays in
the pool**: it is never handed to the other creators. Today both our skills are ours, so an epoch
pays nobody until an outside creator's verified skill is used and voted for.

**The remainder** (the kept shares and the rounding) stays in the platform account and is part of
the next epoch's balance.

**Agent templates** (Smart DCA+, the Sentinel…) join the pool when they have creators outside the
team. Not built: today every template is ours.

## 3. One epoch, step by step

```sh
node ops/scripts/rewards-epoch.ts --dotenv .env            # the plan; nothing sent, no key needed
node ops/scripts/rewards-epoch.ts --dotenv .env --send     # pays it and records it
```

1. Reads the `skills` topic: the next epoch number and its window (`from` = the last epoch's `to`,
   or the topic's first message for epoch 1; `to` = now).
2. Reads the platform account's Circle USDC (mirror node), then every skill ever published on
   `SkillRegistry` (`latest`, `creatorOf`), its tallies on `ReceiptVotes`, its admitted machines on
   `EnclaveRegistry`, their ledger topics, the `revenue` lines in the window and their settlements.
3. Prints the plan: the pool, each skill with its status, votes, average rating, paid calls, weight,
   share and recipient, and the exclusions with their reason.
4. With `--send`: checks once more that no epoch was written meanwhile and that no transfer of this
   epoch is on the mirror node (memo `sealcell rewards-epoch <n> from <from>`), then sends **one HTS
   transfer** from the platform account paying every share, then writes **one `rewards-epoch`
   message** on the `skills` topic with every input, every share and the transfer's id. With nothing
   to pay, it writes the message only.

It refuses to run on anything but Hedera testnet, to pay a window twice, and to use a platform key
that is also another role's key.

## 4. How anyone recomputes an epoch

Everything the rule reads is public on Hedera; the message says which window and which settings
were used (`docs/contracts/hcs-messages.md`, `rewards-epoch`).

1. Read the message on `https://hashscan.io/testnet/topic/0.0.11735631` (only those paid for by the
   platform account count).
2. For each skill in it: `SkillRegistry.latest(id)` and `creatorOf(keyOf(id))`;
   `ReceiptVotes.tallyOf(id)` (and its `previous` deployments); the skill's machines
   (`EnclaveAdmitted` with role `skill:<id>`), their ledger topics, the `revenue` lines whose
   consensus timestamp is in `[from, to)`, and each line's transaction on the mirror node.
3. Apply rule v1 (`ops/src/rewards/epoch.ts`, `planEpoch`, a pure function) to the message's
   `pool.balance`, `reserve`, `shareBps` and `cap`: the shares must match the message, and the
   transfer `transferTxId` must credit exactly the `payouts`.

Two inputs move with time and are read once, when the epoch is planned: the platform's balance and
the tallies. The message records both, so a recompute after more votes still checks the arithmetic
and the window's paid calls; the tallies at that moment are recorded, not proven.

## 5. Limits (said plainly)

- **A platform script, not a contract.** The pool is paid by the platform account's key, run by
  us. It is verifiable after the fact (every input and output is on Hedera), not enforced by code
  on chain. A contract that holds the platform's share and pays by rule is the next step.
- **One creator per skill.** The share goes to the account `SkillRegistry` records as the skill's
  creator; co-authors share it among themselves.
- **Votes only by payers.** Only someone who paid for a call can vote, once per paid receipt. Votes
  can still be bought by paying for calls; the weight needs paid calls in the epoch too, and a
  creator's own payments do not count as calls, but a creator could pay through another account.
  The cap (5 USDC per epoch by default) bounds what such a game can win.
- **Ours excluded.** No account of the team or the platform is ever paid by the pool.
- **The window ends at "now"** on the machine that runs the script (seconds); a line written in the
  same second as the run may fall in the next epoch.
- **Both live skills are ours**: epoch 1 (one vote, by our own test wallet) paid nobody and says so on
  chain; outside creators' skills are the ones the pool pays.
