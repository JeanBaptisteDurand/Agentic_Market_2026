# 2026-12-04 · lane `invariants` (branch `test/invariants-audit`)

**Asked:** audit the 18 security invariants of `docs/specs/plans/ARCHITECTURE.md` § 4: for each,
one plain sentence, where the code enforces it, which tests prove it (and whether they really do,
end to end), the missing tests, and what only testnet can prove. Write `docs/invariants.md`. Only
new test files; a real bug stays as a documented `it.fails` with its exact fix here.

## Files written

- `docs/invariants.md`: the table (18 rows), the method, the gaps H1 to H4 (H4 after the review), what the invariants
  rely on, the testnet checklist.
- `packages/cli/test/invariants.test.ts` (10 tests + 2 `it.fails` for H4, added by the review): I1 (HPKE key from the chain while
  `/attestation` lies; a key admitted for another role, for the bridge and for `skill_run`; a relay
  that says "admitted" with an expired admission), I16 and I11 through the bridge (a pack whose
  `payTo` is another admitted inference machine; a 2 USDC pack; 1 USDC reserved by the other
  process), I5 at run time (manifest edited on disk after install; skill revoked after install),
  I4 (image, creator address, tool, input and output names never in `SKILL.md`).
- `packages/cli/test/invariantsAbi.test.ts` (23 tests after the review): the I17 tripwire, which
  reads `contracts/abi/AgentVault.json` and the body of the Solidity guardian test.
- `enclave/gateway/test/aciVerifier.test.ts` (5 tests + 1 `it.fails`, H2): the real
  `createAciVerifier`, `@phala/aci-verifier/node` mocked with `vi.mock`.
- `enclave/deploy/test/composeHardening.test.ts` (2 tests + 14 `it.fails`, H1, one per machine
  and setting after the review) and `enclave/data-seller/test/composeHardening.test.ts` (1 test +
  7 `it.fails`, added by the review).
- `contracts/test/Invariants.t.sol` (6 tests): I17 on all 22 non-view functions of `AgentVault`,
  a guardian that is the agent key, I8 kill after a guardian pause; I10 with the malleated and the
  EIP-2098 forms of a used signature, a malleated signature alone, a raised amount.
- This journal.

No source file was changed. `contracts/dependencies/` was copied from the `rehearsal` worktree to
run Forge offline (git-ignored, not committed).

## Tests run

- At the start (`main` at `ae31fd7`): `pnpm typecheck` green; `pnpm test` green, 1,737 passed and
  12 skipped in 21 packages; `forge test` 214 passed.
- After merging `main` (`a349f2f`, PR 39 and 40, fast-forward) and adding the tests: `pnpm
  typecheck` green; `forge test` 220 passed (214 + 6); the new files: cli 11 passed, gateway 5
  passed + 1 expected fail, deploy 2 passed + 7 expected fail. Final root `pnpm test`: green,
  1,767 passed, 12 skipped, 8 expected fails, 21 packages. Two earlier full runs, while the
  machine's load average was about 37 (Docker and other agents' suites), had 5 s timeouts in
  `services/demo-runner` ("the cap stops spending at 2 USDC…", 142 ms alone): green alone three
  times and in the final run; not caused by these files (no shared path).
- Mutation check (code broken by hand, then restored with `git checkout`): taking the HPKE key from
  `/attestation` in `machine.ts`, removing the expiry check of `verifyMachine`, removing the
  run-time manifest and status checks of `skillRun`: the four matching new tests turned red.
- Opt-in Docker test of I3 (`SKILL_BASE_DOCKER_TESTS=1 vitest run test/docker.test.ts` in
  `enclave/skill-base`, Docker 29.1.3, cached base image): three runs, 2 of 4 tests pass every time
  (the trapped skill sends 0 bytes to the attacker; a hostile command cannot forge its report nor
  carry inputs over); the two `docker exec` probes failed 5 times out of 6 (exit 137 or 128): H3.
  By hand, with the worker's settings: `docker run --rm --network none --read-only --cap-drop ALL
  --security-opt no-new-privileges:true --user 10001:10001 --entrypoint node
  skill-base-test/trapped-demo-worker:test -e '<the test's probe>'` printed
  `{"names":["lo"],"dns":false,"fetch":false}`.

## Libraries

No dependency added. Used: Vitest 5.1.2 (`vi.mock`), viem 2.58.8, `yaml` (already a dependency of
`@am/enclave-deploy`), forge-std 1.12.0, OpenZeppelin 5.5.0 (read: `ECDSA.tryRecover` refuses
high-s and accepts only 65-byte signatures in the `bytes` form).

## Decisions to check (by the team)

1. **The bridge's 10-minute window (I1).** `REVERIFY_MS` lets the bridge use a gateway up to 10
   minutes after its admission was revoked. The spec says "admitted now"; keep 10 minutes (one
   relay read per request otherwise) or shorten it?
2. **I11's day count trusts the admitted machine about settlement.** `releaseUnsettled` gives a
   reservation back when the answer has no settlement header. Fine under I1 (attested kit), but
   it means the 1 USDC/day cap holds only for honest machines. Alternative: never give back a
   signed payment's reservation (simpler, stricter: an error answer costs the day's budget).
3. **I10 trusts the machine for the amount.** `ReceiptVotes` does not check the payment on chain;
   the receipt's amount (the vote's weight) is what the admitted machine signed. Say it in
   `docs/guarantees.md`?
4. **I15's panel half is a source scan.** `packages/claude-plugin/unit/module.spec.ts` greps the
   mod's sources; `claude plugin validate` (no `fs.read` listed) is manual. Add it to the testnet
   checklist of `docs/status.md`?
5. **H1 and H2 are hardening, not exploits.** I marked them `it.fails` (they show what passes
   today) rather than `it.skip`. If the team prefers not to have expected failures in the suite,
   they can become `it.skip` with the same text.

## Requests to the lead

1. **H1, `enclave/deploy/src/composeCheck.ts` (owner: lane A).** In `checkDockerCompose`, for
   every service, refuse:
   - `cap_add` other than absent or `[]` (the skill worker's allowlist stays in `skillComposeCheck.ts`):
     `if (s["cap_add"] !== undefined && !(Array.isArray(s["cap_add"]) && s["cap_add"].length === 0) && !isSkillWorker) errors.push(\`service ${name}: cap_add\`)`;
   - `devices`, `device_cgroup_rules`, `userns_mode`, `cgroup`, `cgroup_parent`, `volumes_from`,
     `runtime` when present;
   - `security_opt` other than exactly `["no-new-privileges:true"]` (what `compose.ts` writes);
   - `network_mode` other than absent, `none`, or the compose's own networks (refuse `host`,
     `container:*`, `service:*`);
   - `privileged` in any form other than absent or `false` (a string `"yes"`/`"true"`/`"1"`);
   - a bind mount of a host path other than `/var/run/dstack.sock` (string `"<host>:<ctr>"` whose
     host part starts with `/` or `.`, or `{ type: "bind" }`).
   Then turn the 7 `it.fails` of `enclave/deploy/test/composeHardening.test.ts` into `it`. The
   simplest robust form is an allowlist of service keys, as `skillComposeCheck.ts` does for the
   worker (`WORKER_KEYS`).
2. **H2, `enclave/gateway/src/provider.ts` (owner: lane A; the pricing agent is editing
   `enclave/gateway/` now).** In `createAciVerifier.verify`, after `connectAci`/`refresh`, require
   the four checks explicitly instead of "no failed line but id-6":
   ```ts
   const lines = identity.transcript.lines;
   const required = ["id-1", "id-2", "id-3", "id-4"];
   const missing = required.filter((id) => lines.find((l) => l.id === id)?.status !== "pass");
   const failed = lines.filter((l) => l.status === "fail" && l.id !== "id-6").map((l) => l.id);
   if (missing.length > 0 || failed.length > 0) return { ok: false, reason: [...new Set([...missing, ...failed])].map((id) => `${id} failed`).join(", ") };
   ```
   Then turn the `it.fails` of `enclave/gateway/test/aciVerifier.test.ts` into `it`.
3. **H3, `enclave/skill-base/test/docker.test.ts` (owner: lane E).** The probes race the
   supervisor's boot clean-up (`supervise` calls `sweepContainer` then `cleanWorker("before")`,
   which kill every process of uid 10001, the probe included). Fix: print a second event after
   the boot clean-up in `worker/supervisor.ts` (e.g. `{"event":"supervisor.idle"}` once
   `clearReports` returned in `supervise`), and in `beforeAll` wait until `docker logs <worker>`
   contains it (poll every 200 ms, 30 s at most) before the first probe. A weaker fix: retry a
   probe once when its status is 137.
4. **CI:** run the Docker test of I3 in CI (a job with Docker, `SKILL_BASE_DOCKER_TESTS=1`) once
   H3 is fixed; today nothing in CI runs the worker for real.
5. **Forge in worktrees:** `contracts/dependencies/` is missing in new worktrees (`forge test`
   fails to compile). Add `forge soldeer install` to the worktree set-up, or a note in
   `contracts/README.md`.
6. **Doc link:** add `docs/invariants.md` to the docs index or `README.md` (I did not touch them).
7. **H4 (I16), the payee bound to the verified machine** (found by the review; a real gap, the
   most important request here): the exact fix is under "Review", "Request 7" below.

## What must be wired with the other lanes

- When lane A tightens `composeCheck.ts` (request 1) or `provider.ts` (request 2), the `it.fails`
  turn red by design: change them to `it` in the same PR.
- If `AgentVault` gains a non-view function, or a call is removed from the guardian test,
  `packages/cli/test/invariantsAbi.test.ts` fails until `contracts/test/Invariants.t.sol` calls it
  as the guardian (I17).
- When the H4 fix lands (Review, request 7), the 2 `it.fails` of `packages/cli/test/invariants.test.ts`
  turn red by design: change them to `it` in the same PR.
- The testnet rehearsal lane (`ops/rehearsal/`) can take the "Checklist for testnet" of
  `docs/invariants.md` as its list of live proofs.

## Blockers

None.

## Review (December 4, after the reviewer's pass)

### Applied

1. **Major: a real I16 gap, H4.** Confirmed in the code: the `agentId` given to `checkPayTo` comes
   from the machine's own `/attestation` (`packages/cli/src/machine.ts` `verifyMachine`), and
   `checkPayTo` never compares `payTo` with the verified machine's address. Added 2 `it.fails` in
   `packages/cli/test/invariants.test.ts` (the bridge's credit pack; `skill_run`), each checked to
   fail today for the right reason (the bridge answers 200 after signing; `skill_run` returns ok
   after signing). `docs/invariants.md`: the I16 row now says what is proven and what is not, and
   H4 is in the gap list. Fix: request 7 below. The fix was tried by hand on the cli payer (then
   reverted, no source file is changed by this lane): both `it.fails` turned red and the other
   229 cli tests stayed green.
2. **Minor: the I16 bridge test matched any refusal.** It now requires the code `pay-to-refused`
   and the wallet-mismatch message (`not the agent wallet of ERC-8004 identity`); dropping the
   "other admitted machine" set-up gives `not-admitted`, which no longer matches.
3. **Minor: the I17 tripwire was a literal list.** It now reads `contracts/test/Invariants.t.sol`
   and requires `vault.<name>(` for every non-view ABI function between `vm.startPrank(sentinel)`
   and `vm.stopPrank()` (comments stripped), one case per function. Checked: removing the
   `vault.setTopUp(` call from the Solidity test turns exactly that case red.
4. **Minor: the compose `it.fails` hid partial fixes, and missed the data seller.** One `it.fails`
   per (machine, setting) now (14 in `enclave/deploy/`), and a new
   `enclave/data-seller/test/composeHardening.test.ts` (control + 7 `it.fails`; it lives in the
   data seller's package because `@am/enclave-deploy` cannot import the data seller's compose).
   Checked: the 7 data seller cases fail on the assertion (`expected true to be false`), not on
   a throw.

### Tests after the review

`main` has not moved (`a349f2f`). Root `pnpm typecheck`: green (exit 0). Root `pnpm test`: green
(exit 0), 21 packages, 1,790 passed, 12 skipped, 24 expected fails (8 before + 2 H4 + 7 from the
compose split + 7 for the data seller). The Solidity files are unchanged (`forge test` 220 passed
before the review).

### Rejected

None.

### Still open

- H1 to H4 stay `it.fails` until their owners apply the fixes (requests 1, 2, 3 and 7).

### Request 7 (H4, I16): bind the payee to the verified machine

Owners: `packages/cli/` (payer, bridge, MCP), lane C (`enclave/fleet-host/`), lane E
(`enclave/skill-base/`), `services/demo-runner/`. The pricing agent is editing
`packages/cli/src/bridge/` now.

1. `packages/cli/src/payments.ts`: add `payee: string` to `PaymentExpectation` (the verified
   machine's address; required, so no caller can forget it), and in the hook, right after
   `checkPayTo` succeeded:
   ```ts
   if (payTo.address !== expectation.payee.toLowerCase()) {
     return refuse("pay-to-refused", `payTo ${String(r.payTo)} is not the machine that was verified (${expectation.payee})`);
   }
   ```
2. Pass `payee: machine.address` at every call: `packages/cli/src/bridge/gateway.ts` (`buyCredit`
   and the per-request payment, if any), `packages/cli/src/mcp/skills.ts` (`skillRun`),
   `enclave/fleet-host/src/host/gatewayAi.ts`, `services/demo-runner/src/sealed.ts`.
3. `enclave/skill-base/src/plan.ts` (the skill machines' and the data seller's purchases from the
   gateway): after `checkPayTo` succeeded, refuse when `payTo.address !== gateway.address.toLowerCase()`.
4. Optionally, in `packages/sdk/src/payTo.ts`, an optional `expectedAddress` in `PayToInput` that
   `checkPayTo` compares with the payee (one place for the rule; refusal `"not-the-machine"`).
5. Then change the 2 `it.fails` of `packages/cli/test/invariants.test.ts` (H4) to `it`, and add
   the same lying-`agentId` case to `enclave/fleet-host/test/gatewayAi.test.ts` and
   `enclave/skill-base/test/plan.test.ts`.
