# What we do not promise

One line per limit. Where a limit comes from an agent's journal, the journal is named; they are in [`ai/journal/`](ai/journal/README.md). Last update: December 4, 2026, about 15:45 Paris, after PR #75 (`main` at `7fbc988`). The red team's open items, goal by goal, are in [`security-review.md`](security-review.md) ("What remains" of each goal); the load tests' limits in [`load.md`](load.md) § 6.

## Scope

- **Hedera testnet only.** No mainnet deployment, no real funds.
- **Not investment advice.** An agent executes the rules its owner wrote, with the owner's funds, within caps enforced on-chain. It never recommends a trade, an asset or an amount.
- **Not legal advice.** Our reading of the rules on automated agents (EU analysis only) is a working assumption for a hackathon prototype.
- **Nothing runs on Hedera testnet yet.** The automated tests run offline against fakes (chain, relays, facilitator, Intel quote, model provider): they prove our logic, not how Hedera, Phala or the provider behave ([`status.md`](status.md)).
- **The local Hedera runs are not testnet.** They used a real consensus node, mirror node and relay on this machine, with stand-ins for Intel's quote (a mock attester, so route C parsed the quote without checking Intel's signature), the model provider, SaucerSwap, the oracles, the ERC-8004 registries and the tokens. They did not check that the consensus node's port was really local (the free query that could show it is gone) ([`rehearsal.md`](rehearsal.md) § 1, § 3).
- **The last full local run is at PR #64** (162 steps, none failed, after the runbook's 14 fixes; [`rehearsal.md`](rehearsal.md) § 7.4). The fixes merged after it (PRs #66 to #75: the red team's, the price floor and signed launches, the prepaid skill credit, the bridge's token) were run by their own tests and, for the bridge's token, by the real clients again (§ 6.5), not yet by a full local run: a last regression is running at the time of writing.
- **The load tests ran on a laptop** (Apple M5, Node 25.2.1, the repository's stand-ins), not on the VPS nor in a TDX machine: their numbers bound our code, not Hedera's or Phala's ([`load.md`](load.md)).

## Machines and attestation

- **Attestations prove what a machine runs, not that the code is bug-free.** A verified machine runs exactly the image we published; the image can still contain bugs.
- **We trust Intel's and NVIDIA's hardware.** Physical attacks on TEEs exist.
- **Route A or route C is not chosen yet** (test S2): until route A works on Hedera, Hedera checks our verifier's signature (route C), not Intel's quote, so it trusts our verifier key; the raw quote is published on the `machines` topic for anyone to check again ([`decisions.md`](decisions.md), "Open").
- **A route C verdict says so:** its ERC-8004 tag is `tdx-dcap-verifier`, never `tdx-dcap` (contracts journal, decision 8).
- **Route A's gas cost with Automata's verifier on Hedera is not measured** (test S2; contracts and enclave journals).
- **Route A needs the compose hash in MRCONFIGID**; if Phala leaves it at zero, route A refuses every machine and route C is the way (contracts journal, decision 1; ESTIMATED until test S3).
- **The dstack event-log format used by route C follows dstack's sources, not a real Phala VM**; if it differs, route C refuses every machine (it fails closed) (enclave journal, review).
- **The skill machine's compose settings are ESTIMATED until test S3 at Phala:** no network for the worker, three tmpfs volumes mounted `nocopy`, a supervisor with three capabilities (skillbase journal, requests 8 and 12).
- **Phala's default pre-launch script, if any, must be pinned by hash** or every Phala machine fails the compose check (enclave journal, review).
- **A quote admits once, but carries no freshness proof:** no nonce or recent block in REPORTDATA yet (contracts-integrate journal, still open).
- **The bridge re-checks a gateway's admission every 10 minutes**, not before every request: it may use a gateway up to 10 minutes after its revocation (invariants journal, decision 1).
- **Only the platform or the machine key can revoke a key until an operator is named** with `setOperator` (contracts-review journal, decision 1).
- **A VM restart means new keys and a new admission**; an admission lasts 8 days.
- **HBAR costs are measured on a local network with testnet's fee schedule, not on testnet:** a machine's boot after admission 0.42 to 0.49 HBAR, a Smart DCA+ swap about 0.67 HBAR, an agent's ERC-8004 registration about 0.71 HBAR, so an agent's 25 HBAR last about 30 swaps ([`rehearsal.md`](rehearsal.md) § 2 and § 5.3). The preflight's thresholds and the operator's 170 HBAR still come from our pre-event notes (polish1 and testnet journals). The USDC association each machine now pays at boot (about 0.42 HBAR) is ESTIMATED from the facilitator's measured cost (demofix journal).
- **Reads through the JSON-RPC relay are a few seconds behind consensus** (it reads the mirror node). Our code reads again until a deadline where the local runs showed it (a published skill, a new vault, a balance) and doubles the relay's gas estimate; another read right after a write may still see the old state ([`rehearsal.md`](rehearsal.md), B1, B2, B17, B20).
- **Our own contracts as HTS spenders:** the long-zero address of a contract created through the relay is refused by the HTS `approve`; its mirror node `evm_address` must be used. SaucerSwap's routers are not concerned ([`rehearsal.md`](rehearsal.md), B3).

## Private inference

- **"0 bytes in clear to an unverified machine", not "0 bytes":** the gateway forwards the request in clear inside pinned TLS to the provider's verified GPU.
- **The GPU check goes partly through the provider's own gateway** (RedPill), which verifies its GPU suppliers; we verify its machine, its receipts and the NVIDIA proof of the model used.
- **Only open models run sealed** (DeepSeek V4.1 Flash by default, GLM-5.3 as an option).
- **The gateway pays its model off-chain:** that cost is declared on its HCS ledger, not proved.
- **No streaming through the seal:** the bridge asks for a complete answer and re-emits it as a stream to its client.
- **The bridge's local token stops other accounts and sandboxed apps, not your own processes:** any process of your user can read the 0600 token file, as it can read the wallet itself; OpenCode cannot check who holds the bridge's port, so it hands the token to whatever answers there (red team goal 1, "What remains").
- **A signed x402 payment whose answer is lost stays counted** in the day's spending (I11), even when the bridge's one resend gets the kept answer: the bridge cannot tell whether it settled (polish7 journal, decision 2).
- **The gateway's limit is 90 s per call**, credit calls included: a longer generation is a `504` and counts as one billed error for its payer (hardpay journal, decisions 5 and 6).
- **The 1 USDC daily cap trusts the admitted machine about settlement:** when a machine's answer carries no settlement, the bridge gives the reservation back to the day. An admitted machine runs our measured code (I1), but a machine that settled anyway would keep the day's count below what was paid (invariants journal, decision 2; fuzzts journal).
- **The leak counter is per workstation:** it counts what this bridge sent, per destination; it sees nothing another tool sends (local journal).
- **The measurement has not run:** its tooling is merged (`demo/measurement/`), the repositories, task and model are proposals to confirm, and the "before" and "after" runs use different models, so their byte totals are not the same conversation (measure journal, decision 2).
- **Long coding sessions:** the bridge's AI routes and the gateway take up to 12 MB per request (1 MB on every other route); a session whose history grows past that gets 413. Calls are priced by size (one unit per started 1 MB + 16 KiB), but a call of dense tokens can still cost the provider about 20 times what it paid: the gateway's daily provider budget and the provider's own spend limit bound the total (sizeprice journal).
- **The daily provider budget can be passed by the last calls of the day:** `ProviderBudget.settle(actual)` books what the provider billed, so if it bills more than the call's size estimate (one token per sealed byte, 1 M at most, plus 8 192 out), the day's spending ends above the budget; never seen with a realistic provider double (load journal, request 4).

## Skills

- **One sealed body per call, with a per-role limit** (1 MB by default, 12 MB + 64 KiB for the gateway, about 42 MB for `video-cut`); no chunked upload (skillse2e and polish2 journals).
- **The summary filter (I4) is strong, not a proof:** since PR #58 it reads the text decomposed (NFKD), with hidden characters removed or read as spaces, look-alike letters of 144 code points read as Latin, and leet read in words that mix letters and digits or symbols. Still open: an instruction word glued to another word (`ignoreall`), look-alikes outside our table (a curated subset of Unicode's list), and a Latin word glued to a Greek letter (`ΔP`) is refused (filterfix journal, review).
- **Only the skill id of a creator's names reaches the agent, and it is filtered, not replaced:** tool, input and output names are replaced by neutral names in the `SKILL.md` and in `skill_run` (`file_1`, `text_1`, `output_1`; aliases journal), but the id passes a word list (`checkSkillName`), which cannot be complete: an id that suggests without using a listed word still reaches the `SKILL.md` (i4names journal). The agent knows an input only by its kind, limits and position, so a skill with several text inputs relies on its summary to say which is which.
- **A sender slower than about 2 Mbit/s up cannot send `video-cut`'s full 42 MB:** sealed bodies must arrive at 256 KiB/s after 10 s of grace (skillse2e journal, review).
- **"Verified" means verified by our verifier**, a single service in v1. A `flagged` skill is admitted because its worker has no network, not because detection catches everything.
- **The verifier allows one base image (`node:24.23.0-trixie-slim`) and one apt package (`ffmpeg`)**; anything else needs a reviewed change (services journal).
- **Receipts of a later rejected or revoked skill still vote:** they stand on real payments (contracts-review journal, decision 6).
- **A vote weighs what the machine signed:** `ReceiptVotes` does not check the payment on chain; the receipt's amount is what the admitted machine signed (invariants journal, decision 3).
- **A redeployed `ReceiptVotes` takes no vote until the platform key retires the old one to it** (PR #60, which fixed a receipt voting again on an older deployment). If that second transaction fails, votes keep going to the old deployment; the retirement is rerun by hand with the platform key (retire journal, decision 8).
- **After a platform redeploy, receipts of a machine admitted only in the old `EnclaveRegistry` no longer vote:** the new `ReceiptVotes` checks signers in the new registry, and the old one is retired. A redeploy re-admits the machines; keeping those votes is the team's choice (retire journal, decision 9).
- **The skill-base supervisor's flaky tests are fixed** (PR #64): they failed three times on `main` after a green PR (after #42, #53 and #59) because a request written during the supervisor's boot clean-up was never run (a test race, not a product bug); the tests now wait for the supervisor's idle signal ([`how-its-made.md`](how-its-made.md#how-we-merge)).
- **A sealed skill still has three low side channels** (red team goal 4): the run's duration is public (about 4 bits per paid call), the answer's size is seen by the operator, and numbers of the analysis can carry a file to the admitted gateway.
- **A long skill call is paid by a one-call prepaid credit** (`skill_run`, PR #70); a machine that sells no credit (an older image) is paid per call, and then its work is cut 15 s before the payer's x402 transfer expires (about 97 s of work; [`contracts/skill-machine.md`](contracts/skill-machine.md) § 2.1). An unspent credit (a failed run) stays with the machine for one day, for the next run (hardpay journal, decisions 3 and 4).
- **`video-cut`'s worker gets 75 s per command and 30 s to buy its plan**, and takes no queue: a second call at the same time is refused at once, unpaid (polish5 journal, decisions 1 and 3). Phala's gateway in front of each machine has idle limits we have not measured: a call held 4 to 5 minutes must be tried once on testnet.
- **`video-cut`'s first call renders the fallback plan** when the machine holds no USDC yet; it then keeps one plan price out of that call's split, so the next call buys the AI plan. The kept amount is not its own ledger line: the split line's smaller amount shows it (demofix journal, decision 3). The runbook funds the machine with 0.10 USDC after its admission, so even the first call buys the AI plan.
- **A gate keeps its pending splits in memory:** a restart loses them; the ledger's revenue lines without a split line show which ones (skillbase journal).
- **A caller who disconnects before the answer is not charged**, and a settlement can still race a disconnection by a few milliseconds (skillse2e journal).
- **No skill from an outside creator yet**, and `store_publish` answers `not-supported`.

## Online agents

- **The panel does not protect your money; the vault and the network do.** The panel signs nothing and reads no key, and it only warns while a Claude Code session is open.
- **Launches are signed by the vault owner's key** (`owner.json`, read against the key the mirror node shows), at most 3 live agents per owner on a host, and an optional allowlist of owner accounts for the demo; an owner with several accounts holds more slots, and new owners' launches can be kept `busy` by forged ones without the allowlist (red team goal 6, "What remains").
- **The confirmation dialog is not reserved to a human:** the user's own automation could answer it; the vault and the allowances still cap the spend.
- **Each swap route has a floor on chain, at half the pool's rate at launch:** `fleet_launch` sets it, the owner can only raise it, and it never comes from the oracles (the test pools are about 47 times off). A pool moved at launch time sets the floor too low or too high; a hacked host can still sell down to the floor, within the caps (hardfleet journal, decisions 1 and 3; `contracts/test/AgentVaultFloor.t.sol`).
- **No guard compares the pool with the oracles** on testnet: it would refuse every trade ([`spikes/S9.md`](spikes/S9.md)).
- **An agent whose host's admission merely expired keeps running**; a revoked or disallowed host stops its agents at the next spend (contracts journal, decision 14).
- **The fleet host counts AI spending per UTC day in memory**, while the vault's window is a rolling 24 h: the vault remains the real bound (integration journal).
- **A payment whose settlement is unknown goes to the agent's journal, not its ledger** (the ledger needs a transaction id) (integration journal).
- **An approval request lasts 1 hour, an approval 30 minutes**, one pending request per action (contracts-review journal, decision 4).
- **`fleet_approve` shows the swap's minimum output, not a fresh market quote** next to it (contracts-integrate journal).
- **The fleet host runs 8 agent turns at once** (the Sentinel outside them): with many agents due together, a turn may wait for a lane ([`load.md`](load.md)).
- **The data seller's "facts only" filter is strong, not a proof:** a sentence made only of true numbers and neutral words still passes; the plain numbers are the fallback (dataseller journal).
- **ERC-8004 registries are upgradeable proxies** that their owner can change.
- **An agent's AI budget is capped by the plan, not by the vault alone:** `fleet_plan` refuses an AI budget over 20 USDC in all and warns over 5 USDC; the vault's Circle USDC allowance is the hard bound (demofix journal, decision 5).
- **Agent names avoid a clash only when the indexer answers:** `fleet_plan` reads the owner's names from `/api/fleet` for at most 4 s; if the indexer is down, two workstations of one owner can still name two agents alike, and the site then shows the newest (demofix journal).

## Site and workstation

- **External revenue is not published until our account list is complete:** the site shows "not published yet" instead (site journal, review 1).
- **Revenue counts only once its settlement shows on the mirror node:** a line is `pending` (listed, not counted) until then, and `refused` after 180 s without it. A facilitator that lies can still name a real transaction of the same payer to the same machine with units left; the revenue counted from one transaction never exceeds what it moved from that payer (hardpay journal, decision 8 and "Still open").
- **The "Net" on the books counts every payer and subtracts USDC costs only**, not HBAR fees nor declared off-chain costs: the site says so next to it. Revenue from others is the "External" column.
- **No public x402 facilitator has settled a payment for us yet** (test S5): the local runs used the facilitator code of `@x402/hedera`; Blocky402 is the default, with two backups.
- **`npx sealcell` is not published:** nothing of ours runs it any more. `init` writes this CLI by its absolute path for OpenCode and for the module's MCP launcher, and the site shows `node packages/cli/src/cli.ts …` until a build sets an exact published version (red team goal 8). Reserve the npm name before anyone sets `SEALCELL_PUBLISHED_VERSION` or `VITE_CLI_VERSION`.
- **The pane has not run in a real Claude Code session yet** (test S8); its engine checks pass (`claude plugin validate`, and 47 `claude plugin test` tests with the 2.1.335 binary, outside CI: panel2 journal).
- **The site's browser check:** 112 of 112 views clean, also in the strict mode with the Content-Security-Policy applied (hardlocal journal). The policy refuses any resource from another origin that `web/csp.ts` and the Caddyfile do not list: a recording of the trapped page hosted elsewhere needs its origin added first.
- **The pane's line for the bridge's counters is not built**, and `GET /local/status` now needs the bridge's token: whoever builds it reads the 0600 token file ([`contracts/fleet-tools.md`](contracts/fleet-tools.md)).
- **The Hashgraph Online listing has run as a dry run only.** It is signed by a separate HOL account, not by the machine's key, and names the machine as the payee; whether HOL's CDN serves an HCS-1 profile we wrote ourselves is ESTIMATED until the first real run ([`../ops/src/hol/README.md`](../ops/src/hol/README.md); hol journal).
