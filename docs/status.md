# Status

What is built, and where its proof is. The product runs on Hedera testnet; the links are in the README's [Live on Hedera testnet](../README.md#live-on-hedera-testnet) table.

## Live, and verified on chain

- **The site:** https://sealy-ia-harness.xyz, one front (the landing, the Chat, the Proofs page and its eight tabs, the Technology page, the Publish page, `/install.sh`). The first address, `sealcell.62-171-153-35.sslip.io`, redirects to it.
- **The private AI:** the one-line install ran from an empty home in 36 s and OpenCode answered through the sealed bridge in 18 s; Claude Code 2.1.337 answered through it too. A paid call through the bridge and its ledger lines are in the README's table.
- **The site chat:** a question sealed in the browser, answered in 9 s, its receipt checked in the page, on a single-use credit proof (gateway #444).
- **The sealed skill store:** six skills published, five verified and `trapped-demo` flagged on purpose; `video-cut` 1.0.1's first paid run used its AI plan (10 captioned segments).
- **The agents:** `dca-5` buys or waits on its AI decision every hour, inside its vault; the vault refused a 200 USDC spend on `dca-1`, and the owner's stop zeroed the allowances. The Chat launched, paused, resumed and stopped an agent with a browser wallet.
- **The data seller:** its account and books are public, it paid its own AI summary from its sales, and CoPay, another project's agent, bought a snapshot with its own money.
- **The creators' pool:** epoch 1 is recorded on Hedera with one vote on `video-cut`.

## Built and tested offline

4,223 automated tests pass in CI on main at PR #160: 3,959 Vitest, 264 Foundry with invariant fuzzing. Before testnet, the real code ran on a local Hedera network (runs of 57, 162 and 170 steps), with the real Claude Code and OpenCode clients.

## Hardened

Two red teams: 136 attacks, 30 found and fixed; 146 more on the newer code, 20 found and fixed. Mutation testing broke 63 security guards on purpose: every surviving mutant is now killed by a named test. Load tests found 8 problems and a chaos run 2 money bugs, all fixed. The design boundaries are in [`guarantees.md`](guarantees.md).

## Lanes

| Lane | What shipped |
|---|---|
| A | the machines and their admission, the contracts, the requirements and decisions, the README, the testnet accounts |
| B | the landing, the Chat and the indexer; the site check of 112 views; the outside-revenue classes |
| C | the vault and its factory, the fleet host, Smart DCA+, the Sentinel, the threshold order and the green light |
| D | `init`, the bridge, the MCP server, the pane and its confirmation dialog, the one-line installer |
| E | the sealed skills, the verifier, the measurement, the creators' guide and the external-revenue audit |

## Where to look

- [README](../README.md): the product, the judge path, the live table.
- [`guarantees.md`](guarantees.md): every guarantee and its enforcement.
- [`how-its-made.md`](how-its-made.md): the lanes, the reviews, the hardening.
- [`ai/README.md`](ai/README.md): who did what, and how AI was used.
