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
- `docs/limits.md`, `README.md`.

## Decisions to check

- **50 % venue gap on testnet.** The alternative was to drop V1 from the routes. The agent takes the
  venue that gives more, and the vault's floor and the minimum output still hold.
- **The 72-hour history stays.** A 24-hour rule was tried, then reverted once the real cause was
  found. With the fix the agent sees 6 days.
- **The deployed fleet host is `main` minus the top-up gas.** It has the history fix. The next
  rebuild of the host takes the gas too. It was not redeployed tonight, so the overnight agent keeps
  its hours.
- **The demo owner sent its agent 0.05 USDC outside the vault, once,** to associate the token. That
  is 3 AI decisions. Later top-ups go through the vault under its cap.

## Still open

- The team's other accounts for I12 (`team`: 4 of 5).
- A paid inference call through the bridge, the data seller's AI summary bought from its earnings,
  the HOL directory, and the site on the VPS: runbook steps 10 to 13, after the filming (JB).
