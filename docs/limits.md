# What we do not promise

One line per limit. Where a limit comes from an agent's journal, the journal is named; they are in [`ai/journal/`](ai/journal/README.md). Last update: December 4, 2026, after PR #33.

## Scope

- **Hedera testnet only.** No mainnet deployment, no real funds.
- **Not investment advice.** An agent executes the rules its owner wrote, with the owner's funds, within caps enforced on-chain. It never recommends a trade, an asset or an amount.
- **Not legal advice.** Our reading of the rules on automated agents (EU analysis only) is a working assumption for a hackathon prototype.
- **Nothing runs on Hedera testnet yet.** Every test so far runs offline against fakes (chain, relays, facilitator, Intel quote, model provider): it proves our logic, not how Hedera, Phala or the provider behave ([`status.md`](status.md)).

## Machines and attestation

- **Attestations prove what a machine runs, not that the code is bug-free.** A verified machine runs exactly the image we published; the image can still contain bugs.
- **We trust Intel's and NVIDIA's hardware.** Physical attacks on TEEs exist.
- **Route A or route C is not chosen yet** (test S2): until route A works on Hedera, Hedera checks our verifier's signature (route C), not Intel's quote, so it trusts our verifier key ([`decisions.md`](decisions.md), "Open").
- **A route C verdict says so:** its ERC-8004 tag is `tdx-dcap-verifier`, never `tdx-dcap` (contracts journal, decision 8).
- **Route A's gas cost with Automata's verifier on Hedera is not measured** (test S2; contracts and enclave journals).
- **Route A needs the compose hash in MRCONFIGID**; if Phala leaves it at zero, route A refuses every machine and route C is the way (contracts journal, decision 1; ESTIMATED until test S3).
- **The dstack event-log format used by route C follows dstack's sources, not a real Phala VM**; if it differs, route C refuses every machine (it fails closed) (enclave journal, review).
- **The skill machine's compose settings are ESTIMATED until test S3 at Phala:** no network for the worker, three tmpfs volumes mounted `nocopy`, a supervisor with three capabilities (skillbase journal, requests 8 and 12).
- **Phala's default pre-launch script, if any, must be pinned by hash** or every Phala machine fails the compose check (enclave journal, review).
- **A quote admits once, but carries no freshness proof:** no nonce or recent block in REPORTDATA yet (contracts-integrate journal, still open).
- **Only the platform or the machine key can revoke a key until an operator is named** with `setOperator` (contracts-review journal, decision 1).
- **A VM restart means new keys and a new admission**; an admission lasts 8 days.
- **HBAR costs are ESTIMATED:** the preflight's thresholds and the operator's 170 HBAR come from our pre-event notes (about 1.73 HBAR per million gas), not from measurement (polish1 and testnet journals).

## Private inference

- **"0 bytes in clear to an unverified machine", not "0 bytes":** the gateway forwards the request in clear inside pinned TLS to the provider's verified GPU.
- **The GPU check goes partly through the provider's own gateway** (RedPill), which verifies its GPU suppliers; we verify its machine, its receipts and the NVIDIA proof of the model used.
- **Only open models run sealed** (DeepSeek V4.1 Flash by default, GLM-5.3 as an option).
- **The gateway pays its model off-chain:** that cost is declared on its HCS ledger, not proved.
- **No streaming through the seal:** the bridge asks for a complete answer and re-emits it as a stream to its client.
- **The leak counter is per workstation:** it counts what this bridge sent, per destination; it sees nothing another tool sends (local journal).
- **The measurement has not run:** its tooling is merged (`demo/measurement/`), the repositories, task and model are proposals to confirm, and the "before" and "after" runs use different models, so their byte totals are not the same conversation (measure journal, decision 2).
- **Long coding sessions:** the bridge's AI routes and the gateway take up to 12 MB per request (1 MB on every other route); a session whose history grows past that gets 413. Calls are priced by size (one unit per started 1 MB + 16 KiB), but a call of dense tokens can still cost the provider about 20 times what it paid: the gateway's daily provider budget and the provider's own spend limit bound the total (sizeprice journal).

## Skills

- **One sealed body per call, with a per-role limit** (1 MB by default, 12 MB + 64 KiB for the gateway, about 42 MB for `video-cut`); no chunked upload (skillse2e and polish2 journals).
- **Only the skill id of a creator's names reaches the agent, and it is filtered, not replaced:** tool, input and output names are replaced by neutral names in the `SKILL.md` and in `skill_run` (`file_1`, `text_1`, `output_1`; aliases journal), but the id passes a word list (`checkSkillName`), which cannot be complete: an id that suggests without using a listed word still reaches the `SKILL.md` (i4names journal). The agent knows an input only by its kind, limits and position, so a skill with several text inputs relies on its summary to say which is which.
- **A sender slower than about 2 Mbit/s up cannot send `video-cut`'s full 42 MB:** sealed bodies must arrive at 256 KiB/s after 10 s of grace (skillse2e journal, review).
- **"Verified" means verified by our verifier**, a single service in v1. A `flagged` skill is admitted because its worker has no network, not because detection catches everything.
- **The verifier allows one base image (`node:24.23.0-trixie-slim`) and one apt package (`ffmpeg`)**; anything else needs a reviewed change (services journal).
- **Receipts of a later rejected or revoked skill still vote:** they stand on real payments (contracts-review journal, decision 6).
- **A gate keeps its pending splits in memory:** a restart loses them; the ledger's revenue lines without a split line show which ones (skillbase journal).
- **A caller who disconnects before the answer is not charged**, and a settlement can still race a disconnection by a few milliseconds (skillse2e journal).
- **No skill from an outside creator yet**, and `store_publish` answers `not-supported`.

## Online agents

- **The panel does not protect your money; the vault and the network do.** The panel signs nothing and reads no key, and it only warns while a Claude Code session is open.
- **The confirmation dialog is not reserved to a human:** the user's own automation could answer it; the vault and the allowances still cap the spend.
- **Swap routes have a minimum rate of 0 on testnet:** the test pools are about 47 times off the oracles, so no floor can come from the oracles; the protection is a non-zero minimum output from the quoter minus 1 % slippage, and a hostile agent could still trade badly on the allowed pool within the caps (contracts-integrate journal, decision 2).
- **No guard compares the pool with the oracles** on testnet: it would refuse every trade ([`spikes/S9.md`](spikes/S9.md)).
- **An agent whose host's admission merely expired keeps running**; a revoked or disallowed host stops its agents at the next spend (contracts journal, decision 14).
- **The fleet host counts AI spending per UTC day in memory**, while the vault's window is a rolling 24 h: the vault remains the real bound (integration journal).
- **A payment whose settlement is unknown goes to the agent's journal, not its ledger** (the ledger needs a transaction id) (integration journal).
- **An approval request lasts 1 hour, an approval 30 minutes**, one pending request per action (contracts-review journal, decision 4).
- **`fleet_approve` shows the swap's minimum output, not a fresh market quote** next to it (contracts-integrate journal).
- **The data seller's "facts only" filter is strong, not a proof:** a sentence made only of true numbers and neutral words still passes; the plain numbers are the fallback (dataseller journal).
- **ERC-8004 registries are upgradeable proxies** that their owner can change.

## Site and workstation

- **External revenue is not published until our account list is complete:** the site shows "not published yet" instead (site journal, review 1).
- **`npx sealcell` is not published and not pinned:** do not install the module until the team publishes and pins it (panel journal, decision 10).
- **The pane has not run in a real Claude Code session yet** (test S8); its engine checks pass (`claude plugin validate`, `claude plugin test`).
