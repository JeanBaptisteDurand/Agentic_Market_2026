# Lane "followups" (6/12, night): five small items left by the night's lanes

**Asked:** five follow-ups from the launch lane's journal (`docs/ai/journal/2026-12-06-launchfix.md`, "Requests to
the lead") and the Chat check (chat-10), each with a test that fails before: LAUNCH-4 (the Chat's stop posts the
HCS stop order), the rehearsal's open-owner cap, the phase check before `registered`, the twin machine rows of the
Chat, and the bundle form in the CLI's note for a folder over a skill's file count. Specs: S6 § 1 (the slots and
orders), `docs/contracts/fleet-host-api.md` (`GET /agents/<address>`, `phase`), S4 (the Chat's columns). Branch
`fix/night-followups`, rebased on `main` (PR #150 to #152: no overlap).

## Each item, and what changed

| Item | Change |
|---|---|
| **1. LAUNCH-4** (`front/src/ai/agents.ts`) | The Chat's stop reads the agent's `ordersTopic` from `/api/fleet`. Before the card, it reads that topic on the mirror node: a memo `sealcell orders <owner>` (`relayTopicMemo`, the relay's `ordersTopicMemo`) is a topic of our launch relay. Then the card counts one more wallet window ("Sign 4 in your wallet") and says what it is: "one signed message, not a transaction (no fee): the stop order on its orders topic 0.0.x…". After `kill()` and the two `approve(vault, 0)`, the wallet signs `{ v: 1, type: "stop", zeroAllowances: true }` (EIP-191) and the relay posts it (`sendOrder` of `src/lib/launch.ts`, loaded through `host.launch.lib()`). The chat shows a line for it, with its HashScan link. The sentence "The browser cannot post the HCS stop order" is gone. Instead, the result has `stopOrder` and a note: posted, so the host stops the agent at once; declined in the wallet; refused by the relay (its reason); or not a relay topic: "This agent was launched from OpenCode or Claude Code (its orders topic … is not one our launch relay made), so its HCS stop order is posted from there: /sealy-agents, then fleet_stop". Each of the last three adds that the killed vault already refuses every spend. The `stop_agent` tool description says the same to the model. |
| **2. Rehearsal** (`ops/rehearsal/src/fleet.ts:73`) | The host's settings are now one exported constant, `REHEARSAL_FLEET_HOST_ENV`, with `MAX_AGENTS_PER_OPEN_OWNER: "3"`. The rehearsal launches three agents for one owner (Smart DCA+, the Sentinel, the one with AI) on a host without an allowlist. New test `ops/rehearsal/test/fleetEnv.test.ts` (the only unit test of that file: the rehearsal itself needs the local node). |
| **3. The launch's last step** (`front/src/lib/launch.ts`, `registered`) | Before `registerAgent`, the step asks the host for the agent's phase (sealed `GET /agents/<address>`), as `funded()` does. It skips this when a registration is already pending: its receipt decides. Anything but `active` (stopped after 30 minutes unregistered, failed, or unknown after a restart) sends nothing. Instead the step forgets the birth, the funding and the activation (`forgetBorn(["funded", "active"])`) and throws a resumable `LaunchError("registered", …)`. The error names the phase and says that the HBAR sent stay on the agent's account, and that a resume launches a new agent (one more signature, 25 HBAR again), as `active()` does. |
| **4. chat-10** (`front/src/data/live.ts`, the rows of the Chat's "Agents on-chain" column) | When two or more **admitted** machines share a role, each of their rows gets its ERC-8004 number in the title ("Private AI gateway #431", "Online agents' host #430"), or its short address without one. The detail line tells them apart. For gateways: "answers this chat" on the newest admitted one (the rule of `checkGateway` in `src/ai/chat.ts`), and "admitted earlier: this chat uses the newest gateway" on the others. For fleet hosts: the demo fleet's running agents each one hosts ("runs the online agents: dca-5"), matched by the host's account. A single machine of a role, and a machine no longer admitted, keep their plain name. |
| **5. The bundle form** (`packages/cli/src/mcp/skills.ts`, the folder note only) | `BUNDLE_FORMS`, our own words keyed by skill id, so no creator text reaches the agent (I4), and `bundleHint(id)`. When a folder input leaves files out over the input's `maxCount`, `leftOutNote` ends with the skill's bundle form. For leak-scan: up to 200 files, `tail -n +1 <files>` saved to a .txt, or a JSON map of relative paths to texts. For solidity-check: each source after `// File: <path>.sol`, with the loop from its README, passed as one .txt, 50 sources checked per call. The SDK cap (20) is unchanged. |

## Files

- `front/src/ai/agents.ts`, `front/src/lib/launch.ts` (the `registered` step only), `front/src/data/live.ts`,
  `ops/rehearsal/src/fleet.ts`, `packages/cli/src/mcp/skills.ts` (the table, `bundleHint`, `leftOutNote`'s third
  argument and its one caller).
- Tests: `front/test/chatpage.test.tsx` (the stop's test updated; 2 new: posted, and declined or refused; the fake
  mirror node serves topics, the fake relay posts orders, the fake wallet signs), `front/test/fakeLaunch.ts` (the
  host reports `active` once the agent is activated: `phaseAfterActivation`), `front/test/launch.test.ts` (2 new; the
  host calls of 2 tests now end with the phase read before `registered`), `front/test/live.test.ts` (1 new),
  `packages/cli/test/skills.test.ts` (2 new), `ops/rehearsal/test/fleetEnv.test.ts` (new).

## Tests (run at the end, offline)

- **Failed before, on the old sources:** the front's 8 new or updated tests (3 in `chatpage`, 4 in `launch`, 1 in
  `live`), the CLI's 2 (`bundleHint is not a function`; the note without the bundle form), the rehearsal's 1
  (`expected 1 to be greater than or equal to 3`).
- `@am/front`: 31 files, 390 tests, all pass. `pnpm typecheck` (src and test) passes; `vite build` passes, with no
  warning that a module is imported both statically and dynamically.
- `@am/cli`: 48 files, 491 tests, all pass; typecheck passes.
- `@am/ops`: 297 tests. In one run beside the other two suites, 6 process-spawning script tests (preflight,
  publish-skill, create-topics, local-node.sh) timed out under the load. Run alone, they pass, with the new test:
  5 files, 47 tests. Typecheck passes.

No new library.

## Decisions to check

1. **How the Chat knows a relay topic:** by the topic's memo on the public mirror node. The browser cannot check
   the submit key: it does not know the relay's key. The relay checks it. When the mirror node cannot be read,
   the Chat still asks for the signature and lets the relay decide: a `404` gives the "relay did not post" note.
2. **When the stop order is signed:** after all the stop's transactions (`kill()`, then the two approvals), not
   between them; only when `kill()` was sent in this run (not when the vault was already killed); and not after
   the visitor declined a transaction in the wallet.
3. **The phase check before `registered`:** anything but `active` refuses, as a resumable error that launches a new
   agent on resume (the `active()` pattern), rather than an automatic new birth (the HBAR were already sent).
4. **The twin rows:** the ERC-8004 number in the title (the number the team uses), and the gateway the Chat uses by
   the same rule as `checkGateway`. The fleet host the browser launches on is not marked: the relay's host URL is
   not in the indexer's data.
5. **The bundle forms are a table in the CLI,** not read from the READMEs at run time: a test checks that every skill
   whose README mentions a bundle has an entry, and no other. The refusal of an explicit list over `maxCount` is
   unchanged: `skill_run`'s schema already caps `files` at 20 (the SDK cap), so a folder is the only way past it.

## For the lead: what to check live (after deploying the front)

- `/chat`, with the wallet that launched an agent from the browser, ask Sealy to stop it. The card says "Sign 4 in
  your wallet" and has the stop order line. After the three transactions, one message to sign. Then a chat line
  "the stop order on the orders topic 0.0.x: done on Hedera…" with its HashScan link. Within a minute, the agent's
  journal shows the host's stop, not at the next hourly turn.
- The same with an agent launched from OpenCode: "Sign 3", and the note says the stop order is posted from there.
- The "Agents on-chain" column: "Private AI gateway #431" ("answers this chat") and "#278" ("admitted earlier…"),
  "Online agents' host #430" and "#311" (the one that runs the demo fleet lists its running agents).
- CLI: `skill_run solidity-check` with a folder of more than 20 `.sol` files: `leftOut.file_1` ends with the bundle
  form.

## Requests to the lead

None. The local rehearsal itself (it needs the local Hedera node) was not run here.

## Blockers

None.
