# Brief of lane `filterfix` (branch fix/filters-and-receipts)

## Folders you own
`packages/sdk/src/textFilter.ts`, `packages/sdk/src/contracts/receipt.ts`, `packages/sdk/src/receipts.ts`, `enclave/deploy/src/skillComposeCheck.ts`, the tests that mark these bugs as expected failures (turn them into normal tests), and your journal `docs/ai/journal/2026-12-04-filterfix.md`. Another agent runs a local network rehearsal and may fix bugs elsewhere; another runs contract invariant tests: keep to these files.

## What to do
The property tests (PR "Property tests of the security-critical code", journal `docs/ai/journal/2026-12-04-fuzzts.md`, sections "Requests to the lead" 1 to 6 and bugs 1 to 8) found real bugs, each kept as an `it.fails` with its shrunk counterexample and the exact fix proposed. Fix each one, then turn its `it.fails` into a plain `it` that passes, and run the property files with a high scale (`PROPERTY_SCALE=10`) once to be sure:
1. A receipt amount of 2^256 or more: refused by the schema, and `verifyReceipt` never throws (returns not ok).
2. The name check: a capital inside a word never splits it (`video-ruN`, `fast-rUn` refused like `fast-run`).
3. The name check: a `1` standing for both `i` and `l` in one stem (`ja11break`, `credent1a1`) is refused (a skeleton where i, l and 1 are one letter, applied to the glued forms and the stem lists).
4. The summary filter (the only creator text that reaches the user's agent, invariant I4): check the text decomposed (NFKD) with format (`\p{Cf}`) and combining (`\p{Mn}`) marks removed and any whitespace collapsed, so full-width or mathematical letters, invisible characters and other whitespace cannot hide an instruction word; keep the control-character refusal on the raw text.
5. `filterReason` checks exactly the text it shows (clean first, then check what will be displayed).
6. The skill compose check compares the worker's logging settings regardless of key order (sorted keys, exact values), still refusing any other value.
Keep every legitimate text and name our skills, our templates and our docs use passing (run the whole repository's tests), and say in the journal any decision you take on the "Decisions to check" of that journal (leet digits in the summary, glued `run`).

Definition of done: the six fixes with their tests normal and green, root typecheck and tests green, few grouped commits, worktree clean.

## Security focus (for the review)
The filters fail closed and cannot be bypassed by Unicode tricks, whitespace or case; no legitimate text of ours is refused; the receipt check never throws on any input.
