# `@am/well-known`: the discovery files

Spec S4 § 3 and S5 § 2 (P1). At deploy time, this writes the three files the site serves under
`/.well-known/` (copy the output folder to `web/dist/.well-known/`):

| File | What |
|---|---|
| `agent-skills/index.json` | an Agent Skills discovery index (draft v0.2.0, `$schema` `https://schemas.agentskills.io/discovery/0.2.0/schema.json`): one entry per skill that is `verified` or `flagged` in `SkillRegistry`, `type: "skill-md"`, `url`, and `digest` = `sha256:` of **the exact `SKILL.md` the CLI's `skill_add` installs** (the CLI's own generator, with the chain's status). Our key `sealcell` adds the version, status, price, `SkillRegistry` and the on-chain `manifestHash` and `packageHash` |
| `agent-skills/<id>/SKILL.md` | that generated file |
| `ucp` | **a UCP discovery profile**, version `2026-08-25`: one REST service for the store (`<reversed domain>.skills`, endpoint `https://<domain>/api`), the payment handler `org.x402.exact` with `networks: ["hedera:testnet"]`, the asset `0.0.429274`, our paid routes (`<machine>/sealed/v1` per skill, `<gateway>/v1/credits`, the data seller's `GET <url>/v1/snapshot`), and links to the MCP, the agent-skills index, the ERC-8004 registration and `SkillRegistry`. Never called a "UCP checkout": payment is x402 |
| `agent-registration.json` | the ERC-8004 registration file for the domain (sdk `Erc8004RegistrationSchema`), naming our identities on Hedera testnet (`eip155:296:0x8004A818…`) |

## Inputs (with any one missing, it writes nothing and lists what is missing)

| Option | Environment | What |
|---|---|---|
| `--out <dir>` | `WELL_KNOWN_OUT_DIR` | where to write |
| `--domain <host>` | `WELL_KNOWN_DOMAIN` | our site's host (https) |
| `--api <url>` | `WELL_KNOWN_API_URL` | the indexer (default `https://<domain>`): `/api/skills` and `/api/skills/<id>/manifest` |
| `--deployments <file>` | `WELL_KNOWN_DEPLOYMENTS_FILE` | default `deployments/hedera-testnet.json` |
| `--agent-id <n>` (repeat) | `WELL_KNOWN_AGENT_IDS` (comma-separated) | our ERC-8004 agent ids |
| `--mcp-url <url>` | `WELL_KNOWN_MCP_URL` | the https page where an agent gets our MCP |
| `--machine <id>=<url>` (repeat) | `WELL_KNOWN_MACHINES` (`id=url,…`) | each skill machine's public URL |
| `--gateway-url <url>` | `WELL_KNOWN_GATEWAY_URL` | optional: the inference gateway |
| `--data-seller-url <url>` | `WELL_KNOWN_DATA_SELLER_URL` | optional: the data seller's public URL; without it, read from the API's `/api/machines` (the first verified `data-seller` with a `publicUrl`). Listed as the paid route `GET <url>/v1/snapshot` in `ucp` only, never as a service of the domain's ERC-8004 identities in `agent-registration.json` (the seller has its own identity, agentWallet and registration file: I16); only a public https URL (sdk `publicMachineUrl`), never fetched |
| `--no-chain-check` | | skip the I5 check against `SkillRegistry` (tests only) |

Each manifest served by the API is checked against `SkillRegistry` (its keccak256, I5) through the
relays (Hashio, `HEDERA_JSON_RPC_BACKUP_URL`, thirdweb); a manifest that differs is left out.

```sh
node services/well-known/src/cli.ts --out web/dist/.well-known --domain <host> --agent-id 212 \
  --mcp-url https://<host>/docs/mcp --machine video-cut=https://<machine> --machine trapped-demo=https://<machine>
pnpm --filter @am/well-known test   # offline
```

To check against the sources before publishing: the Agent Skills discovery draft
(`cloudflare/agent-skills-discovery-rfc`, v0.2.0) and HOL's own profile (`https://hol.org/.well-known/ucp`),
which these shapes follow (see the lane journal).
