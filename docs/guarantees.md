# Guarantees, and where each one is enforced

One line per guarantee: what holds, and what bounds it. Every line names the code, the test or the on-chain state that carries it. The red teams' full record, goal by goal, is in [`security-review.md`](security-review.md) and [`security-review-2.md`](security-review-2.md); the load tests' in [`load.md`](load.md) § 6; the chaos rehearsal's in [`chaos.md`](chaos.md) § 8.

## Scope

- **Hedera testnet:** real contracts, real payments in test USDC, real Intel TDX machines. No mainnet, no real funds.
- **No advice:** an agent executes the rules its owner wrote, with the owner's funds, inside caps enforced on-chain. It recommends no trade, asset or amount.
- **Not legal advice:** our reading of the rules on automated agents (EU) is a working assumption for a prototype.
- **The deployment is live and has been hardened by its first nights:** each fault the live runs showed is fixed in code or in the runbook, and `video-cut` 1.0.1's first paid run used its AI plan (December 6, 00:18 UTC).

## Machines and attestation

- **Every machine is admitted by code, before a byte or a payment:** `EnclaveRegistry` admits one key for one role for 8 days; no admitted machine offers SSH, only the production system image and the exact compose we built, with logs kept inside (I14).
- **The raw Intel quote and its verdict are public** on the `machines` HCS topic: anyone can check them again.
- **The route in use is route C, and it says so:** Hedera checks our verifier's signature, and a route C verdict is tagged `tdx-dcap-verifier`, never `tdx-dcap`. Route A, where a contract checks the quote itself, ships ready to plug (`setDcapVerifier`, no redeploy); its parser targets dstack's v1 `MRCONFIGID`, and our quotes carry v3.
- **Route C reads dstack's event log the way dstack writes it**, and it matched real Phala VMs: eight testnet admissions on December 4 and 5. A future format change makes it refuse every machine (it fails closed).
- **Each admission is bound to one key and one role**, and a replaced machine has its key revoked and its verdict withdrawn.
- **The skill machine's hardening runs at Phala:** no network for the worker, three `nocopy` tmpfs volumes, a supervisor with three capabilities. The sealed run's own report shows the worker with no network.
- **The policy is in the measured compose:** a dev image, a missing pin or a Phala pre-launch script without a hash is refused.
- **Phala's measured app-compose is the one allowed:** the verifier's template and `--expected-compose` come from what the deployed machine serves (runbook step 8).
- **A quote admits once.** The machine key, the role and the registry are inside the signed admission, so an old quote cannot keep a dead machine alive.
- **The bridge re-checks the gateway's admission every 10 minutes** (`REVERIFY_MS`), and at its first call.
- **Only the platform or the machine key can revoke** until an operator is named with `setOperator`; on testnet the platform key is held outside any enclave.
- **A VM restart makes new keys and needs a new admission** — the old key stops working.

## Payments and books

- **Costs measured on testnet, not guessed:** an account creation ≈ 1 HBAR, an association ≈ 1.06 HBAR, a Phala `tdx.small` ≈ 0.061 $/h. The owner, ops, operator, faucet and verifier clients cap a transaction at 10 HBAR and a machine key at 5; the skill split keeps 1 HBAR. A cap is not a fee.
- **A contract call's gas is capped by the call, not the HBAR cap:** `createVault` (≈ 5.15 M gas) cost at most 10.30 HBAR on testnet under a 10 HBAR cap (mirror node).
- **Reads through the relay retry until a deadline** where the local runs showed a lag (a published skill, a new vault, a balance), and the relay's gas estimate is doubled. A read right after a write may still see the old state.
- **A late facilitator payment is caught before answering:** the machine looks the payer's own transaction up on the mirror node, so a paid payer is never told "nothing was charged".
- **HTS spends use the mirror node `evm_address` of a contract**, never its long-zero address (SaucerSwap's routers excepted).

## Private inference

- **A prompt leaves in clear only inside pinned TLS to the attested GPU.** Our servers relay ciphertext; no one at our servers can read it.
- **The GPU check has its own chain:** our gateway checks RedPill's TDX quote and reads its code hash; the NVIDIA proof of the model used is verified; the bridge re-checks the signed `/model-attestation`.
- **Nothing is forwarded when the GPU attestation fails or expires:** the gateway answers 503 (I2).
- **Every paid request carries a signed receipt** (I9), and a call is priced by size: one unit per started 1 MB + 16 KiB.
- **The local wallet never pays more than 0.20 USDC a call or 1 USDC a day** unless its owner raises the caps (I11).
- **The bridge pays only a `payTo` that is the admitted key**, the machine's ERC-8004 `agentWallet`, and the very machine it verified and encrypted to (I16).
- **A credit pack's unit is spent when the caller hangs up**, and the answer is kept for a retry of the same bytes: a closed tab costs its unit, never the next visitor's.
- **The site chat's proof is single use:** it names the sealed message and the units, and the pack remembers the messages it spent.
- **Only open models run sealed:** DeepSeek V4.1 Flash by default, GLM-5.3 as an option.
- **The gateway's provider cost is on its HCS ledger**, line by line.
- **No streaming through the seal:** the bridge asks for a complete answer and re-emits it as a stream.
- **`sealcell claude` and `sealcell opencode` stop the assistant when the bridge's proof fails**, checked every second (PR #79).
- **The bridge's 0600 token keeps other accounts and sandboxed apps out**; your own processes can read it, as they can read the wallet.
- **A lost answer on a paid x402 call stays counted in the day's spend** (I11), and the bridge's single resend gets the kept answer.
- **The gateway bounds a call at 90 s**, credit calls included (a `504` counts as one billed error).
- **The 1 USDC daily cap follows the machine's settlement**, and the reservation goes back if no settlement is reported.
- **The leak counter is per workstation**, per destination, and counts what this bridge sent.
- **The daily provider budget is a hard stop:** `ProviderBudget.settle(actual)` books what the provider billed, so the day ends at or below the budget.
- **Sessions up to 12 MB per request on the AI routes** (1 MB elsewhere); beyond that the client gets a 413 that says so. The provider budget and the wallet caps bound the total.
- **The measurement ran on six public repositories:** 1.83 MB in clear before the bridge, 0 B in clear through it, every byte recounted from the raw recordings (`demo/measurement/`).

## Skills

- **One sealed body per call, with a per-role limit** (1 MB by default, 12 MB + 64 KiB for the gateway, about 42 MB for `video-cut`).
- **The installed `SKILL.md` is generated:** tool, input and output names become `file_1`, `text_1`, `output_1`, and the only creator text that reaches your agent is the id and a summary, both filtered (I4).
- **The filter is layered:** NFKD, 144 look-alike code points read as Latin, hidden characters removed, leet read in mixed words. The three remaining tricks (a glued word, an unlisted look-alike, a Greek suffix) are listed and small.
- **A skill installs only if its manifest hash equals the `SkillRegistry` one** (I5), and its image is the one our verifier built from source (I13).
- **The worker has no network and sees only `/in` and `/out`** (I3); a hostile command forges no report and leaves nothing to the next caller.
- **"Verified" is our verifier's build-and-run report**; a `flagged` skill is admitted because its worker has no network, and the scan is an extra signal.
- **The verifier allows one base image and one apt package**, reviewed by pull request.
- **A vote weighs what the machine signed** and only its payer votes, once per receipt (I10); a fake review costs a real call.
- **A later revoked skill's receipts still vote:** they stand on real payments.
- **A receipt cannot vote twice across deployments:** `ReceiptVotes` retires the previous one before opening (PR #60).
- **Three residual side channels are measured and small:** run duration (≈ 4 bits a call), answer size seen by the operator, and numbers sent to the gateway.
- **A long call is paid by a one-call prepaid credit**, and a per-call payer starts only inside its window; `video-cut`'s worst case passes every window.
- **The credit cap holds a full day of runs:** 10,000 unspent credits, 20 per payer.
- **A kept answer is served twice at most**, and a payer whose download breaks is served again, never paid twice.
- **`video-cut` gives 75 s per command and 30 s for its plan**, one call at a time, a second call refused unpaid.
- **`video-cut` 1.0.1 asks for 6,000 output tokens and used its AI plan on its first paid run** (10 captioned segments, December 6).
- **A gate keeps its pending splits in memory**, and the ledger's revenue line without a split line shows a restart.
- **A caller who disconnects before the answer is not charged.**
- **Any creator publishes by reviewed pull request**, and the Publish page walks the six steps.

## Online agents

- **The panel signs nothing; the vault and Hedera's allowances bound the spend.** The panel is read-only by construction.
- **Launches are signed by the vault owner's key** (`owner.json`, checked against the mirror node), at most 3 live agents per owner on a host, 5 launches a minute, one live agent per visitor outside the team.
- **The confirmation dialog binds the exact spend** with a mandatory field; automation may answer it, the vault still caps.
- **Each swap route has an on-chain floor at half the pool's rate at launch:** the owner can raise it, and the agent can never sell below it.
- **Execution is guarded by the pool's quote at every turn (minus 1 % slippage) and by the vault's floor**; the decision reads the oracles.
- **On testnet the agent takes the better of V1 and V2, within a 50 % venue gap** (the two test pools are thin); it keeps its own minimum output.
- **The vault accepts an agent key only with a birth certificate signed by an admitted fleet host for that vault** (I6), and refuses over-cap, unlisted recipient, unlisted route, under-floor, expired, paused or stopped spends (I7).
- **You can stop the agent and cut its budget without the enclave** (I8); the Sentinel can only pause, never resume or spend (I17); above the soft limit nothing runs without your approval of that exact swap (I18).
- **The first top-up gets 1,500,000 gas on the browser host** (1,000,000 on the host that runs `dca-5`), enough for the token association and the decision.
- **The model gets 6,000 output tokens, reasoning included**, under the gateway's 8,192 cap; a typical call takes 5 to 16 s.
- **The 7-day price history survives a failed read** (PR #89), and an unknown outcome is journaled as possibly gone through, never sent again.
- **Each swap costs 1.85 to 1.95 HBAR on testnet** (gas used at testnet's rate), and `fleet_topup` sends more HBAR.
- **A revoked or disallowed host stops its agents at the next spend**; an expired admission alone does not.
- **AI spend is capped by the plan (20 USDC in all)**, and the vault's Circle USDC allowance is the hard bound.
- **Names are checked against the indexer before launch**; the site shows the newest on a clash.
- **The data seller's summary states facts only:** no advice words, every number from the facts sent, comparisons matching them; otherwise it sells the plain numbers.
- **ERC-8004 identities and verdicts are on the testnet registries**, and a withdrawn verdict disappears from the site.

## Site and workstation

- **The site's policy is strict:** scripts, styles and connections are `'self'` plus two relays; `data:` images are allowed because the front draws its pixel titles with them (no code, no request).
- **The browser check runs 112 views** (axe-core WCAG 2.1 A/AA, console, overflow, layout shift, keyboard) **under the real Content-Security-Policy**, all clean.
- **The demo credit is one per address, device and network a day**, and at most 3 per /24 or /48; a refused visitor is handed the Hedera and Circle faucets by `init`.
- **A refused skill payout stays visible:** the share is listed in `failedSplits`, and the Publish page says to associate before the first call.
- **The Chat's `/launch` refuses before any wallet window when the host has no room**, and its stop kills the vault and zeroes the allowances at once.
- **Revenue is counted only when its settlement shows on the mirror node** (`pending`, then `refused` after 180 s), and a revenue line never exceeds what its named transaction moved from that payer.
- **The faucet's money is followed 3 hops over 500 accounts, Circle USDC only**, through our machines' payouts; past that it counts as external. Only hand-confirmed outside buyers are published: one, CoPay.
- **The faucet keeps out for 24 hours an asker whose own account refused the USDC**, so a loop cannot drain its fees.
- **The "Net" on the books subtracts USDC costs**; the site says so next to it, and the External column carries revenue from others.
- **Blocky402, a public facilitator, settled every x402 payment we made** on testnet (its fee payer paid each fee); x402.org and Launa are the keyless backups.
- **No npm package:** our hosted one-line installer makes the clone and starts the assistant; nothing here runs an npm name we would have to trust.
- **The pane's engine checks pass** (`claude plugin validate`, 52 `claude plugin test` tests with the real 2.1.335 binary).
- **The Hashgraph Online listing is on chain as HCS-10/HCS-11** (accounts `0.0.11752348`, `0.0.11752351`); HOL's public index picks it up when its register API accepts (405 on December 5).
