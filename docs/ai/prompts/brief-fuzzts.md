# Brief of lane `fuzzts` (branch test/property-tests)

## Folders you own
New test files only (`*.property.test.ts`) in the packages below, plus `fast-check` as a pinned dev dependency of each package that uses it, and your journal `docs/ai/journal/2026-12-04-fuzzts.md`. Another agent runs a local network rehearsal and may fix bugs in any package: do not edit source files; when a property finds a real bug, keep the failing case as a test marked `it.fails` with the shrunk counterexample, and write the exact fix under "Requests to the lead".

## What to do
Property-based tests (fast-check, pinned) for the security-critical pure code, with enough runs to matter (say the numbers) and fast enough for CI:
1. **`packages/sdk`**: HPKE seal/open round trip for random bodies, infos and aads; a message sealed for one key never opens with another; a flipped byte never opens. Canonical JSON: stable under key order, round-trips, never two encodings for one value. Amounts (`parseUsdc`, `formatUsdc`, HBAR): round trip, no float, refusal of anything that is not a decimal of at most 6 (8) places. Receipts and birth certificates: EIP-712 sign/recover round trip; any field change breaks the signature. The skill name check (`checkSkillName`): for random words joined by random separators and casings, the verdict never depends on case, separators, digits used as letters, or Unicode look-alikes (normalization); the summary filter likewise. `checkPayTo` and `payToReadsFromChain` decisions with random account forms (0.0.x, long-zero, EVM alias, case).
2. **`enclave/deploy`**: the compose check: random YAML variants of our own composes (reordered keys, quoting, flow vs block style, comments) are accepted; random insertions of any forbidden key, tag, merge key, anchor, directive or value are refused; the checker never throws on random text.
3. **`enclave/kit`**: the sealed endpoint and the body reader: random bodies at and around the limits (declared length, chunked, slow) never exceed memory bounds or get processed twice (replay guard), and any non-HPKE body gets 400.
4. **`packages/cli`**: the bridge's Host and Origin checks with random host strings (case, ports, IPv6, trailing dots, userinfo); the spend guard (I11) with random concurrent call sequences and day boundaries: the daily total never exceeds the cap.

Definition of done: properties pass (or document real bugs as above), each package's tests stay fast (say the added time), root typecheck and tests green, few grouped commits, journal, worktree clean.

## Security focus (for the review)
Properties that cannot fail do not count (check each one fails on a planted bug, then remove the plant); generators that cover the edge cases (empty, max, unicode, huge); no flaky timing.
