# Brief of lane `fuzzsol` (branch test/contract-invariants)

## Folders you own
`contracts/test/invariant/` (new: handlers and invariant suites), `contracts/foundry.toml` (only an `[invariant]` profile section if needed), and your journal `docs/ai/journal/2026-12-04-fuzzsol.md`. If a suite finds a real bug, keep the failing case as a named test marked to be fixed (or fix it in `contracts/src/` with a test, in its own commit, if the fix is small and obvious), and write it under "Requests to the lead" with the exact fix and the shrunk call sequence.

## What to do
The vault holds no money but spends the owner's USDC through HIP-336 allowances under per-token rolling caps; the registry admits machine keys. Unit tests and one adversarial audit exist (`contracts/test/*.t.sol`, `docs/ai/journal/2026-12-03-contracts-review.md`, `2026-12-04-contracts-integrate.md`, `docs/invariants.md`). Add **stateful invariant (fuzz) suites** with Foundry (`~/.foundry/bin/forge`, its `invariant` testing; install the contract deps with `forge soldeer install` in your worktree):
1. **AgentVault** (with the repo's HTS mocks): a handler that calls every external function as the owner, the agent, the guardian, a former agent, a stranger and the router, with bounded random amounts, tokens, routes and times (warp). Invariants: the amount spent per token in any 24 h window never exceeds its daily cap; no single operation exceeds its max per operation; nothing is ever paid to a recipient that is not allowed, nor swapped on a route that is not allowed or with a zero minimum; after `kill`, nothing is ever spent again; the guardian can only pause (any other call from it reverts); the owner can always pause, kill and lower caps; only the current agent spends; an approved large request is used at most once and only for its exact terms, before it expires; the vault's own token balance stays zero (no custody) after every call.
2. **EnclaveRegistry**: a handler for admissions (route C signed by the verifier, with valid and replayed and stale quotes), renewals, revocations, image allow/disallow, operator setting. Invariants: a quote admits at most once; `isAdmitted` is false after a revocation or an image disallow (until a fresh admission); an admission never replaces a later one; only the platform, the key or its named operator can revoke.
3. **ReceiptVotes**: a receipt votes at most once across deployments; a vote's weight equals the receipt's amount; only admitted machines' receipts count.
Run each suite with enough runs and depth to mean something (say the numbers), keep CI time reasonable (a CI profile with fewer runs is fine), and report the coverage of the handler (calls that reverted vs succeeded).

Definition of done: the suites pass (or document real bugs as above), `forge test` green, contract sizes unchanged, few grouped commits, journal, worktree clean.

## Security focus (for the review)
Invariants that cannot fail (a handler that never reaches the interesting states) do not count: check the handler reaches spends, swaps, approvals, kills and pauses; no weakening of any contract check to make a suite pass.
