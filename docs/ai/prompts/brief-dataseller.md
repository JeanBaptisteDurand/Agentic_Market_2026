# Brief of lane `dataseller` (branch feat/data-seller)

## Folders you own
`enclave/data-seller/` (package `@am/data-seller`, role `data-seller`), `docs/contracts/data-seller.md`, and your journal `docs/ai/journal/2026-12-04-dataseller.md`. If the fleet tools or the panel need a line to list this template, write it under "Requests to the lead".

## What to build
Spec S6 § 2 ter (read it entirely, and S6 § 4 bis and § 7), with S2 § 1 for the kit. The sentence: "*Launch an agent that sells a Hedera price snapshot to other agents for 0.02 USDC a call, and pays for its own AI.*" Decision taken by the lead: it runs in **its own admitted machine** built on the enclave kit (like the gateway), not inside the fleet host.

1. **A machine on the kit** (`createMachineFromEnv` with role `data-seller`, `machine.start()`: funding line, ledger, admission, operator, ERC-8004 identity with `agentWallet` = the machine account, which is also its x402 `payTo`). Reuse the kit's x402 PaymentGate (with its replay guard), receipts and ledger writer; never re-implement them.
2. **`GET /v1/snapshot`** paid in x402 "exact" (Circle USDC `0.0.429274`, 0.02 USDC, the `bazaar` discovery extension in every 402 answer), also reachable sealed. Each paid call: read Chainlink HBAR/USD and Supra pair 432 (age of each price), SaucerSwap V2 (QuoterV2) and V1 quotes for 1 USDC → HBAR, **the pool-versus-market gap** (about 47x on testnet) and **the V1-V2 gap**; reuse the fleet host's chain readers (`enclave/fleet-host/src/chain/*`, import them; if they are not exported, export them rather than copying). Answer JSON signed by the machine's in-memory key (EIP-191 over the sdk canonical JSON), with the facts, their sources and times, and a one-sentence **factual** summary.
3. **The summary is bought from our gateway** in x402 (0.015 USDC, sealed call to `/v1/chat/completions`, gateway key read from EnclaveRegistry, I16 payTo check before paying), at most once every N minutes and cached, so one AI cost spreads over several sales. Use the same gateway client code as the fleet host's AI decider and the skill base's plan purchase (import; do not copy). A filter refuses any summary that says buy, sell, or gives advice ("data, not advice"); the fallback is a summary built from the numbers.
4. **The books** (`ledger-<agent>`, sdk ledger line schema, written by the machine's own account): one revenue line per paid call (with the payer, for the I12 classification), one cost line per AI purchase, HBAR fees, the declared off-chain VM cost.
5. **Adaptive** (Hedera's "Adaptive agent" idea): if its USDC balance falls under a floor, it raises its price by a fixed step (up to a cap) or stops selling cleanly with a 503 that says why; all of it on its ledger. Its AI purchases are capped per day.
6. **Discovery**: the `bazaar` extension; its ERC-8004 card (`/.well-known/agent-registration.json` served by the machine, sdk schema); list what the discovery generator (`services/well-known`) needs to include it.
7. Its compose and image with the deploy lane's compose builder and I14 checks; `docs/contracts/data-seller.md` with the routes, the answer format and examples.

Tests (offline, mocks for dstack, Hedera, the facilitator and the gateway): a paid call returns signed facts that verify; a stale or missing oracle is reported as such, never invented; the summary is bought once per window and reused; an advice-like summary is refused; the payTo check refuses a wrong gateway before signing; the ledger gets one revenue line per call and one cost line per AI purchase; the adaptive price step and the clean stop.

## Security focus (for the review)
The price cannot be lowered by the caller; a payment cannot be replayed; the key never leaves memory; the AI spend is capped and obeys I16; the answer never contains advice; every on-chain read is bounded and its failure is reported, not hidden; no keyed RPC URL in the image.
