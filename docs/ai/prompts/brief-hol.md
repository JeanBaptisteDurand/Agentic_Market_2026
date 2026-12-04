# Brief of lane `hol` (branch feat/hol-directory)

## Folders you own
`ops/src/hol/` and `ops/scripts/register-hol.ts` (with their tests in `ops/test/`), `docs/contracts/hol.md`, a section of `docs/runbook-testnet.md` (the HOL step), and your journal `docs/ai/journal/2026-12-04-hol.md`. Another agent edits `ops/` files for small fixes and `docs/runbook-testnet.md` (item 7 of its brief): merge main often, keep your changes in your own new files plus one runbook section.

## What to do
Spec S5 § 5 and S6 § 4 bis (in French): the HOL directory (Hashgraph Online: HCS-10 for agent communication registries, HCS-11 for profiles, hence an HCS-14 universal agent id) is P2: "register `video-cut` first, then the night agent". Research the current public standards and the official SDK first (`@hashgraphonline/standards-sdk`, its README and docs on hashgraphonline.com / its GitHub; pin the exact version you use and cite the pages and dates in your journal; label facts VERIFIED or ESTIMATED).

1. **Profiles (HCS-11)** for our listed services: the video-cut skill machine, the data seller and the private inference gateway (role, what it sells, its x402 price and payTo = the machine's ERC-8004 agentWallet, its ERC-8004 agent id, its public URL, our site's page), and for an online agent (Smart DCA+: what it does in plain words, its owner's rules hash, its host, "testnet only, not investment advice"). Built from our deployments file and the indexer's public data; no free text of a creator beyond the filtered summary.
2. **Registration (HCS-10)** in the testnet registry the SDK names, with an inbound topic for each listed service if the standard requires it, and the account and key that sign (the machine's own key must never leave the enclave: say clearly which account registers, probably the platform's on behalf of a machine, and whether the standard allows that; if it needs the machine's key, design the call as a machine route instead and write it under "Requests to the lead").
3. **`ops/scripts/register-hol.ts`** with `--dry-run` (prints the exact profile and messages, sends nothing), testnet only (the ops guards), records the HOL ids (profile topic, inbound topic, HCS-14 id) next to the deployments; the runbook step after the skills and the data seller are live.
4. Tests offline with the SDK mocked at its boundary; the profile built for our two machines and one agent validates with the SDK's own schema if it exposes one.

Definition of done: the script's dry run works on an example deployments file, tests green, the doc and runbook section written, root typecheck and tests green, few grouped commits, worktree clean.

## Security focus (for the review)
No key leaves its owner (never a machine key outside its enclave); testnet only; profiles carry only public data and filtered text; the script never posts without `--dry-run` being absent and the guards passing.
