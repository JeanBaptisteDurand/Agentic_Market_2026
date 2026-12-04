# Brief of lane `judgewalk` (branch docs/judge-walkthrough)

## Folders you own
`README.md` (only the sections you walk through: "For a judge in 2 minutes", "Quick check", "How to try it without keys" and the commands they name), package READMEs whose commands you run, and your journal `docs/ai/journal/2026-12-04-judgewalk.md`. Two lanes are running: the final regression on a local Hedera network (`ops/rehearsal`, `docs/rehearsal.md`; it uses Docker: never touch its containers) and a second red team (fixes in any package, `docs/security-review-2.md`). Only fix docs; write code bugs under "Requests to the lead" with the exact fix.

## What to do
PR 76 rewrote the README for judges, with a new "For a judge in 2 minutes" block. A judge will type those commands exactly. Check that they work, from zero:
1. Clone the public repository fresh from GitHub (`git clone https://github.com/JeanBaptisteDurand/Agentic_Market_2026` into a temporary folder; never touch the existing checkout), with a clean environment: no `.env`, a temporary `HOME` (and XDG folders) for anything that writes to the home folder, the Node and pnpm versions the repo pins.
2. Follow, in order and exactly as written: "For a judge in 2 minutes" (both sides of the trapped skill: the usual way and the sealed way, with whatever the block says it needs, Docker included if it says so; if Docker is needed, never start the Docker engine yourself and never touch containers you did not create), then "Quick check", then "How to try it without keys". Time each step and record each output against what the README says to expect.
3. Every friction (a failing command, a missing prerequisite, an output that differs from the README, a step that needs something unsaid, a dead link): fix the README or the package README, re-run the step; a code bug goes under "Requests to the lead" with the exact fix.
4. Put the measured times next to the commands if the README gives none.

Definition of done: every command of the three sections ran as written on a fresh clone (or a clear reason why not), the docs fixed, the journal with the timing table, few grouped commits, worktree clean, the temporary clone and HOME removed, no process or container of yours left.

## Security focus (for the review)
No command in the README asks a judge to paste a key, run something as root, or use their real home or wallet; nothing a judge runs reaches a remote network other than GitHub, npm and the container registries the README names.
