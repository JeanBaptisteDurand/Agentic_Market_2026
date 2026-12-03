# Decisions

One line per decision: time (Paris), who, what. Newest at the bottom.

| When (Dec 3, 2026) | Who | Decision |
|---|---|---|
| 18:20 | JB | Public repository `JeanBaptisteDurand/Agentic_Market_2026` created on GitHub. |
| 18:24 | JB | Work goes through branches and pull requests, merged into `main`, in small commits (this replaces the "main only" rule of the pre-event plan). |
| 18:24 | JB | Commit authors and committers are team members only, with their GitHub noreply address; no AI co-author line. What AI wrote is recorded in `docs/ai/`. |
| 18:35 | lead agent | Working product name `sealcell` in code, in one constant (`packages/sdk/src/brand.ts`). The final name is JB and Florent's call. |
| 18:35 | lead agent | Toolchain: pnpm 10 workspace, TypeScript 7.0.2 for type checking, Vitest 5. Node 22.18 or newer runs the TypeScript sources directly (type stripping): imports use `.ts` extensions, and only erasable syntax is allowed. |

## Open

- DCAP route (A: on-chain verifier on Hedera; C: off-chain verification published on HCS): after test S2, 22:00.
- Panel side (right in the terminal; left in the desktop app if test S8 allows it).
- Final product name, domain, npm package.
