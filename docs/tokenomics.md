# Tokenomics: who earns what in the open market

Sealy (technical name `sealcell`) is an open market: anyone can publish a sealed skill, every paid
call is split on Hedera, and a review only exists if it stands on a real payment. On top of the
per-call split, a **creators' pool** pays, every epoch, from the platform's own share: the verified,
best-voted skills that were used, and the validated agent templates whose agents paid for AI
decisions (rule v2). This page says what is live on Hedera testnet, what is not, and how anyone can
check an epoch without trusting us.

Everything here is **Hedera testnet**, Circle USDC (`0.0.429274`, 6 decimals). There is no token of
our own: "paid in tokens" means paid in Circle USDC, an HTS token.

## 1. What is live

| Piece | Where | Live on testnet |
|---|---|---|
| Anyone publishes a skill (`docs/creators.md`, and the site's Publish page, `/publish`); the verifier marks each version `verified` or `flagged` | `SkillRegistry` (`0.0.11735602`) | yes: `trapped-demo` (flagged) and `video-cut` (verified) |
| Every paid call is split **85 % creator, 10 % operator, 5 % platform**, in one HTS transfer made by the skill's own sealed machine | the machine's account, its ledger topic (`docs/contracts/skill-machine.md`) | yes: `video-cut` paid calls |
| Votes bound to paid receipts: only the payer can vote, once per paid receipt signed by the admitted machine, rating 1 to 5, weighted by the amount paid | `ReceiptVotes` (`0.0.11735603`) | the contract, yes; **one vote so far** (December 5, 17:50 UTC: 5/5 on `video-cut`, by our own test wallet that paid for a cut, [the vote](https://hashscan.io/testnet/transaction/0x846144659c3cccd9df7b37e44c4d60c49f3fe2c3124e67e25998542ee1893495)) |
| The creators' pool, rule v1 (skills) | `ops/scripts/rewards-epoch.ts`, `rewards-epoch` messages on the `skills` topic (`0.0.11735631`) | **epoch 1 recorded under rule v1** (December 5, 17:50 UTC, [its message](https://hashscan.io/testnet/transaction/0.0.11735479-1796493053-472598720) on the `skills` topic): nothing paid, since its only eligible skill, `video-cut`, is ours |
| The creators' pool, rule v2 (skills **and agent templates**) | the same script (rule v2 from December 5), the public list [`deployments/template-creators.hedera-testnet.json`](../deployments/template-creators.hedera-testnet.json) | the script and its dry run against testnet, yes (§ 6); **no epoch recorded under rule v2 yet**. Every template today is ours (Smart DCA+, the Sentinel, the threshold order), so a template creator is paid nothing until an outside creator's template ships in an admitted fleet host and its agents pay for AI decisions |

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

## 2. The creators' pool, rule v2

The platform account receives the 5 % of every paid call. Part of that money, which the market
generated, goes back to the creators: of the skills that are verified, used and well rated (rule v1,
unchanged), and of the agent templates that are validated and used (added by rule v2). One epoch is
one run of the script; its window starts where the previous epoch stopped. Epoch 1 was written
under rule v1 (skills only); every epoch after it is written under rule v2.

**The pool.** The platform account's Circle USDC, minus a reserve, times a share, capped:

```
pool = min( REWARDS_MAX_USDC , max(0, balance − REWARDS_RESERVE_USDC) × REWARDS_POOL_SHARE )
```

Defaults: reserve 0, share 0.5, cap 5 USDC. Rounded down to the base unit.

**The split.** The pool is cut in two parts, each shared out on its own:

```
templates' part = pool × REWARDS_TEMPLATE_SHARE      (rounded down; default 0.3)
skills' part    = pool − templates' part              (default 0.7)
```

The skills keep the larger part: their calls are what fills the platform account (5 % of each), and
their creators already earn 85 % of each call, where a template's creator earns nothing per use. A
part that nobody earns this epoch (no weighted line in it) **stays in the platform account**: it is
never handed to the other group, so the skills cannot be diluted by an empty templates' side, nor
the other way round.

### The skills' part (rule v1, unchanged)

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

**The shares.** `share = skills' part × weight / total weight`, rounded down, in base units. A skill's share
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

### The agent templates' part (rule v2)

An agent template is a recipe the fleet host runs (`enclave/fleet-host/recipes/`: Smart DCA+, the
Sentinel, the threshold order). Anyone can write one; our admins review it, and once a fleet host
image that ships it is admitted on Hedera, its agents run in the sealed host.

**Validated.** A template is validated when, at the time of the epoch, **an agent of it was
registered on its `AgentVault` by a fleet host key that `EnclaveRegistry` admits now** for
`fleet-host`. The vault itself checks at `registerAgent` that the host signing the birth certificate
is admitted, and records `AgentRegistered(agent, host, templateHash, …)`; the epoch reads those
events on every vault of `AgentVaultFactory` and asks `EnclaveRegistry.isAdmitted(host, "fleet-host")`
now. So the recipe ships in a host image that is admitted today: a host whose admission expired or
was revoked validates nothing. The template is named by its id, `templateHash = keccak256(id)`.

**Used.** A template is weighted when its agents **paid for AI decisions in the window**: a
`revenue` line on the gateway's ledger topic (every machine ever admitted for `inference`) whose
consensus timestamp is in the window, settled on the mirror node exactly as the skills' calls (the
transaction succeeded and moved the amount from the agent to the gateway), **and** whose receipt
hash is an AI decision in that agent's own journal (`journal-<agent>`, a `decision` with `aiModel`
and `aiReceiptHash`, written by the agent's key). Each receipt counts once. A paid call the agent
did not turn into a decision (refused after payment) does not count. **The creator's own agents do
not count** (an agent whose vault owner is the template's creator account, like a skill creator's
own calls).

**The weight.**

```
weight = paid AI decisions of its agents in the window
```

Templates have no votes: the agents' owners vote with their money (each AI decision is paid in
Circle USDC by the agent, from its owner's vault). Only a template whose agents buy AI decisions
can earn: today Smart DCA+; the Sentinel and the threshold order buy none (and the Sentinel, which
has no vault, is never registered by `AgentRegistered`).

**The shares.** `share = templates' part × weight / total weight`, rounded down.

**The creator.** The public list [`deployments/template-creators.hedera-testnet.json`](../deployments/template-creators.hedera-testnet.json),
reviewed by our admins and kept in this repository, gives each template's creator account (`0.0.x`),
its recipe's file and the review date. A template some agent uses but that is not listed has no
creator (`no-creator-account`); exactly like a skill, a creator who is **one of our accounts**
(`ours`) or whose account cannot receive Circle USDC (`usdc-not-receivable`) is not paid, and the
share **stays in the pool**. The epoch message records the keccak256 of the list's exact bytes
(`templateCreators`), so anyone can check which version of the list an epoch used (`git log` on the
file). Today all three entries name a team account: no template creator is paid.

**One transfer.** A creator with skills and templates gets one credit, their sum.

## 3. One epoch, step by step

```sh
node ops/scripts/rewards-epoch.ts --dotenv .env            # the plan; nothing sent, no key needed
node ops/scripts/rewards-epoch.ts --dotenv .env --send     # pays it and records it
# --templates <file> reads another list of template creators (default deployments/template-creators.hedera-testnet.json)
# REWARDS_TEMPLATE_SHARE=0.3 sets the templates' part of the pool
```

1. Reads the `skills` topic: the next epoch number and its window (`from` = the last epoch's `to`,
   or the topic's first message for epoch 1; `to` = now).
2. Reads the platform account's Circle USDC (mirror node), then every skill ever published on
   `SkillRegistry` (`latest`, `creatorOf`), its tallies on `ReceiptVotes`, its admitted machines on
   `EnclaveRegistry`, their ledger topics, the `revenue` lines in the window and their settlements.
3. Reads the agent templates: the gateway's machines (`EnclaveAdmitted` for `inference`), their
   ledger topic, its `revenue` lines in the window and their settlements; every vault of
   `AgentVaultFactory` (`VaultCreated`), its `AgentRegistered` events, each agent's journal (its first
   topic); `EnclaveRegistry.isAdmitted(host, "fleet-host")` for each registering host; the public
   list of template creators.
4. Prints the plan: the pool and its split; each skill with its status, votes, average rating, paid
   calls, weight, share and recipient; the gateway's lines; each template with its validating host,
   agents, paid AI decisions, weight, share and recipient; the exclusions with their reason.
5. With `--send`: checks once more that no epoch was written meanwhile and that no transfer of this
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
3. For each template in it (rule v2): the `AgentRegistered` events naming its `templateHash` on the
   vaults of `AgentVaultFactory`; `EnclaveRegistry.isAdmitted(validatedBy, "fleet-host")` (true when
   the epoch was planned); each agent's journal (`decision` messages with an `aiReceiptHash`); the
   gateway's `revenue` lines in `[from, to)` paid by those agents with those receipt hashes, and
   their transactions; its creator in the list whose keccak256 is `templateCreators`.
4. Apply the rule (`ops/src/rewards/templates.ts`, `planEpochV2`, a pure function; `planEpoch` in
   `ops/src/rewards/epoch.ts` for an epoch written under rule v1) to the message's `pool.balance`,
   `reserve`, `shareBps`, `cap` and `templateShareBps`: the shares must match the message, and the
   transfer `transferTxId` must credit exactly the `payouts`.

Three inputs move with time and are read once, when the epoch is planned: the platform's balance,
the tallies, and whether a fleet host is admitted. The message records all three (`validatedBy` is
the host found admitted), so a recompute later still checks the arithmetic and the window's paid
calls and decisions; those three are recorded, not proven.

### The message under rule v2

Rule v1's fields, plus: `pool.templateShareBps`, `pool.skillsAmount` and `pool.templatesAmount` (the
split, `skillsAmount + templatesAmount = amount`); `templates`, one line per template (`id`, null
when nothing names its hash; `templateHash`; `creatorAccount` from the list; `validatedBy`, the
admitted host key, null when not validated; `agents`; `paidDecisions`; `weight`; `share`;
`recipient`; `excluded`, one of `not-validated`, `no-paid-decision` (no weight), `ours`,
`no-creator-account`, `usdc-not-receivable` (weighted, share kept)); and `templateCreators`, the
keccak256 of the list file's bytes. The schema (`RewardsEpochV2MessageSchema`,
`ops/src/rewards/message.ts`) checks that each part pays at most its amount and that the payouts are
exactly the paid lines. An example, checked by `ops/test/rewardsTemplates.test.ts` (recomputed from
its own inputs: an outside skill and an outside template paid, ours kept):

<!-- ops schema: RewardsEpochV2MessageSchema -->
```json
{
  "v": 1,
  "type": "rewards-epoch",
  "epoch": 3,
  "rule": "v2",
  "from": "1796508182.000000000",
  "to": "1796594582.000000000",
  "token": "0.0.429274",
  "platform": "0.0.11735479",
  "pool": {
    "balance": "4000000",
    "reserve": "0",
    "shareBps": 5000,
    "cap": "5000000",
    "amount": "2000000",
    "templateShareBps": 3000,
    "skillsAmount": "1400000",
    "templatesAmount": "600000",
    "paid": "1631250",
    "remainder": "368750"
  },
  "skills": [
    {
      "id": "pdf-summary",
      "version": "1.0.0",
      "status": "verified",
      "creator": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
      "creatorAccount": "0.0.7019300",
      "votes": "2",
      "averageRatingX100": "450",
      "paidCalls": 3,
      "weight": "2700",
      "share": "1181250",
      "recipient": "0.0.7019300",
      "excluded": null
    },
    {
      "id": "video-cut",
      "version": "1.0.0",
      "status": "verified",
      "creator": "0x1082686c956d559c41aadb03cc0032240dbe560f",
      "creatorAccount": "0.0.11735545",
      "votes": "1",
      "averageRatingX100": "500",
      "paidCalls": 1,
      "weight": "500",
      "share": "218750",
      "recipient": null,
      "excluded": "ours"
    }
  ],
  "templates": [
    {
      "id": "copy-trader",
      "templateHash": "0xd8c21fd3fc13dc5a5b2e97d1f05d8f14e66f2ea68dc76e6fff24d4c9652d9e93",
      "creatorAccount": "0.0.7019400",
      "validatedBy": "0x52537ab8b324fc0bb0b1da46bfdd2046de9febe5",
      "agents": 2,
      "paidDecisions": 6,
      "weight": "6",
      "share": "450000",
      "recipient": "0.0.7019400",
      "excluded": null
    },
    {
      "id": "sentinel",
      "templateHash": "0xd0716769b9821201d69d150facfd6f46f5fd95ac252f6eccb21b7560a01e078c",
      "creatorAccount": "0.0.11735545",
      "validatedBy": null,
      "agents": 0,
      "paidDecisions": 0,
      "weight": "0",
      "share": "0",
      "recipient": null,
      "excluded": "not-validated"
    },
    {
      "id": "smart-dca-plus",
      "templateHash": "0x7dd3360272eaab6b4b9147e1a35108969131c22e75c9f0985282d77f1031f6ec",
      "creatorAccount": "0.0.11735545",
      "validatedBy": "0x52537ab8b324fc0bb0b1da46bfdd2046de9febe5",
      "agents": 5,
      "paidDecisions": 2,
      "weight": "2",
      "share": "150000",
      "recipient": null,
      "excluded": "ours"
    },
    {
      "id": "threshold-order",
      "templateHash": "0xc7255feb9e2294cc3886fc372cee3605e645f39575002c1a845d96ad32169f65",
      "creatorAccount": "0.0.11735545",
      "validatedBy": null,
      "agents": 0,
      "paidDecisions": 0,
      "weight": "0",
      "share": "0",
      "recipient": null,
      "excluded": "not-validated"
    }
  ],
  "templateCreators": "0x62342535d4a302ff1d8971889533d1238f1a89d8b9fc7809bddd1f25424f4f86",
  "payouts": [
    {
      "account": "0.0.7019300",
      "amount": "1181250"
    },
    {
      "account": "0.0.7019400",
      "amount": "450000"
    }
  ],
  "transferTxId": "0.0.11735479-1796594583-000000000"
}
```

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
- **Templates: the list is a file, reviewed by people.** A template's creator is who our admins
  wrote in `deployments/template-creators.hedera-testnet.json`, not something a contract proves; the
  epoch records the file's hash, and its history is in git. A registry contract for templates (like
  `SkillRegistry` for skills) is the next step.
- **Templates: only AI decisions weigh.** A template whose agents buy no AI decision (the Sentinel,
  the threshold order) earns nothing under rule v2, however much it is used. Its vault spends could
  weigh in a later rule. A creator could also run agents of its own template from another account;
  the cap bounds what that wins, and each such decision costs a real AI call.
- **Templates: validated = admitted now.** The fleet host must be admitted at the time of the epoch;
  an epoch planned while the host's admission has lapsed (8 days, renewed by the operator) shows the
  template `not-validated`, even if its agents ran in the window.
- **The window ends at "now"** on the machine that runs the script (seconds); a line written in the
  same second as the run may fall in the next epoch.
- **Both live skills and all three templates are ours**: epoch 1 (one vote, by our own test wallet)
  paid nobody and says so on chain; rule v2's dry run (§ 6) pays nobody either. Outside creators'
  skills and templates are the ones the pool pays.

## 6. Today's dry run (December 5, 22:03 UTC, read-only, no key)

`node ops/scripts/rewards-epoch.ts` against Hedera testnet planned **epoch 2 under rule v2**: window
from epoch 1's end (`1796493046`, 17:50 UTC) to the run (`1796508182`); the platform account holds 0.00475 USDC, so the pool
is 0.002375 USDC (skills 0.001663, templates 0.000712). Skills: `trapped-demo` flagged, `video-cut`
had no paid call in the window. Templates: the gateway wrote 24 settled revenue lines in the window;
`smart-dca-plus` is validated (5 agents, registered by 3 fleet host keys, one admitted now) but its
agents paid for no AI decision in the window (their 10 paid decisions are all before it); the
Sentinel and the threshold order are not validated (no `AgentRegistered`). All three are ours
anyway. **Nothing paid**; the whole pool stays with the platform. The full output is in
`docs/ai/journal/2026-12-05-tplpay.md`.
