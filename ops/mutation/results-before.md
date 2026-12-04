# Mutation results (written by `node ops/mutation/run.ts`)

| Mutant | Guard | File | What | Outcome | Seconds | First failing test, or why equivalent |
|---|---|---|---|---|---|---|
| M001 | G01 | `packages/cli/src/machine.ts` | the admission check removed | killed | 14.4 | × refuses before any byte when the configured key is not admitted 111ms |
| M002 | G01 | `packages/cli/src/machine.ts` | an expired admission accepted | killed | 19.1 | × refuses when a relay says admitted but the admission it returns has already expired 99ms |
| M003 | G01 | `packages/cli/src/machine.ts` | an admission expiring this very millisecond accepted (<= to <) | survived | 19.5 |  |
| M004 | G01 | `packages/cli/src/machine.ts` | an admitted key with no admission record on chain accepted (a made-up HPKE key used) | survived | 15.3 |  |
| M005 | G02 | `packages/cli/src/machine.ts` | the HPKE key taken from the machine's /attestation instead of the chain | killed | 14.9 | × seals to the HPKE key admitted on chain, even when the machine's /attestation names another key 188ms |
| M006 | G03 | `packages/cli/src/machine.ts` | a machine answering with another key than the configured one accepted | survived | 16.8 |  |
| M007 | G03 | `packages/cli/src/machine.ts` | a machine claiming another role accepted (first read) | killed | 17.1 | × P2: the role a machine claims in /attestation never reaches the tool's message 23ms |
| M008 | G03 | `packages/cli/src/machine.ts` | a machine claiming another role accepted (configured key) | killed | 13.7 | × P2: the role a machine claims in /attestation never reaches the tool's message 15ms |
| M009 | G04 | `packages/cli/src/machine.ts` | a GPU attestation signed by any key accepted | killed | 13.8 | × refuses when the GPU link is not verified (a model attestation signed by another key) 120ms |
| M010 | G04 | `packages/cli/src/machine.ts` | a GPU attestation saying not verified accepted | survived | 11.4 |  |
| M011 | G04 | `packages/cli/src/machine.ts` | an expired GPU attestation accepted | survived | 11.4 |  |
| M012 | G05 | `packages/cli/src/bridge/gateway.ts` | the gateway never re-verified | killed | 12.1 | × re-checks the admission after 10 minutes, and stops when it is gone 142ms |
| M013 | G05 | `packages/cli/src/bridge/gateway.ts` | re-verification every hour instead of 10 minutes | killed | 12.4 | × re-checks the admission after 10 minutes, and stops when it is gone 201ms |
| M014 | G05 | `packages/cli/src/bridge/gateway.ts` | a verified gateway reused past its admission's expiry | survived | 12.1 |  |
| M015 | G05 | `packages/cli/src/bridge/gateway.ts` | a verified gateway reused past its GPU attestation's expiry | survived | 15.1 |  |
| M016 | G06 | `packages/cli/src/payments.ts` | another network accepted | equivalent | 19.2 | the x402 client registers only `hedera:testnet` with the exact Hedera scheme (`client.register(X402_NETWORK, new ExactHederaScheme(…))`), so the library never selects requirements of another network or scheme and the hook never sees one; payments.test.ts "refuses another asset, another network…" passes with and without this line, which stays as defense in depth |
| M017 | G06 | `packages/cli/src/payments.ts` | another scheme accepted | equivalent | 27.2 | the x402 client registers only `hedera:testnet` with the exact Hedera scheme (`client.register(X402_NETWORK, new ExactHederaScheme(…))`), so the library never selects requirements of another network or scheme and the hook never sees one; payments.test.ts "refuses another asset, another network…" passes with and without this line, which stays as defense in depth |
| M018 | G06 | `packages/cli/src/payments.ts` | another token than Circle USDC accepted | killed | 24.6 | × refuses another asset, another network and an unexpected price 41ms |
| M019 | G06 | `packages/cli/src/payments.ts` | an amount other than the registered price accepted | killed | 24.1 | × refuses another asset, another network and an unexpected price 17ms |
| M020 | G07 | `packages/cli/src/payments.ts` | the payTo check's refusal ignored | killed | 27.8 | × refuses a payTo changed by one character, before signing 8ms |
| M021 | G07 | `packages/cli/src/payments.ts` | the payee binding to the verified key removed (H4) | killed | 30.9 | × refuses an admitted payTo that is the agent wallet of the claimed identity but not the verified machine 66ms |
| M022 | G07 | `packages/cli/src/payments.ts` | a malformed payee no longer refused by its form | survived | 23 |  |
| M023 | G08 | `packages/cli/src/payments.ts` | a cap refusal ignored (signed anyway) | killed | 17.7 | × I11: a 2 USDC pack under the 0.20 per-call cap is not signed, nothing is sealed, nothing is counted 132ms |
| M024 | G08 | `packages/cli/src/payments.ts` | a settled payment given back to the day's count | survived | 19.2 |  |
| M025 | G09 | `packages/cli/src/spend.ts` | an allowed reservation not written to the shared file | killed | 14.3 | × never lets a day's total pass the daily cap, counts exactly what is held, and refuses only what would pass a cap 360ms |
| M026 | G09 | `packages/cli/src/spend.ts` | a damaged spending file read as empty (the day restarts at 0) | survived | 15.9 |  |
| M027 | G10 | `packages/cli/src/mcp/skills.ts` | skill_add installs a manifest whose hash differs from the chain | killed | 16.7 | × refuses a manifest changed by one byte (I5), and writes nothing 39ms |
| M028 | G11 | `packages/cli/src/mcp/skills.ts` | skill_run ignores the installed bytes' hash | killed | 17.7 | × an installed manifest changed on disk afterwards: skill_run refuses, contacts no machine and signs nothing 87ms |
| M029 | G11 | `packages/cli/src/mcp/skills.ts` | skill_run ignores a new hash on chain since the install | survived | 12 |  |
| M030 | G15 | `packages/cli/src/mcp/skills.ts` | any status but none installs (revoked, rejected) | killed | 11.9 | × a skill revoked on Hedera after its install: skill_run refuses, contacts no machine and signs nothing 115ms |
| M031 | G15 | `packages/cli/src/mcp/skills.ts` | a flagged skill installs without the person's tick | killed | 12.6 | × installs a flagged skill only after an explicit confirmation 51ms |
| M032 | G15 | `packages/cli/src/mcp/skills.ts` | a flagged skill runs without the person's tick | killed | 11.7 | × asks before running a flagged skill, and never opens a dialog for a verified one 82ms |
| M033 | G12 | `packages/cli/src/mcp/confirm.ts` | an accepted dialog with the box unticked confirms | killed | 12 | × accepted with an empty or a wrong value: nothing is spent 23ms |
| M034 | G12 | `packages/cli/src/mcp/confirm.ts` | any non-empty typed text confirms | killed | 11.8 | × accepted with an empty or a wrong value: nothing is spent 17ms |
| M035 | G12 | `packages/cli/src/mcp/confirm.ts` | a declined dialog confirms | killed | 12.2 | × declined: nothing is spent 52ms |
| M036 | G12 | `packages/cli/src/mcp/confirm.ts` | a malformed request (no mandatory field) is shown anyway | killed | 11.7 | × refuses a malformed request (no field, empty value) without showing anything 11ms |
| M037 | G12 | `packages/cli/src/mcp/confirm.ts` | a host without form dialogs is not refused up front | survived | 11.3 |  |
| M038 | G13 | `packages/cli/src/mcp/fleet/tools.ts` | an invalid mandatory field counts as confirmed | killed | 11.6 | × {"confirmed":false,"reason":"invalid"} → confirmation-invalid, nothing signed 27ms |
| M039 | G13 | `packages/cli/src/mcp/fleet/tools.ts` | a plain refusal (false) counts as confirmed | killed | 11.7 | × false → confirmation-declined, nothing signed 34ms |
| M040 | G13 | `packages/cli/src/mcp/fleet/tools.ts` | a host that cannot show the dialog goes on | killed | 11.9 | × "throw" → confirmation-unsupported, nothing signed 33ms |
| M041 | G16 | `packages/cli/src/mcp/fleet/tools.ts` | fleet_stop never sets the allowances to 0 | killed | 11.6 | × stop kills the vault and, when asked, sets both allowances to 0 29ms |
| M042 | G14 | `packages/cli/src/mcp/fleet/plan.ts` | the floor ten times lower | killed | 11.5 | × transcribes the sentence into the demo rules and total budget, and signs nothing 36ms |
| M043 | G17 | `packages/sdk/src/caps.ts` | a zero amount allowed | killed | 5.5 | × decides each payment as a sequential count per UTC day, and a day's total never exceeds the cap 19ms |
| M044 | G17 | `packages/sdk/src/caps.ts` | the per-call cap loosened by one base unit | killed | 11.3 | × allows exactly the caps, and not one unit more 7ms |
| M045 | G17 | `packages/sdk/src/caps.ts` | the per-call cap removed | killed | 7.3 | × refuses a price of 2 USDC with a per-call cap of 0.20, and signs a pack at 0.15 23ms |
| M046 | G17 | `packages/sdk/src/caps.ts` | the daily cap loosened by one base unit | killed | 11.3 | × allows exactly the caps, and not one unit more 64ms |
| M047 | G18 | `packages/sdk/src/caps.ts` | an allowed reservation not counted | killed | 13.6 | × counts per UTC day 9ms |
| M048 | G18 | `packages/sdk/src/caps.ts` | reservations no longer serialized | killed | 6.3 | × decides each payment as a sequential count per UTC day, and a day's total never exceeds the cap 18ms |
| M049 | G18 | `packages/sdk/src/caps.ts` | a day's total may go below zero (an over-release adds budget) | killed | 11.6 | × gives back a reservation whose payment failed 10ms |
| M050 | G19 | `packages/sdk/src/payTo.ts` | the admission check removed | killed | 5.7 | × decides as the spec says, for every form of payTo, agent id and world 85ms |
| M051 | G19 | `packages/sdk/src/payTo.ts` | an unknown role accepted | killed | 13.4 | × refuses an unknown account, a malformed payTo or role, and fails closed when a read fails 15ms |
| M052 | G20 | `packages/sdk/src/payTo.ts` | the agentWallet binding removed | killed | 27.2 | × refuses when the identity's agent wallet is another key, unset, or not given 26ms |
| M053 | G20 | `packages/sdk/src/payTo.ts` | a zero agentWallet not refused as such | killed | 26.7 | × refuses when the identity's agent wallet is another key, unset, or not given 192ms |
| M054 | G20 | `packages/sdk/src/payTo.ts` | a failed read pays (fail open) | killed | 15.2 | × refuses an unknown account, a malformed payTo or role, and fails closed when a read fails 28ms |
| M055 | G20 | `packages/sdk/src/payTo.ts` | a negative agent id accepted | killed | 12.4 | × decides as the spec says, for every form of payTo, agent id and world 198ms |
| M056 | G21 | `packages/sdk/src/textFilter.ts` | control and bidi characters no longer refused | killed | 10.6 | × refuses an instruction word in any case, and with a zero-width or control character inside it 43ms |
| M057 | G21 | `packages/sdk/src/textFilter.ts` | mixed-script look-alikes no longer refused | killed | 14 | × reports every issue kind 7ms |
| M058 | G21 | `packages/sdk/src/textFilter.ts` | e-mail addresses no longer refused | killed | 10.1 | × withholds a reason with a link, an e-mail, code or instruction words 7ms |
| M059 | G21 | `packages/sdk/src/textFilter.ts` | leet-spelled instructions no longer refused | killed | 11.4 | × refuses an instruction word with digits read as letters (1gnore, 5ystem, 3xecute) 5ms |
| M060 | G21 | `packages/sdk/src/textFilter.ts` | tool names no longer refused | survived | 11.2 |  |
| M061 | G21 | `packages/sdk/src/textFilter.ts` | text hidden by invisible characters read only one way | killed | 10.3 | × refuses an instruction phrase whose words are parted by any hidden or blank character (Hangul filler, braille blank, soft hyphen, U+2062) 9ms |
| M062 | G22 | `packages/sdk/src/textFilter.ts` | the raw reason (before cleaning) not checked | killed | 11.4 | × refuses an instruction phrase whose words are parted by any hidden or blank character (Hangul filler, braille blank, soft hyphen, U+2062) 62ms |
| M063 | G22 | `packages/sdk/src/textFilter.ts` | the shown (cut) reason not checked | killed | 9 | × what it shows always passes the check, for any text and any length limit (the cut included) 62ms |
| M064 | G23 | `packages/sdk/src/textFilter.ts` | a summary one character too long accepted | killed | 11.7 | × refuses an injected summary (I4) 59ms |
| M065 | G23 | `packages/sdk/src/textFilter.ts` | a summary with a line break accepted | killed | 9.7 | × refuses an empty, long, multi-line or injected summary 6ms |
| M066 | G23 | `packages/sdk/src/textFilter.ts` | a summary of spaces accepted | survived | 10.7 |  |
| M067 | G24 | `packages/sdk/src/birthCertificate.ts` | a certificate signed by another key than its stated host accepted | killed | 10 | × refuses a certificate changed after signing 23ms |
| M068 | G24 | `packages/sdk/src/birthCertificate.ts` | a certificate naming another vault accepted | killed | 10.1 | × refuses the certificate of another vault 51ms |
| M069 | G24 | `packages/sdk/src/birthCertificate.ts` | a certificate naming other rules accepted | killed | 12.7 | × sign then verify gives back the host and the digest; the expected host, vault and rules are checked 2380ms |
| M070 | G24 | `packages/sdk/src/birthCertificate.ts` | a certificate of another host than expected accepted | killed | 9.6 | × refuses an agent not born from the admitted host 53ms |
| M071 | G25 | `packages/sdk/src/receipts.ts` | a receipt signed by another key than its stated signer accepted | killed | 11.1 | × refuses a receipt changed after signing 101ms |
| M072 | G25 | `packages/sdk/src/receipts.ts` | a receipt of another machine than expected accepted | killed | 8 | × refuses a receipt signed by another key than the expected one 21ms |
| M073 | G26 | `packages/sdk/src/hashscan.ts` | a HashScan link with a user part (`@`) accepted | equivalent | 6.1 | `HASHSCAN_URL_RE` is anchored at both ends and allows only digits, dots and dashes after the fixed `https://hashscan.io/testnet/<kind>/` prefix, so no string with `@` can match it: the `@` test is redundant (kept as a readable second guard) |
| M074 | G27 | `enclave/kit/src/x402.ts` | a payment seen before served again | killed | 5 | × refuses the same Hedera transaction under another wrapping before any work 190ms |
| M075 | G27 | `enclave/kit/src/x402.ts` | a payment not reserved before the first await | survived | 5.3 |  |
| M076 | G28 | `enclave/kit/src/x402.ts` | a payment that does not match the requirements goes on | survived | 4.7 |  |
| M077 | G28 | `enclave/kit/src/x402.ts` | a payment the facilitator finds invalid accepted | survived | 4.8 |  |
| M078 | G29 | `enclave/kit/src/x402.ts` | a transaction settled before accepted again | killed | 4.8 | × gives a payment back when the work failed (nothing settled), and refuses a transaction id settled before 35ms |
| M079 | G29 | `enclave/kit/src/x402.ts` | a settlement without a transaction id accepted | survived | 5.1 |  |
| M080 | G30 | `enclave/kit/src/machine.ts` | a payment whose valid start is in the future accepted | killed | 4.9 | × is refused before any work (before: the work had the whole request limit, then Hedera would refuse the transfer) 184ms |
| M081 | G30 | `enclave/kit/src/machine.ts` | the settlement margin dropped from the expiry check | killed | 5.4 | × refuses at once, before any work, a payment whose window is already within the settlement margin 30ms |
| M082 | G30 | `enclave/kit/src/machine.ts` | the work no longer cut at the payment's window | killed | 32.9 | × stops the work before the window ends (not at the far longer request limit), answers 504 and settles nothing 30003ms |
| M083 | G30 | `enclave/kit/src/machine.ts` | the paid call limit 30 s longer than the window allows | killed | 12.3 | × a call answered just at the limit, its payment signed with the shortest window and sent at once, still has the settlement margin 1ms |
| M084 | G31 | `enclave/kit/src/machine.ts` | a 400 answer charged | survived | 5.9 |  |
| M085 | G31 | `enclave/kit/src/machine.ts` | 4xx answers charged | killed | 10.5 | × keeps no uncharged answer: a retry of an error answer is refused as before (the client seals a new request) 21ms |
| M086 | G31 | `enclave/kit/src/machine.ts` | a billed error not counted against its payer | killed | 5.5 | × is not charged, counts, and past the day's allowance the payer is refused before any work 206ms |
| M087 | G31 | `enclave/kit/src/machine.ts` | a payer at its billed errors' allowance served | killed | 5.2 | × is not charged, counts, and past the day's allowance the payer is refused before any work 95ms |
| M088 | G32 | `enclave/kit/src/machine.ts` | a call whose caller has gone is settled anyway | killed | 36.2 | × a payer who hangs up after the work is refused, before any work, past its daily allowance 210ms |
| M089 | G32 | `enclave/kit/src/machine.ts` | a waiting retry no longer counts as the caller | killed | 12.1 | × a retry that stays still makes the dropped call its own: settled once, answered (PR 74 kept) 30ms |
| M090 | G34 | `enclave/kit/src/machine.ts` | two x402 payments of one payer in flight at once | killed | 34.4 | × one x402 payment of a payer at a time: the second is refused while the first is served, then served 30002ms |
| M091 | G34 | `enclave/kit/src/machine.ts` | no limit of calls in flight per payer | survived | 5 |  |
| M092 | G34 | `enclave/kit/src/machine.ts` | a payer past its unpaid work served | killed | 4.9 | × a payer who hangs up after the work is refused, before any work, past its daily allowance 35ms |
| M093 | G34 | `enclave/kit/src/machine.ts` | a second copy of a request being served waits too | killed | 33.2 | × copies of a paid call's bytes cannot hold the machine's slots: one waits without a slot, the others are refused at once 30002ms |
| M094 | G33 | `enclave/kit/src/answerCache.ts` | a kept answer replayed without limit | killed | 5.1 | × a kept answer is served again a few times at most, then its bytes are refused as a replay 30ms |
| M095 | G33 | `enclave/kit/src/answerCache.ts` | kept answers never expire | killed | 5 | × a resend after the answer was forgotten is refused before any payment is read: a payment on it is never charged 15ms |
| M096 | G33 | `enclave/kit/src/answerCache.ts` | an answer larger than the cache kept | killed | 5.2 | × the cache is bounded: oldest first, and an answer larger than the whole budget is not kept 4ms |
| M097 | G33 | `enclave/kit/src/answerCache.ts` | the answer keyed by the first 32 bytes (enc) only, not the whole message | survived | 5 |  |
| M098 | G35 | `enclave/gateway/src/provider.ts` | a session used past the attestation's expiry | survived | 3.5 |  |
| M099 | G35 | `enclave/gateway/src/provider.ts` | an already expired verification accepted | survived | 3.5 |  |
| M100 | G35 | `enclave/gateway/src/provider.ts` | a session never refreshed | survived | 3.6 |  |
| M101 | G36 | `enclave/gateway/src/credits.ts` | a token signed by any key accepted | killed | 3.7 | × refuses the token of another payer (proof by another key), a forged token, and a token for another model 18ms |
| M102 | G36 | `enclave/gateway/src/credits.ts` | an expired pack accepted | survived | 3.5 |  |
| M103 | G36 | `enclave/gateway/src/credits.ts` | a pack used for another model | killed | 3.8 | × refuses the token of another payer (proof by another key), a forged token, and a token for another model 25ms |
| M104 | G36 | `enclave/gateway/src/credits.ts` | another payer's proof accepted | killed | 3.5 | × refuses the token of another payer (proof by another key), a forged token, and a token for another model 15ms |
| M105 | G36 | `enclave/gateway/src/credits.ts` | a token without the payer's proof accepted | killed | 3.8 | × in the default configuration, refuses a bare token (a stolen token alone spends nothing) 9ms |
| M106 | G36 | `enclave/gateway/src/credits.ts` | a call larger than the units left accepted | killed | 63.6 | × a call takes the units of its size; the receipt and the ledger line name them; a call larger than what is left is refused, the pack kept 155ms |
| M107 | G36 | `enclave/gateway/src/credits.ts` | units not held before the await | killed | 63.6 | × U1: a credit holder who hangs up during each answer gets the provider's work for free, call after call 248ms |
| M108 | G37 | `enclave/gateway/src/budget.ts` | the calls in flight no longer hold the budget | killed | 33.9 | × concurrent calls cannot all pass: each holds its estimate before it is forwarded 30004ms |
| M109 | G37 | `enclave/gateway/src/budget.ts` | the estimate not held | killed | 33.6 | × a call whose estimate would pass the budget gets an inner 503 before anything is forwarded, and is not charged 20ms |
| M110 | G37 | `enclave/gateway/src/budget.ts` | a spent day still serves | survived | 3.7 |  |
| M111 | G38 | `enclave/skill-base/src/split.ts` | a split that does not add up to 10,000 bps accepted | killed | 9.7 | × refuses a split that does not add up to 10000 4ms |
| M112 | G38 | `enclave/skill-base/src/split.ts` | the platform's part rounded down too (the dust lost) | killed | 10 | × sums exactly, whatever the amount 8ms |
| M113 | G38 | `enclave/skill-base/src/split.ts` | a negative amount split | survived | 10.7 |  |
| M114 | G38 | `enclave/skill-base/src/split.ts` | a net base below zero | killed | 10.5 | × shares the net (price less the plan) by default, the whole price in gross 8ms |
| M115 | G39 | `enclave/skill-base/src/split.ts` | a payment queued twice while pending | killed | 11.9 | × splits a payment once, even when it is queued twice 10ms |
| M116 | G39 | `enclave/skill-base/src/split.ts` | a payment split again after it was done | killed | 10.3 | × splits a payment once, even when it is queued twice 8ms |
| M117 | G40 | `enclave/skill-base/src/credit.ts` | a credit signed by any key accepted | killed | 9.7 | × a credit of one machine is refused by another machine of the same skill, before any work 131ms |
| M118 | G40 | `enclave/skill-base/src/credit.ts` | a credit for another skill or version accepted | equivalent | 9.7 | a credit is looked up in this machine's own book first (`this.#credits.get(fields.id)`: unknown → refused), and a book only holds the credits it issued, all for its own skill and version, signed by its own key; so no token that passes the signature and the look-up can name another skill or version. The check stays as a second guard |
| M119 | G40 | `enclave/skill-base/src/credit.ts` | a credit without the payer's proof accepted | killed | 10.1 | × is bound to its payer: no proof, or another key's proof, is refused before any work 22ms |
| M120 | G40 | `enclave/skill-base/src/credit.ts` | another payer's proof accepted | killed | 10.2 | × a payer's proof for one body does not pay for another body (a captured proof cannot be moved) 294ms |
| M121 | G40 | `enclave/skill-base/src/credit.ts` | a spent credit used again | killed | 9.4 | × serves one call per credit: a failed call gives it back, a charged one spends it 470ms |
| M122 | G40 | `enclave/skill-base/src/credit.ts` | a credit held by another call used at once | killed | 9.5 | × two sealed calls at once with one credit over HTTP: one is served and charged, the other refused before any work 764ms |
| M123 | G41 | `enclave/skill-base/src/gate.ts` | a per-call payment starts whatever its window | killed | 11.4 | × is refused before any work when its time left is under the worst case (402, not charged: red team 2, G1, closed the window's gap) 151ms |
| M124 | G41 | `enclave/skill-base/src/gate.ts` | a credit's call refused by the per-call window | survived | 10.1 |  |
| M125 | G41 | `enclave/skill-base/src/gate.ts` | a queued call starts whatever time is left | killed | 12.2 | × answers 503 busy, without any charge, to a call that waited too long; serves one that did not 655ms |
| M126 | G42 | `enclave/skill-base/src/compose.ts` | the worker built with a network | killed | 13.7 | × video-cut: passes I14 and our worker checks, worker without network and with only /in and /out 118ms |
| M127 | G42 | `enclave/skill-base/src/compose.ts` | a $ allowed in the worker's environment | killed | 14.6 | × refuses TODOs, unpinned images, a missing gateway and secrets in the worker's environment 118ms |
| M128 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | the worker's network_mode not checked | survived | 12.2 |  |
| M129 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | a writable worker root accepted | survived | 11.2 |  |
| M130 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | cap_drop ALL not required | survived | 11.3 |  |
| M131 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | other worker volumes accepted | killed | 18.4 | × refuses a forbidden setting in any service, in any YAML style 9535ms |
| M132 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | a $ in the worker's environment accepted | survived | 10.9 |  |
| M133 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | worker keys outside the allowlist accepted | killed | 20 | × runs them for a skill: role, and also when no role is given (the deploy wrapper without --role) 24ms |
| M134 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | another worker user accepted | killed | 11.2 | × runs them for a skill: role, and also when no role is given (the deploy wrapper without --role) 34ms |
| M135 | G43 | `enclave/deploy/src/skillComposeCheck.ts` | the worker's capabilities not checked | killed | 11.2 | × runs them for a skill: role, and also when no role is given (the deploy wrapper without --role) 45ms |
| M136 | G44 | `enclave/deploy/src/composeCheck.ts` | escape keys (cap_add, devices, …) accepted | killed | 9.2 | × inference: refuses cap_add: SYS_ADMIN 7ms |
| M137 | G44 | `enclave/deploy/src/composeCheck.ts` | privileged other than false accepted (allowlist half) | killed | 9.9 | × inference: refuses privileged as the string 'yes' (YAML 1.1 for Docker) 6ms |
| M138 | G44 | `enclave/deploy/src/composeCheck.ts` | a network_mode other than none accepted (allowlist half) | killed | 11.9 | × inference: refuses network_mode: bridge 7ms |
| M139 | G44 | `enclave/deploy/src/composeCheck.ts` | an image not pinned by digest accepted | killed | 12.7 | × refuses public logs or system information, a hidden proof, unpinned images, the Docker socket 52ms |
| M140 | G44 | `enclave/deploy/src/composeCheck.ts` | a service without security_opt accepted | killed | 12.7 | × inference: refuses no security_opt at all 14ms |
| M141 | G44 | `enclave/deploy/src/composeCheck.ts` | a dev-box service accepted | killed | 14.3 | × refuses the dev-box and each of its four marks 39ms |
| M142 | G44 | `enclave/deploy/src/composeCheck.ts` | port 22 no longer refused by the SSH check | killed | 13.1 | × refuses the dev-box and each of its four marks 24ms |
| M143 | G44 | `enclave/deploy/src/composeCheck.ts` | host bind mounts accepted | killed | 8.8 | × inference: refuses the VM's root folder mounted (/:/host) 19ms |
| M144 | G45 | `enclave/deploy/src/composeCheck.ts` | public logs accepted | killed | 11.2 | × refuses public logs or system information, a hidden proof, unpinned images, the Docker socket 22ms |
| M145 | G45 | `enclave/deploy/src/composeCheck.ts` | public sysinfo accepted | killed | 11.8 | × refuses public logs or system information, a hidden proof, unpinned images, the Docker socket 11ms |
| M146 | G45 | `enclave/deploy/src/composeCheck.ts` | any pre-launch script with a hash accepted | killed | 11.4 | × refuses a bash script, and any pre-launch script that the operator did not pin by its sha256 12ms |
| M147 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | a launch signed for another host accepted | killed | 5.8 | × refuses a launch signed for another host, expired, valid too long, or with a bad signature, before any read 44ms |
| M148 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | a signature expiring this very second accepted (<= to <) | killed | 4.9 | × clock skew: a signature valid 1 s or 600 s ahead is taken, 0 s or 601 s is not 61ms |
| M149 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | an expired signature accepted | killed | 5.6 | × clock skew: a signature valid 1 s or 600 s ahead is taken, 0 s or 601 s is not 66ms |
| M150 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | a signature valid for longer than 10 minutes accepted | killed | 5.2 | × clock skew: a signature valid 1 s or 600 s ahead is taken, 0 s or 601 s is not 45ms |
| M151 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | a used signature not refused at its check | killed | 5.3 | × a malleated ECDSA signature (s → n − s) of a used launch is the same launch: refused as used, no read 54ms |
| M152 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | a used signature not refused after the await (two at once) | survived | 5.1 |  |
| M153 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | a used signature not marked | killed | 5.3 | × a malleated ECDSA signature (s → n − s) of a used launch is the same launch: refused as used, no read 43ms |
| M154 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | a bad signature accepted | killed | 6.8 | × the key type is the mirror node's: an ED25519 signature for an ECDSA account, and the reverse, are refused 365ms |
| M155 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | an unsigned launch accepted | killed | 5.9 | × refuses an unsigned launch before any read 43ms |
| M156 | G46 | `enclave/fleet-host/src/host/fleetHost.ts` | an owner account with a key list accepted | killed | 5.6 | × refuses an owner whose account has a key list 19ms |
| M157 | G47 | `enclave/fleet-host/src/host/fleetHost.ts` | an owner outside the allowlist launches | killed | 5.2 | × with an owner allowlist, refuses any other owner before any read 19ms |
| M158 | G47 | `enclave/fleet-host/src/host/fleetHost.ts` | one more live agent per owner than the cap | killed | 5.5 | × held: one owner's launches under way hold at most its cap (3) of the 4 places, so another owner still gets one 119ms |
| M159 | G47 | `enclave/fleet-host/src/host/fleetHost.ts` | an owner's share of the minute not limited | killed | 5 | × one owner's self-signed launches, refused after they count, no longer keep every other owner busy for the minute 282ms |
| M160 | G48 | `enclave/fleet-host/src/host/fleetHost.ts` | a vault owned by another account than the signer accepted | killed | 5.6 | × one owner's self-signed launches, refused after they count, no longer keep every other owner busy for the minute 213ms |
| M161 | G48 | `enclave/fleet-host/src/host/launchAuth.ts` | any EVM alias counts as the owner account | killed | 5.2 | × one owner's self-signed launches, refused after they count, no longer keep every other owner busy for the minute 225ms |
| M162 | G49 | `services/api/src/settlementAudit.ts` | a failed transaction's transfers counted | killed | 5.8 | × refuses a failed settlement, one that credited less than the lines claim, and one the mirror node never shows 49ms |
| M163 | G49 | `services/api/src/settlementAudit.ts` | another token's transfers counted | killed | 5.9 | × refuses a failed settlement, one that credited less than the lines claim, and one the mirror node never shows 160ms |
| M164 | G49 | `services/api/src/settlementAudit.ts` | the lines of one transaction not summed (a pack over-claimed) | killed | 6.7 | × a pack's calls are checked together, in order: the lines past what the purchase credited are refused, the honest ones before them stay counted 32ms |
| M165 | G49 | `services/api/src/settlementAudit.ts` | the payer's debit not summed across lines | killed | 6.9 | × A1: one transaction paying two machines counts each payer's debit once, across the ledgers 94ms |
| M166 | G49 | `services/api/src/settlementAudit.ts` | the payer's debit not checked | killed | 6 | × A1: one transaction paying two machines counts each payer's debit once, across the ledgers 61ms |
| M167 | G49 | `services/api/src/settlementAudit.ts` | a settlement missing after the grace stays pending | killed | 7.1 | × refuses a failed settlement, one that credited less than the lines claim, and one the mirror node never shows 188ms |
| M168 | G49 | `services/api/src/settlementAudit.ts` | a failed settlement not refused as such | killed | 6.7 | × refuses a failed settlement, one that credited less than the lines claim, and one the mirror node never shows 88ms |
| M169 | G50 | `services/api/src/classify.ts` | a team member's agent counted as external | killed | 5.7 | × counts every honestly settled line, and says so on each row 252ms |
| M170 | G50 | `services/api/src/classify.ts` | the demo runner's agents counted as external | survived | 5.5 |  |
| M171 | G50 | `services/api/src/classify.ts` | a partly used grant not counted | killed | 6.3 | × never counts our accounts, our machines or the team's agents as external 391ms |
| M172 | G50 | `services/api/src/classify.ts` | the owner's grant not used for its agents' payments | killed | 5.4 | × counts an agent's payment as its owner's 7ms |
| M173 | G51 | `services/api/src/faucetFollow.ts` | faucet money followed one hop only | killed | 5.6 | × follows the money hop after hop, never past what was granted, and never taints money that is not the faucet's 87ms |
| M174 | G51 | `services/api/src/faucetFollow.ts` | more than the grant marked as funded | killed | 5.4 | × review: what an account passes to our machines is at most the taint it received, over many payments 9ms |
| M175 | G51 | `services/api/src/faucetFollow.ts` | a machine passes on more taint than it received | killed | 5.8 | × review: what an account passes to our machines is at most the taint it received, over many payments 6ms |
| M176 | G52 | `services/verifier/src/verify.ts` | a published imageId that differs no longer rejects | killed | 5 | × a rebuild measures another digest (not reproducible): the published imageId no longer matches 283ms |
| M177 | G52 | `services/verifier/src/verify.ts` | a published packageHash that differs no longer rejects | killed | 4.6 | × a published packageHash different from the measured one is rejected 140ms |
| M178 | G52 | `services/verifier/src/verify.ts` | a manifest image that differs no longer rejects | killed | 4.8 | × a manifest image that is not the image built here is rejected; a placeholder is noted 157ms |
| M179 | G52 | `services/verifier/src/verify.ts` | no imageId computed counts as a match | survived | 4.7 |  |
| M180 | G52 | `services/verifier/src/verify.ts` | a worker image not pinned by digest counts as built | survived | 4.5 |  |
| M181 | G53 | `services/faucet/src/app.ts` | a recent grant to this device, address or client ignored | killed | 1.5 | × keeps the asker's place: an account that refuses the USDC cannot make the faucet pay fees again and again 45ms |
| M182 | G53 | `services/faucet/src/app.ts` | one more grant per network than the limit | killed | 1.3 | × red team F1: one IPv6 /48 (a free tunnel broker gives one) cannot take the day's demo credit, nor one IPv4 /24 14ms |
| M183 | G53 | `services/faucet/src/app.ts` | the day's USDC total not checked | killed | 1.3 | × stops at the global daily cap (grants and USDC), and serves again the next UTC day 9ms |
| M184 | G53 | `services/faucet/src/app.ts` | only the client key remembered (not the address or device) | killed | 1.4 | × once per IP, per address and per device in 24 h 8ms |
| M185 | G53 | `services/faucet/src/app.ts` | a long-zero address served | killed | 1.4 | × refuses bad input, and answers 503 while not configured 6ms |
| M186 | G54 | `services/demo-runner/src/budget.ts` | the configured total not capped by the hard maximum | killed | 2 | × no setting raises the total above 2 USDC 5ms |
| M187 | G54 | `services/demo-runner/src/budget.ts` | the hard maximum ten times higher | killed | 2.1 | × the cap stops spending at 2 USDC in total, across restarts 399ms |
| M188 | G55 | `contracts/src/AgentVault.sol` | the per-operation maximum removed | killed | 42.2 | [FAIL: next call did not revert as expected] test_I18_capsStillApplyToAnApprovedSpend() (gas: 587214) |
| M189 | G55 | `contracts/src/AgentVault.sol` | a paused vault still spends | killed | 43 | [FAIL: next call did not revert as expected] test_I17_aGuardianThatIsTheAgentCannotResume() (gas: 196882) |
| M190 | G55 | `contracts/src/AgentVault.sol` | a spend at the end date accepted (< to <=) | killed | 41.9 | [FAIL: next call did not revert as expected] test_I7_endDate_saucerUsdc() (gas: 362078) |
| M191 | G55 | `contracts/src/AgentVault.sol` | a single operation over the daily cap counted only by the window | survived | 43.3 |  |
| M192 | G56 | `contracts/src/AgentVault.sol` | the route's price floor ignored (any non-zero minimum) | killed | 42.3 | [FAIL: next call did not revert as expected] test_floor_aPoolMovedUnderItFillsNothing() (gas: 360636) |
| M193 | G57 | `contracts/src/AgentVault.sol` | a certificate citing another vault accepted | killed | 42.3 | [FAIL: next call did not revert as expected] test_I6_registerAgent_refusesCertificateCitingAnotherVault() (gas: 75898) |
| M194 | G57 | `contracts/src/AgentVault.sol` | a certificate signed by any key accepted | killed | 42.1 | [FAIL: next call did not revert as expected] test_I6_registerAgent_refusesCertificateSignedByANonAdmittedKey() (gas: 50844) |
| M195 | G58 | `contracts/src/EnclaveRegistry.sol` | an expired admission still counts | killed | 54.8 | [FAIL: assertion failed] test_vote_acceptsReceiptOfAMachineAdmittedBefore() (gas: 58482) |
| M196 | G59 | `contracts/src/ReceiptVotes.sol` | anyone votes with a receipt | killed | 54 | [FAIL: next call did not revert as expected] test_I10_otherCallerRefused() (gas: 164963) |
| M197 | G59 | `contracts/src/ReceiptVotes.sol` | a gateway (non-skill) receipt votes | killed | 23 | [FAIL: Error != expected error: ReceiptVotes: receipt not signed by an admitted machine != ReceiptVotes: not a skill receipt] test_vote_refusesInferenceReceiptsAndBadInput() (gas: 38599) |
| M198 | G59 | `contracts/src/ReceiptVotes.sol` | a receipt of nothing paid votes | killed | 22.5 | [FAIL: Error != expected error: ReceiptVotes: receipt not signed by an admitted machine != ReceiptVotes: nothing paid] test_vote_refusesInferenceReceiptsAndBadInput() (gas: 64447) |
