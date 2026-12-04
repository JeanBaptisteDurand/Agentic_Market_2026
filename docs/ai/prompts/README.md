# The prompts given to the coding agents during the event

Published because ETHGlobal asks teams who build with coding agents from specs to publish their prompts. Local paths are replaced by placeholders (`<repo>`, `<scratchpad>`, `<prompts>`); nothing else was edited.

| File | What it is |
|---|---|
| [`COMMON.md`](COMMON.md) | The shared rules every agent read first: where it works, the toolchain, git rules (no AI attribution, few grouped commits), safety (no key, no transaction, never the user's private folders), the shared data and wire formats, what was already on `main`, the journal it must write. |
| `brief-<lane>.md` | One brief per lane: the folders it owns, what to build (with the spec sections), and the security focus its reviewer used. |
| [`lane-workflow.js.txt`](lane-workflow.js.txt) | The workflow that ran most lanes: a builder, then one reviewer (spec, shared formats, security), then the builder again to fix the confirmed findings. |
| [`wave-lane-e-skills.js.txt`](wave-lane-e-skills.js.txt), [`wave-2-build.js.txt`](wave-2-build.js.txt), [`wave-3-finish.js.txt`](wave-3-finish.js.txt) | The first waves (the trapped demo and video-cut; the enclave, local CLI, site and fleet host; finishing the enclave and the site after a usage limit cut the second wave). |
| [`contracts-adversarial-review.js.txt`](contracts-adversarial-review.js.txt), [`contracts-integrate.js.txt`](contracts-integrate.js.txt) | The contracts audit (three auditors, a skeptic per finding, fixes) and the integration of its fixes with an independent recheck. |

What each run did, what it decided and what its reviewer found are in [`../journal/`](../journal/README.md).
