# Brief of lane `retire` (branch fix/receipt-votes-retire)

## Folders you own
`contracts/src/ReceiptVotes.sol`, its tests (`contracts/test/`, including turning the two `KNOWN_BUG_I10` tests of `contracts/test/invariant/` into normal ones), `contracts/script/` (the deploy of a successor), `contracts/abi/ReceiptVotes.json` (regenerated), the readers of that ABI if they change (`packages/cli/src/chain.ts` fragments, `services/api` if it reads it), `contracts/README.md`, `docs/contracts/` lines about votes, `docs/invariants.md` (the I10 row and the invariant suites' citations for I6, I7, I8, I10, I14, I17, I18), and your journal `docs/ai/journal/2026-12-04-retire.md`. Other agents edit the sdk's text filter and receipts, the skill base, the CLI's fleet tools and the kit: keep to your files.

## What to do
The invariant fuzzing (journal `docs/ai/journal/2026-12-04-fuzzsol.md`, "Requests to the lead" 1) found that I10 ("a receipt votes once overall") breaks across `ReceiptVotes` deployments: a new deployment asks its predecessors (`previous`), but an older one does not know its successors, so a receipt that voted on the newest can still vote on an older one. Nothing is deployed yet, so fix it now in the contract, as the journal proposes: an immutable `deployer`; a `successor` set once by `retire(ReceiptVotes successor_)`, callable only by the deployer, only once, requiring the successor to name this deployment as its `previous`; after retirement this deployment refuses new votes (and says so in the revert), while its reads keep working; the deploy script retires the old deployment right after deploying a successor. Keep the contract small (measure the size), regenerate the ABI, update the readers, and make the invariant `I10_aReceiptVotesAtMostOnceAcrossDeployments` and its unit test pass as normal tests; keep the deep profile green.

Also update `docs/invariants.md`: cite the invariant suites (`contracts/test/invariant/*.invariants.t.sol`) and the mutation table for I6, I7, I8, I10, I14, I17 and I18, and the I10 row as now holding across deployments.

Definition of done: `forge test` green (CI and deep profile for the votes suite), sizes measured, ABI current, root typecheck and tests green, few grouped commits, worktree clean.

## Security focus (for the review)
Only the deployer retires, once, to a successor that names this deployment; no vote is lost or counted twice in the move; reads after retirement unchanged; no new way to block votes on the newest deployment.
