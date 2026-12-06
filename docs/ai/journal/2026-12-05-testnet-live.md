# 2026-12-05, the lead's night on Hedera testnet ("testnet-live")

- **Asked:** run the runbook to the end on Hedera testnet (JB, December 4 to 5: "go to the end of
  the idea, do everything"): both skills, an agent that really decides overnight, a paid call of each
  machine, and what JB needs to film in the morning.
- **Branch:** `deploy/testnet-live`, from `main` at `300d0f6` (after #88). Everything below ran
  against Hedera testnet and Phala; every link is in the README's "Live on Hedera testnet" table.

## What ran

1. **`trapped-demo`, end to end.** The verifier built and pushed the worker image
   (`sealcell-workers@sha256:93bd3842…`), published the skill, and set it `flagged`
   ("reads a .env file, attempts network (demo, harmless)"). Then `AllowImage` and the route C
   admission of its machine (ERC-8004 #284). Then one sealed run through the demo runner: 0.01 USDC
   paid, the skill read the fake `.env`, tried to send it out, and 0 bytes left ("network unreachable
   (name not resolved)"). The same skill run the usual way sent the three fake keys to the attacker
   (87 bytes).
2. **`video-cut`, end to end.** Its worker image build went past the verifier's 15-minute limit
   under emulation (`VERIFIER_BUILD_TIMEOUT_MS`, new). Its machine did not start on `tdx.small`:
   the worker asks 1.5 CPUs and Docker refused ("Range of CPUs is from 0.01 to 1.00"), so it runs on
   `tdx.medium`. Verified, published, admitted (#288), and given its 0.10 USDC float. Then a paid run
   from the CLI's own `skill add` and `skill run`: 0.05 USDC, the receipt checked, a 30-second
   1280×720 promo cut from two clips.
3. **A snapshot bought from the data seller** with the CLI's x402 payer: I16 checked for the role
   `data-seller`, 0.02 USDC settled, the machine's signature and its `x-receipt` checked. The summary
   came from the numbers ("not enough USDC yet to pay for an AI summary").
4. **`init` from a throwaway config folder:** the local demo credit service gave 1 HBAR and
   0.50 USDC, the account was completed, and both proofs printed ✓ (the gateway admitted on
   Hedera, the GPU link).
5. **The vault refused a spend on chain** (`fleet_test_vault` on `dca-1`: `CONTRACT_REVERT_EXECUTED`,
   "AgentVault: over daily cap"). Then **`fleet_stop` with allowances to 0** ("Stopped · HCS ✓ ·
   vault ✓ · allowances set to 0").
6. **The overnight agent, four launches to get one that can decide:**
   - `dca-1` and `dca-2` skipped every turn: "Only 37.2 h of price history (need 72.0 h)".
   - Run locally, the same reader found 6 days of rounds. The host had remembered one failed
     `getRoundData` (a relay's rate limit) as a round that does not exist, and stopped every later
     walk there. That is fixed in this branch: a failed read is read again at the next refresh. The
     fleet host was rebuilt (`sealcell-fleet-host@sha256:ccea84ca…`), updated in place and admitted
     again (#287).
   - `dca-3` then saw the true 7-day average (price 14.65 % below it). It skipped because
     SaucerSwap's V1 and V2 test pools differ by 26.7 %, above the recipe's 25 %. `fleet_plan` now
     sends 50 % (`SMART_DCA_VENUE_GAP_BPS`).
   - `dca-4` planned a buy on V2. Its first top-up of Circle USDC for the AI decision ran out of gas
     (495,848 of 500,000): the agent's first Circle USDC also associates the token with its account.
     `GAS.topUp` is now 1,000,000. The deployed host still has 500,000, so the owner sent `dca-4`
     its first 0.05 USDC directly, which associated the token.

## Files written

- `enclave/fleet-host/src/chain/priceHistory.ts` and `test/chain.test.ts`: a failed round read is
  not remembered. The new test makes one read fail with a 429, checks that the history is cut, then
  checks that the full 7 days come back two refreshes later. It fails without the fix.
- `enclave/fleet-host/src/host/executor.ts` and `test/registerGas.test.ts`: `GAS.topUp` is 1,000,000.
- `packages/cli/src/mcp/fleet/plan.ts` and `test/thresholdPlan.test.ts`: Smart DCA+ is launched with
  `maxVenueGapBps` 5000.
- `services/verifier/src/cli.ts`, its README and `.env.example`: `VERIFIER_BUILD_TIMEOUT_MS`.
- `skills/trapped-demo/manifest.json` and `skills/video-cut/manifest.json`: the final manifests.
  Their exact bytes are the hashes on `SkillRegistry`.
- `services/api/config/accounts.hedera-testnet.json`: our public accounts. `team` has JB's two
  portal accounts, the skill creator and the demo owner: 4 of the 5 the indexer asks for. Until the
  other members' accounts are added, `/api/revenue` shows no external figure, as designed.
- `docs/runbook-testnet.md` step 8: the template and `--expected-compose` come from the app-compose
  the deployed machine serves. The runbook's commands give byte-identical files to tonight's.
  `video-cut` on `tdx.medium`; the build limit.
- `docs/guarantees.md`, `README.md`.

## 3 a.m.: the model's reasoning ate its whole answer

`dca-4`'s second turn paid for its AI decision (the top-up gas was no longer the issue) and wrote
"the AI's answer could not be read". The same request was replayed through the CLI's bridge with a
throwaway wallet:
- at `max_tokens` 200: `finish_reason: length`, 200 reasoning tokens, content `""`;
- at 1,500: the same, all 1,500 tokens went to reasoning;
- at 3,000 and 6,000: `stop` after 734 and 440 reasoning tokens, then a valid JSON decision
  (`{"buy":true,"amount":"0.32",…}`), in 4.7 to 10.5 s;
- asking for low reasoning effort did not shorten it (922 tokens).

The agent's decision and the data seller's summary now ask for 6,000 tokens (`AI_DECISION_MAX_TOKENS`,
`SUMMARY_MAX_TOKENS`). The data seller's old 80 was never measured, since no summary had been paid:
its failure is expected from the agent's measurement. Both images were rebuilt from this branch
(`9bcd716`), updated in place and admitted again: fleet host ERC-8004 #311, data seller #310.

The operator's account ran out of HBAR at the second funding (`INSUFFICIENT_ACCOUNT_BALANCE`):
the platform sent it 200 HBAR, and the admission ran again.

Then, VERIFIED on testnet:
- **the data seller paid for an AI summary from its own sales.** Its ledger topic `0.0.11738165`
  has, in order: a sale of 0.02, then 0.015 to the gateway with a receipt, then a sale of 0.02. The
  summary was model-written and passed the facts-only filter;
- **`dca-5` was launched on the corrected host** (vault `0.0.11738299`, journal `0.0.11738304`, #313).
  Its first turn waited: "The 24 h price range is 15.8% (limit 15.0%)", the recipe's own volatility
  rule, kept as it is. Projected from Chainlink's rounds, the range falls under 15 % at the 04:24 UTC
  turn if the price holds.

An independent read-only check (three agents) reported:
- **`video-cut`'s paid run used the AI plan** (3 segments, an exact fit; the fallback gives one
  segment per clip). Its bound of 1,200 is code in the gate image, so raising it means a new gate
  image and `video-cut` 1.0.1, after the filming;
- **the refusal label:** it now reads the cause without the host's "refused by …:" prefix, and a
  failed token call shows as "Refused: token transfer failed", with no barrier named;
- **the tests now include the real failure:** an empty answer with `finish_reason: length` gives no
  decision, and its payment is still reported;
- **still open:** a paid empty decision is written to the journal as "no AI" (no receipt on the
  line). The summary buyer drops `finish_reason`, so a cut but non-empty sentence could pass, which
  is unlikely at 6,000.

## Decisions to check

- **50 % venue gap on testnet.** The alternative was to drop V1 from the routes. The agent takes the
  venue that gives more, and the vault's floor and the minimum output still hold.
- **The 72-hour history stays.** A 24-hour rule was tried, then reverted once the real cause was
  found. With the fix the agent sees 6 days.
- **The deployed fleet host and data seller are `main`** since about 3:15 Paris time (images `sealcell-fleet-host@sha256:538c21c0…` and `sealcell-data-seller@sha256:88a9a284…`, both admitted again), so `dca-4` was stopped and a new agent launched on them.
- **The demo owner sent its agent 0.05 USDC outside the vault, once,** to associate the token. That
  is 3 AI decisions. Later top-ups go through the vault under its cap.

## Still open

- The team's other accounts for I12 (`team`: 4 of 5).
- A paid inference call through the bridge, the data seller's AI summary bought from its earnings,
  the HOL directory, and the site on the VPS: runbook steps 10 to 13, after the filming (JB).
