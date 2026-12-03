# Pre-event specs and plans (index)

These files were written **before** the hacking period opened (Thursday, December 3, 2026, 18:00 Paris time, 12:00 EST). They are **plain text only**: no code, no designs, no images. They describe what each piece must do, its rules and its tests. They are copied here unchanged, in French, as ETHGlobal asks teams who build with coding agents from specs to publish their specs and prompts.

- **Written:** December 1, 2026 (evening), updated December 2, 2026 (evening) for a team of five, the agents panel and the agent templates.
- **Proof of date:** our private preparation repository, commit `9d7a38c` (December 1, 2026, 20:02 Paris) for the first version and commit `c6d5a6b` (December 2, 2026, 22:56 Paris) for the last update before the start. The panel spec (S7) first appears in `c6d5a6b`.
- **How they were written:** with Claude Code, from the team's decisions; see [`../ai/README.md`](../ai/README.md). Everything written before the start is declared in [`../prior-work.md`](../prior-work.md).
- **Links** of the form `../research/…` or `../PLAN-A-5-…` point to our preparation notes. Those notes are not part of the product and are not copied here.
- `<nom>` stands for the product name, which was not chosen when the specs were written.

## Specs

| File | Piece | Written | Updated |
|---|---|---|---|
| [`00-index-fr.md`](00-index-fr.md) | The French index of the specs: shared rules (testnet only, the two test USDC tokens, no `permit` on Hedera USDC, keys never shown, the confirmation rule for fleet spending), and the list of changes | Dec 1 | Dec 2 |
| [`S1-contrats-hedera.md`](S1-contrats-hedera.md) | Hedera contracts and HCS topics: `EnclaveRegistry` (machine admission, ERC-8004 `tee-attestation` validation), `SkillRegistry`, `ReceiptVotes`, `AgentVault` (spending rules over HIP-336 allowances, no custody) | Dec 1 | Dec 2 |
| [`S2-enclaves.md`](S2-enclaves.md) | The enclave kit (keys in memory, dstack attestation, HPKE, receipts, x402), the private-inference gateway, machine admission on Phala Cloud (dstack 0.6.6 only, no SSH) | Dec 1 | Dec 2 |
| [`S3-poste-local.md`](S3-poste-local.md) | The local side: `npx <nom> init`, the local bridge (OpenAI and Anthropic APIs), the MCP server, the two wallets and their caps, the leak counter | Dec 1 | Dec 2 |
| [`S4-site-et-api.md`](S4-site-et-api.md) | The website, the indexer (`/api/fleet`, `/api/templates`), the demo credit, small services, discovery files | Dec 1 | Dec 2 |
| [`S5-competences-et-boutique.md`](S5-competences-et-boutique.md) | The skill format (generated `SKILL.md`), `video-cut`, the trapped demo skill, verification | Dec 1 | Dec 2 |
| [`S6-flotte.md`](S6-flotte.md) | The fleet host, the vault, the agent templates (Smart DCA+, Sentinel, data seller, threshold order, green light), the HCS journal, the legal position | Dec 1 | Dec 2 |
| [`S7-panneau-agents.md`](S7-panneau-agents.md) | The agents panel in Claude Code: the module (mod, MCP server, skills), the "Online agents" pane, the status band, notifications, the slash command | Dec 2 | Dec 2 |

## Plans

| File | What it is | Written | Updated |
|---|---|---|---|
| [`plans/BUILD-PLAN.md`](plans/BUILD-PLAN.md) | The build plan: slices 0 to 9, each one working end to end; capacity against scope; libraries; working rules | Dec 1 | Dec 2 |
| [`plans/ARCHITECTURE.md`](plans/ARCHITECTURE.md) | Pieces, flows F1 to F10, security invariants I1 to I18 (each with its test), data formats, repository layout | Dec 1 | Dec 2 |
| [`plans/SPIKES.md`](plans/SPIKES.md) | The Thursday-evening tests S0 to S9 (Hedera basics, on-chain DCAP, Phala, model provider, x402, mods and panel, oracles and swaps) | Dec 1 | Dec 2 |
| [`plans/TASKS.md`](plans/TASKS.md) | The task list, slice by slice, and the written instructions for overnight coding agents | Dec 1 | Dec 2 |

## Language

The specs are in French (the team's working language). The product, the repository and everything on screen are in English.
