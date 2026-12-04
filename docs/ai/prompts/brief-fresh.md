# Brief of lane `fresh` (branch fix/fresh-clone)

## Folders you own
`README.md`, `docs/*.md` pages that a newcomer follows (`docs/runbook-testnet.md`, `docs/creators.md`, `docs/measurement.md`, package READMEs), root scripts in `package.json` when a documented command is missing, and your journal `docs/ai/journal/2026-12-04-fresh.md`. Two other agents are working (`web/` quality, and a local network rehearsal touching `ops/`, the kit, the fleet host and the contracts): only fix docs and root scripts; write code bugs under "Requests to the lead".

## What to do
A judge or a new teammate opens the public repository and follows the README. Make sure that works, from zero.
1. Clone the repository fresh from GitHub (`git clone https://github.com/JeanBaptisteDurand/Agentic_Market_2026` into a temporary folder outside the repo; never touch the existing checkout), with a clean environment: no `.env`, a temporary `HOME` for anything that writes to the home folder, the Node and pnpm versions the repo pins (`.nvmrc`, `packageManager`).
2. Follow `README.md` exactly, then the "how to try it without keys" path, then the contributor steps, then each package README's own commands that do not need keys or the network: install, typecheck, every test (contracts too: `forge soldeer install`, `forge test`, with the Foundry the repo names), the site build and preview, the CLI's `init --dry-run` and its commands in a temp `HOME`, the verifier's dry run, the measurement's `plan`, the ops scripts' dry runs. Time each step.
3. Record every friction: a command that fails, a missing prerequisite, a wrong path or name, a step that needs something the README does not say, an instruction that does not match the code, a dead link, a claim the repo does not support. Fix the docs and root scripts; write code bugs as requests.
4. Write a short "Quick check" section in the README (the 3 to 5 commands that prove the repo works on a fresh machine, with their expected output and time).

Definition of done: a fresh clone passes every documented no-key step; frictions fixed or reported; journal with the timing table; few grouped commits; worktree clean. Remove the temporary clone at the end.

## Security focus (for the review)
No key, account or host in the docs; nothing in the README asks a reader to paste a key anywhere; no instruction runs something with the reader's real home or wallet.
