# Thursday-evening tests (spikes): verdicts

The test plans are in [`specs/plans/SPIKES.md`](specs/plans/SPIKES.md). One file per test in `spikes/S<n>.md`; this page is the index.

| Test | What | Verdict |
|---|---|---|
| S0 | Accounts and tools | pending |
| S1 | Hedera basics (accounts, HTS USDC, HCS, JSON-RPC relays) | part 1 read-only done (both test USDC answer as ERC-20): [S1.md](spikes/S1.md); part 2 with keys |
| S2 | DCAP on Hedera (route A, B or C) | pending |
| S3 | A fresh Phala VM on dstack 0.6.6, no public logs | pending |
| S4 | Model provider (RedPill), OpenCode 1.x and 2.x, Claude Code | clients: **pass on the local network** (Claude Code 2.1.335 and 2.1.336, OpenCode 1.19.6 and 2.4.4 through the bridge, [`rehearsal.md`](rehearsal.md) § 6); RedPill provider: pending |
| S5 | x402 on Hedera | pending |
| S7 | Vault, HTS USDC in a contract, wake-ups, identity | part 1 read-only done (ERC-8004 registries and implementations): [S7.md](spikes/S7.md); part 2 with keys on Friday |
| S8 | Mods and the agents panel | pending |
| S9 | Oracles (Chainlink, Supra) and SaucerSwap quotes | **pass** (Dec 3, 17:40 UTC): [S9.md](spikes/S9.md) |
