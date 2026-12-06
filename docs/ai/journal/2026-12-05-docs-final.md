# 2026-12-05, lane "docs-final": the judges' documents brought to the live testnet state

**Asked:** once the product ran on Hedera testnet (PRs #86 to #92) and Florent's front was the site
(PRs #93 to #95), bring every judge-facing document to what is true now, with each fact checked on
the chain or in the code, and fix what the checks find. Branch `docs/status-final`, from `main` at
`8121bd7`, rebased on `7190df8` after PR #96 (Florent's console scene). Workflows: [`../prompts/wf-docs-live.js.txt`](../prompts/wf-docs-live.js.txt),
[`../prompts/wf-stale-docs-sweep.js.txt`](../prompts/wf-stale-docs-sweep.js.txt),
[`../prompts/wf-verify-doc-fixes.js.txt`](../prompts/wf-verify-doc-fixes.js.txt).

## How it ran

1. **`docs/status.md` and the team's submission draft** (`wf-docs-live`): one writer per document,
   then a skeptic who checked every claim, count, id and link on the mirror node (11 corrections to
   the status page, 10 to the draft), then the fixes.
2. **The sweep** (`wf-stale-docs-sweep`): three readers over three slices (the top documents; the
   test reports, the runbook and `docs/contracts/`; every other README and the pages' own words in
   `web/src`, `front/src` and `packages/cli/src`), 177 files read, 103 findings; one skeptic per
   slice re-checked each on the chain or in the code: 71 confirmed, 26 amended, 6 refuted. The lead
   applied the 97 by exact replacement (91 applied; the 6 others were the same lines found twice).
   The skeptics also listed 25 statements the readers had missed.
3. **The missed ones** (`wf-verify-doc-fixes`): 23 of the 25 (one was the same line as another,
   one was already covered) went to three more skeptics before any was applied: 13 confirmed, 10
   amended, none refuted; all applied. Two of them (the `hbar-fee` lines of
   `docs/contracts/data-seller.md` and `skill-machine.md`) were completed by the lead to say that the
   kit's look-up is fixed for the next images (below), and the deploy README's `--offline` and send
   examples were moved to route C after the skeptic's note.
   A script then checked every relative link and anchor of the 38 changed documents: none broken.
4. **The lead's own checks and fixes**, below.

## Facts checked by the lead (December 5)

- **Hedera charges the gas used, not 80 % of the limit:** `dca-5`'s swap of 04:24 UTC had a 1,500,000
  limit, used 997,533, and its sender was debited exactly 997,533 × 195 tinybars; its first top-up
  used 944,478 of its 1,000,000 (mirror node, `contracts/results` and `transactions`). The old
  "charged at least 80 %" lines of `docs/guarantees.md` are corrected.
- **MRCONFIGID on Phala Cloud is dstack's version 3:** read in the Intel quotes of the AI gateway,
  the data seller and `trapped-demo`'s machine (two Phala nodes, dstack 0.6.6): `0x03`, then 32
  bytes that are not the compose hash, then zeros. `DcapOutput.composeHashFromConfigId` accepts only
  version 1 (`0x01`, the compose hash, zeros), so route A, as written, refuses Phala's machines.
  Route C is unaffected. Documented in `guarantees.md`, `spikes.md` (S2) and the README.
- **Blocky402 settled every x402 payment:** its `/supported` gives fee payer `0.0.7162784` for
  `hedera:testnet`, the payer of every settlement read.
- **Hedera's status page** announces no testnet maintenance (test S0, read at 13:50 UTC).
- **The failed transactions on account `0.0.7314364`** at 13:09 to 13:32 UTC were not ours: that
  account is the public relay's (it pays for everyone's EVM transactions); their senders are other
  accounts. `dca-5` kept buying.

## Code fixed (each with a test that fails without the fix, except the last)

- **`admit.ts` never exited.** It printed its result and kept running: the operator's Hedera client
  (`createAdmissionWrites`) was never closed, and the SDK client's 24-hour address-book update
  timer (set when the client is built, cleared by `close()`) keeps Node's event loop alive (the
  final review found the timer; grpc-js unrefs its sessions). Every admission of December 4 and 5 hung after its result (eight processes found and stopped,
  their admissions all complete). The writes adapter gets `close()`, which `admit.ts` calls after
  printing (`enclave/deploy/test/closeClient.test.ts`). Checked with a probe of the same client: a
  free receipt query, then exit in 3 s with `close()`, still alive at 45 s without it.
- **A machine never found its funding on testnet** (`findFunding`, `enclave/kit/src/hedera.ts`):
  testnet's mirror node answers an unbounded `order=asc` query with an empty page and a link that
  starts in 2024, which the kit does not follow, so no machine wrote its `hbar-fee` line (the
  gateway's and the data seller's ledgers have none). The look-up now starts at the account's
  creation (`created_timestamp`), where the operator's funding made the account; checked live on
  three accounts (the first transaction is the operator's 25 HBAR). Deployed with the next images.
- **`init` could not complete a wallet funded at the portal's faucet** (`funderOf`,
  `packages/cli/src/init/funding.ts`): the same empty page, so "its funder is not known yet" at
  every run. Same fix (`packages/cli/test/funderOf.test.ts`). The demo credit path was not affected
  (the faucet names the funder).

- **`admit.ts --wait-identity` could lose a sent admission's result:** a failed `/attestation` poll
  or identity read threw before the result was printed; a failed poll is now retried and a failed
  identity read is reported (`erc8004`, not ok). No test covers it (the final review's finding).

## On the chain

- **The verdicts of the three machines replaced in place** still read 100 on ERC-8004's validation
  registry although their keys were revoked. `EnclaveRegistry.withdrawValidation` (anyone may call it
  for a key no longer admitted) was called for each, by the operator account, at 13:43 UTC: three
  transactions, 78,859 gas each; `getValidationStatus` then reads 0 with the same tag for #279, #281
  and #287.

## Tests

`pnpm typecheck` passes; `pnpm test`: 23 packages, 2,925 Vitest tests passed, 14 skipped, none
failed (this Mac, Docker running).

## Decisions left to the team

- **Florent's hero line** on the landing said "unless the chain checked the machine first"; under
  route C our verifier checks the quote, so it now says "unless the machine was verified and its
  proof made public on Hedera first" (and Sealy's demo steps likewise). Florent may reword it.
- **How Florent wrote `front/`** is his to state in [`../README.md`](../README.md).
- **After the filming:** the next fleet host image (more gas for an agent's first top-up, the kit's
  funding fix) and `video-cut` 1.0.1; rebuilding the host stops the live agents.
- **Route A** needs dstack's version 3 MRCONFIGID understood, in a new `EnclaveRegistry`.
