# Brief of lane `clients` (branch test/real-clients)

## Folders you own
`ops/rehearsal/` (new steps and their tests), `docs/rehearsal.md` (a new section), and your journal `docs/ai/journal/2026-12-04-clients.md`. You may fix bugs you find in `packages/cli` (the bridge, `init`'s client configs) or `enclave/gateway`, each with a test; another agent edits `contracts/` and the votes reader, another the docs (README, how-its-made, ai, limits, status, decisions): keep to your folders otherwise.

## Goal
The product's slices 2 and 7 promise that OpenCode and the coding assistant (Claude Code) work on our private inference through the local bridge. So far only our own tests and fakes have talked to the bridge. Run **the real clients** against it, on the local network rehearsal of PR #56 (`ops/rehearsal`, `docs/rehearsal.md` § 5: the local Hedera network, the gateway admitted for `inference` with the model provider stand-in, the bridge in front of it).
1. **The coding assistant**: the real binary is at `~/.vscode/extensions/anthropic.claude-code-2.1.335-darwin-arm64/resources/native-binary/claude` (the `claude` in PATH is broken). Run it non-interactively (`-p "<a short task>"`, output as JSON) with the environment the product's launcher sets (`@am/cli/claude-env`: `ANTHROPIC_BASE_URL` to the bridge, the model slots), with **`CLAUDE_CONFIG_DIR` set to a fresh temporary folder and `HOME` to another one** (never the user's real home or `~/.claude`; no plugin installed, no MCP, no tools needed: `--allowedTools ""` or the equivalent; no telemetry). Check that it gets the stand-in's answer through the bridge (the bridge's receipts and leak counter show the call; nothing in clear to an unverified machine), including streaming and `count_tokens` if the client uses them, and a multi-turn exchange.
2. **OpenCode**: install the pinned version our `init` supports (`opencode-ai@1.19.6` from npm) into a temporary folder (never globally), let `sealcell init` (in a temporary `HOME` and config folder) write its OpenCode config, then run OpenCode non-interactively (its `run` command or the documented equivalent) against the bridge; check the answer, the receipts and the leak counter. If OpenCode 2 can be installed the same way (pinned, from its official distribution), do the same with the 2.x config; otherwise say so.
3. Every incompatibility found (headers, routes, streaming format, model names, auth, errors): fix it in the bridge or `init` with a test, or write it under "Requests to the lead" with the exact fix.
4. Record the exact commands and outputs (no key; the stand-in's answer) in the report, and what a judge would run to reproduce it after deployment.

Rules: as in the rehearsals (never touch containers, networks, volumes or images you did not create; stop the local network and remove your containers at the end, even after a failure; never start the Docker engine yourself: if it is down, stop and say so); never write under the user's real home folders of either client; remove the temporary folders at the end.

Definition of done: both clients ran end to end (or a clear reason why not), fixes with tests, report and journal written, root typecheck and tests green, few grouped commits, worktree clean, the network stopped.

## Security focus (for the review)
Nothing written to the user's real client folders; no plugin installed; the clients talk only to the local bridge; I1 still holds (the bridge sends nothing before the admission check); no key anywhere.
