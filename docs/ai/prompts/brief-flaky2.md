# Brief of lane `flaky2` (branch fix/flaky-tests-2)

## Folders you own
`enclave/kit/test/` (and `enclave/kit/src/` only if the flakiness is a real race in the code, each fix with its test), and your journal `docs/ai/journal/2026-12-04-flaky2.md`. Another lane may be running (the local hardening of the bridge, the site and the clients rehearsal; then a final rehearsal on a local Hedera network): merge main often, keep changes small.

## What to do
Lane polish7 (journal `2026-12-04-polish7.md`) saw the kit's tests fail under load (load average 30 to 43), a different one each run: two in `enclave/kit/test/hardpay.test.ts` (it waits with `await tick()` between a dropped call and its retry) and one in `enclave/kit/test/paymentWindow.test.ts`; alone, the kit passes 108/108. Do what lane flaky did for the skill base (journal `2026-12-04-flaky.md`, PR 64):
1. Find each cause (a test that assumes an order of events a slow runner does not keep, or a real race in the kit's answer cache, waiter, payment window or settlement); fix it so the outcome does not depend on scheduling (wait for the condition: the waiter registered, the work started, the slot released; injected clocks), never by a longer delay alone; if it is a race in the code, fix the code with a test.
2. Prove it: run the kit's test files in a loop (at least 40 times) under CPU load (for example two other test runs at once) before and after, and report the failure rates.
3. Look for the same pattern in the other files of `enclave/kit/test/` and in the gateway's tests (`enclave/gateway/test/`, read only unless the pattern is there: then fix it the same way).

Definition of done: the kit's flaky tests fixed at their cause with the loop evidence, root typecheck and tests green, few grouped commits, worktree clean, no process left running.

## Security focus (for the review)
No check of the kit weakened to make a test pass; a charged answer is still never served for other bytes nor charged twice.
