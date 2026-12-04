# The prompts given to the coding agents during the event

Published because ETHGlobal asks teams who build with coding agents from specs to publish their prompts. Local paths are replaced by placeholders (`<repo>`, `<scratchpad>`, `<prompts>`, and `~` for the home folder); nothing else was edited.

| File | What it is |
|---|---|
| [`COMMON.md`](COMMON.md) | The shared rules every agent read first: where it works, the toolchain, git rules (no AI attribution, few grouped commits), safety (no key, no transaction, never the user's private folders), the shared data and wire formats, what was already on `main`, the journal it must write. |
| `brief-<lane>.md` | One brief per lane: the folders it owns, what to build (with the spec sections), and the security focus its reviewer used. |
| [`lane-workflow.js.txt`](lane-workflow.js.txt) | The workflow that ran most lanes: a builder, then one reviewer (spec, shared formats, security), then the builder again to fix the confirmed findings. |
| [`wave-lane-e-skills.js.txt`](wave-lane-e-skills.js.txt), [`wave-2-build.js.txt`](wave-2-build.js.txt), [`wave-3-finish.js.txt`](wave-3-finish.js.txt) | The first waves (the trapped demo and video-cut; the enclave, local CLI, site and fleet host; finishing the enclave and the site after a usage limit cut the second wave). |
| [`contracts-adversarial-review.js.txt`](contracts-adversarial-review.js.txt), [`contracts-integrate.js.txt`](contracts-integrate.js.txt) | The contracts audit (three auditors, a skeptic per finding, fixes) and the integration of its fixes with an independent recheck. |
| [`review-fix-workflow.js.txt`](review-fix-workflow.js.txt) | Reviews code already merged on `main` and fixes the confirmed findings on a branch. |
| [`wf-redteam.js.txt`](wf-redteam.js.txt) | The red team (PR #66): eight attackers **one after the other** on one branch, each with one goal across components and a test that fails before each fix; then one reviewer who also attacks the fixes; then the lead attacker fixes what the reviewer found. |

The briefs added after PR #60, in the order the lanes ran (each brief's journal is in [`../journal/`](../journal/README.md), named `2026-12-04-<lane>.md`):

| Brief | Lane | PR |
|---|---|---|
| [`brief-polish4.md`](brief-polish4.md) | small requests of the retire, demofix and filterfix lanes | #62 |
| [`brief-clients.md`](brief-clients.md) | the real Claude Code and OpenCode clients through the bridge, on the local network | #63 |
| [`brief-flaky.md`](brief-flaky.md) | the red runs of `main`: the supervisor's flaky tests, fixed at their cause | #64 |
| [`brief-rehearsal3.md`](brief-rehearsal3.md) | the testnet runbook typed command by command, and the demo's moments timed | #65 |
| [`brief-redteam.md`](brief-redteam.md) | the red team's eight goals (run by `wf-redteam.js.txt`) | #66 |
| [`brief-polish5.md`](brief-polish5.md) | the time limits of a paid skill call, the kept plan price on the site, the nightly fuzz run | #67 |
| [`brief-load.md`](brief-load.md) | load, abuse and soak tests of the public pieces | #68 |
| [`brief-hardfleet.md`](brief-hardfleet.md) | the red team's goal 6: the price floor, a quote at every turn, signed launches | #69 |
| [`brief-hardpay.md`](brief-hardpay.md) | the red team's goal 5: the prepaid skill credit, billed errors, lost answers, the settlement audit | #70 |
| [`brief-polish6.md`](brief-polish6.md) | requests of the load, hardfleet and polish5 lanes | #71 |
| [`brief-polish7.md`](brief-polish7.md) | the bridge's resend, the settlement audit on the site | #72 |
| [`brief-hardlocal.md`](brief-hardlocal.md) | the red team's goals 1 and 2: the bridge's local token, the site's policy, token ids, look-alike skill ids | #73 |
| [`brief-flaky2.md`](brief-flaky2.md) | the kit's timing tests that failed under load | #74 |
| [`brief-polish8.md`](brief-polish8.md) | one look-alike rule and one token naming rule in the sdk | #75 |
| [`brief-rehearsal4.md`](brief-rehearsal4.md) | the last full regression on a local Hedera network | running at the time of writing |
| [`brief-docs3.md`](brief-docs3.md) | the judges' documents after the simulated jury (this pass) | this pass |

The step that resumed a lane's builder after a merge broke its tests (for example the fleet hardening after the load tests, [`../journal/2026-12-04-hardfleet.md`](../journal/2026-12-04-hardfleet.md), last section) was a one-off prompt, not a saved file. The simulated jury that `brief-docs3.md` cites read the repository outside it; its synthesis is not copied here, and the brief lists what it asked to fix.

What each run did, what it decided and what its reviewer found are in [`../journal/`](../journal/README.md).
