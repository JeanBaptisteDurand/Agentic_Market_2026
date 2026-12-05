# Architecture, on one page

The detailed version, with every flow (F1 to F10) and every invariant (I1 to I18) and its test, is the pre-event plan [`specs/plans/ARCHITECTURE.md`](specs/plans/ARCHITECTURE.md) (in French). The wire formats between pieces are in [`contracts/`](contracts/README.md). This page is the English summary of what the code on `main` does. Where each invariant is enforced and which tests prove it: [`invariants.md`](invariants.md). **The product runs on Hedera testnet since December 4 and 5** (route C, [`status.md`](status.md#live-on-hedera-testnet)): the four flows below have run there, the private inference call both as a replay of an agent's request through the bridge and, on December 5, from OpenCode installed by the one-line installer and from Claude Code 2.1.337 in print mode (its interactive mode ran on the local network only). Before that, they ran on a local Hedera network with stand-ins for Intel, the model provider, SaucerSwap and the oracles ([`rehearsal.md`](rehearsal.md)). How each boundary was attacked: [`security-review.md`](security-review.md).

## The pieces

```
 DEVELOPER'S WORKSTATION                       SEALED MACHINES (Intel TDX, Phala Cloud, dstack 0.6.6)
 ───────────────────────                       ─────────────────────────────────────────────────────
 Claude Code / OpenCode                        ┌ gateway (role inference)  ── pinned TLS ──► model provider
   │ OpenAI or Anthropic API                   │   checks the provider's GPU attestation        (confidential GPU)
   ▼                                           │   sells credit packs in x402
 bridge  `sealcell up`  ── HPKE-sealed HTTP ──►┤
   answers local clients with its token only   │
   checks the machine and payTo on Hedera      ├ skill machine (role skill:<id>), e.g. video-cut, trapped-demo
   pays (capped wallet), checks receipts       │   gate: x402 or prepaid credit, /in, /out, receipt, split, buys AI plan
   counts bytes sent per destination           │   worker: creator code + ffmpeg, NO network
 MCP server  `sealcell mcp`  ── sealed ───────►┤
   skill_* · fleet_* · wallet · proofs         ├ fleet host (role fleet-host)
   fleet spends: confirmation dialog (I15)     │   agent keys born inside; recipes: Smart DCA+, Sentinel,
   signs with the separate owner wallet,       │   threshold order (+ green light); buys AI decisions in x402;
   launches included                           │   takes only launches signed by the vault's owner
 "Online agents" pane (claude-plugin)          └ data seller (role data-seller)
   reads the API and the mirror node;              sells a DeFi snapshot in x402, buys its AI summary
   calls MCP tools; no key, no signature
        │                                                   │ every machine: own Hedera account,
        │ (owner wallet signs)                              │ ledger-<machine> HCS topic, ERC-8004 identity
        ▼                                                   ▼
 ═════════════════════════════════════  HEDERA TESTNET (chain 296)  ═════════════════════════════════════
  EVM   EnclaveRegistry (admission by role, 8 days; ERC-8004 validation verdict) · SkillRegistry · ReceiptVotes
        AgentVault per owner (caps, routes and their price floors, guardian, soft limit; no custody) · AgentVaultFactory
        not ours: ERC-8004 registries · Chainlink and Supra HBAR/USD · SaucerSwap V1 and V2 · Automata DCAP (route A)
  HTS   Circle test USDC 0.0.429274 (x402, top-ups, AI) · SaucerSwap test USDC 0.0.5449 (swaps)
        HIP-336 allowances: owner → vault (the network refuses more than the budget)
  HCS   machines · skills (HCS-2) · verify · ledger-<machine|agent> · journal-<agent> · orders-<agent>
        Hashgraph Online directory: HCS-10 registration + HCS-11 profile (HCS-1 file) per listing,
        written by ops/scripts/register-hol.ts with a separate HOL account (never a machine key)
  x402  "exact" scheme on Hedera through a facilitator: one payTo, fixed price
 ════════════════════════════════════════════════════════════════════════════════════════════════════════
        ▲ mirror node (REST) and JSON-RPC relays (Hashio), read only
 OUR SERVER (VPS, behind Caddy)
  indexer `services/api` (/api/fleet, /api/agents, /api/machines, /api/skills, /api/ledger, revenue in 3 classes, I12;
          a revenue line counts only once the mirror node shows its settlement)
  site `front/` (landing, the Chat with its sealed AI, Technology, Publish, the Proofs page: machines, store, agents,
       templates, data seller, trapped page, measurement; /install.sh) and `web/` (/.well-known/, every other path;
       one origin, one Content-Security-Policy) · verifier (builds skill images from source)
  demo services: faucet (demo credit, I12) · demo-runner (the "Try it" button; relays and pays the Chat's sealed answers) · fake attacker (marked values only)
  discovery files `/.well-known/` (services/well-known)
```

## Four flows

**A private inference call** (F2). `init` creates a capped wallet and the bridge's local token (a 0600 file; OpenCode reads it by a file reference, and `sealcell claude` passes it to Claude Code). OpenCode or Claude Code calls the bridge on `127.0.0.1` with that token; any call without it gets 401. The bridge reads `EnclaveRegistry`: is the gateway's key admitted for `inference`? (It reads it again at least every 10 minutes.) It takes the gateway's HPKE key from the chain, never from the machine. It reads the gateway's signed `/model-attestation` (the GPU check). The bridge seals the request. On a 402 it checks that `payTo` is the admitted key, the ERC-8004 `agentWallet`, and the very machine it verified and sealed to (I16), and that the price fits the caps (I11). Then it buys a pack of 10 size units in x402, or pays a large call alone at its size price (one unit per started 1 MB + 16 KiB, up to 12 MB). The gateway opens the request, counts its units on the bytes it read, checks its daily provider budget, forwards it to the verified provider, signs a receipt and writes a ledger line on HCS. The bridge checks the receipt against the admitted key. If the answer is lost on the way, the bridge sends the same sealed bytes once more and the gateway serves its kept answer, with no second charge.

**A sealed skill run with the split** (F4). `skill_run video-cut` in the MCP server checks the skill machine's admission for `skill:video-cut` and its `payTo`. It first buys a one-call prepaid credit from the gate (`POST /v1/credits`, x402, 0.05 USDC, settled at once, before any upload), then seals the files with the credit's token, so the run is not bound to the payment's validity window on Hedera (about two minutes). The gate writes the files to `/in`, buys an editing plan from the gateway (0.015 USDC, its own on-chain cost), and starts the network-less worker (`/in` to `/out`). It seals the result for the payer, signs the receipt, keeps the plan's cost and pays what is left 85 % to the creator, 10 % to the operator and 5 % to the platform in one Hedera transfer (0.02975, 0.0035 and 0.00175 USDC for `video-cut`). The split is enforced by the machine's attested code, not by a contract. It writes revenue and costs on its ledger topic. If the machine cannot afford the plan (its first call, before any payment settled), it renders a fallback plan and keeps one plan price out of that call's split for the next one. The MCP server writes the output files locally; only paths, sizes and hashes go back to the model.

**An agent's turn with its vault** (F7). At launch the MCP server quotes each allowed SaucerSwap route and sets its price floor at half the pool's rate. The owner, after the confirmation dialog, creates a vault with the rules (caps per token, allowed swap routes with their floors, end date); a floor can only be raised afterwards. The owner associates the tokens, gives two HIP-336 allowances and publishes `set-rules` on the agent's orders topic. The MCP server signs the launch with the owner's key; the fleet host checks that signature against the key the mirror node shows for the vault's owner (at most 3 live agents per owner, an optional allowlist), creates the agent key in memory and signs its birth certificate. The vault accepts the key only with that certificate (I6). Each turn (Smart DCA+: hourly), the agent reads Chainlink and Supra and refuses to act if they disagree by more than 3 % or are older than 3 h. It may buy its AI decision from the gateway. It quotes both SaucerSwap venues at every turn, skips a turn whose pool pays under the floor, and calls `swap` on the vault. The vault checks the caps, the route, the floor and the minimum output (I7), pulls the amount from the owner's allowance and sends the output to the owner. The decision and its reason go to the agent's journal on HCS. The pane shows them. Pause, stop and allowance cuts work without the fleet host (I8).

**An admission** (F1). The machine boots on dstack 0.6.6 with a compose that has no SSH container and keeps its logs inside (I14). It creates a secp256k1 key (its Hedera account and receipt key) and an X25519 key (HPKE). It asks dstack for a quote with `REPORTDATA = sha256(address ‖ HPKE key ‖ role)`. The operator funds the account (25 HBAR). Route A: `admit(quote, …)` and the contract verifies the quote through Automata, reads the measurements, checks they are allowed for the role and the compose hash, and records the key for 8 days. Route C: our verifier checks the quote off-chain, replays the event log to the compose hash, signs the admission, and publishes the quote on the `machines` topic. After its funding and before it takes any paid call, a machine that is paid in x402 associates Circle USDC with its own account once, so the facilitator never pays that association. The machine then registers its ERC-8004 identity and gets a validation verdict from `EnclaveRegistry`. Optionally, the team lists it in Hashgraph Online's directory with a separate account whose profile names the machine as the payee.

## Trust boundaries

| Who checks | What | What it does not cover |
|---|---|---|
| **Hedera** (contracts, token service, consensus) | Which machine keys are admitted, for which role, until when (`EnclaveRegistry`); which skill image was approved (`SkillRegistry`, I13); every agent spend against the owner's rules, the price floors included (`AgentVault`, I6, I7, I17, I18); the total budget (HIP-336 allowances); one vote per paid receipt (`ReceiptVotes`, I10); the order and timestamps of every journal and ledger line (HCS) | In route C, the quote check is done by our verifier off-chain: Hedera then trusts our verifier key. Off-chain costs on the ledgers are declared, not proved |
| **The enclave** (Intel TDX, measured image) | Keys never leave memory; the gateway refuses an unverified GPU (I2); the worker has no network (I3); receipts are signed by the admitted key; agent keys are born inside and certificates signed there | We trust Intel's and NVIDIA's hardware. Physical attacks exist. An attestation proves which image runs, not that the image is bug-free. Requests reach the provider's verified GPU in clear inside pinned TLS |
| **The workstation** (bridge and MCP server, our open code) | Nothing is sent to a non-admitted machine (I1); `payTo` checked before paying (I16); wallet caps (I11); skill hash and generated `SKILL.md` (I4, I5); the bridge serves only callers with its local token; launches signed with the owner's key | The leak counter counts bytes sent from this workstation only; a process of the same user can read the token file |
| **The user** | Confirms every fleet spend in the MCP dialog with a mandatory field (I15); confirms installing or running a `flagged` skill; chooses the rules and the budget | The dialog can be answered by the user's own automation; the vault and the allowances still cap the spend |
| **Nobody needs to trust** | The pane: it reads public data only, holds no key and signs nothing | It only warns while a Claude Code session is open |
