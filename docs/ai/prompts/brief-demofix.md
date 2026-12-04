# Brief of lane `demofix` (branch fix/demo-readiness)

## Folders you own
`enclave/skill-base/src/` (the plan purchase and the split), `packages/cli/src/mcp/fleet/` (names and the plan's cadence), `enclave/kit/src/` (machine boot: the USDC association), `docs/runbook-testnet.md`, the docs lines of these (`docs/contracts/skill-machine.md`, `fleet-tools.md`), and your journal `docs/ai/journal/2026-12-04-demofix.md`. Another agent edits `packages/sdk/src/textFilter.ts`, `packages/sdk/src/receipts.ts` and `enclave/deploy/src/skillComposeCheck.ts`; another runs contract invariant tests: keep to your folders.

## What to do
The second local rehearsal (`docs/rehearsal.md` § 5, journal `docs/ai/journal/2026-12-04-rehearsal2.md`, requests to the lead) found what the demo would trip on:
1. **B15, video-cut's first plan:** on its first call the skill machine has no USDC (the client's payment settles after the run), so its plan purchase fails, it uses the fallback plan, and with the split on the net amount and no plan cost it shares the whole price, so it never keeps the 0.015 a plan costs. Fix: when the plan purchase failed for lack of funds, keep the plan's price out of the split (the machine keeps it for its next plan), say it on the ledger line and in the docs; test that the second call buys the AI plan. Also in the runbook (step 8): fund the video-cut machine with 0.10 Circle USDC after its admission, so even the first call buys the AI plan.
2. **B13, agent names:** `fleet_plan` names agents from the local `agents.json` only, so a second workstation or a fresh `init` reuses `dca-1` and the indexer then hides the older live agent. Read the owner's existing names from `GET <apiBaseUrl>/api/fleet?owner=<0.0.x>` too (when reachable; never fail the plan on it).
3. **B14, USDC association at boot:** a machine's first x402 payment makes the facilitator pay the USDC auto-association (0.43 HBAR instead of 0.009). At boot, after its funding, the machine associates Circle USDC with its own account (paid by itself), once; test it with the kit's fakes; say the cost.
4. **The AI agent's cadence:** an AI Smart DCA+ launched "every minute" drafts an AI top-up cap of about 71 USDC for 3 days and gives the vault that allowance. Make `fleet_plan` default an AI agent to every hour, refuse or clearly warn (in the I15 dialog's text) above a sane AI budget, and say the total AI cost in the draft.

Tests for each; root typecheck and tests green; few grouped commits; worktree clean.

## Security focus (for the review)
The split still pays the creator, operator and platform exactly what the chain says on the net amount; the kept plan price cannot grow without bound; the names read from the API are validated and never trusted for anything but avoiding a clash; the association is paid by the machine itself and runs once.
