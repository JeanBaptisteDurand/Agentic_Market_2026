# sealcell: online agents beside the chat (Claude Code module)

One module for Claude Code (spec S7, `docs/specs/S7-panneau-agents.md`). It carries:

- **the mod**: the "Online agents" pane beside the chat, a line in the band above the prompt, toasts and notifications, an alert in the status line, and the `/sealcell` command (`/agents` is taken by Claude Code);
- **the MCP server declaration**: `node ${CLAUDE_PLUGIN_ROOT}/mcp/start.mjs`, which runs the server of `packages/cli` that `sealcell init` configured (it replaces `claude mcp add`, so the tools are not listed twice). The launcher runs only the command `init` wrote in the config folder (`mcp-command.json`, 0600: this CLI by absolute paths, or `npx --yes sealcell@x.y.z mcp` when `SEALCELL_PUBLISHED_VERSION` is set to an exact version); with no such file it stops and says to run `init`. It never asks npm for a name: the npm name `sealcell` is not ours yet (red team goal 8, C1). Reserve the name before anyone sets a published version;
- **two skills**: `launch-online-agent` (one sentence, `fleet_plan`, a draft card, then `fleet_launch`) and `manage-online-agents` (status, journal, pause, resume, stop, top up, the vault test, approve).

**The pane shows public data and signs nothing.** It holds no key and reads no file: its buttons call the module's MCP server, which signs with the owner's wallet. Every fleet spend (launch, top up, try the vault, approve) opens the MCP's confirmation dialog with a mandatory field (rule I15). A human confirms in a dialog, and the vault and the network cap the spend anyway.

Hedera testnet only. Not investment advice.

## Install

In a terminal session of Claude Code 2.1.292 or newer (tested on 2.1.335; the types are those of 2.1.330):

```
/plugin install sealcell --marketplace JeanBaptisteDurand/Agentic_Market_2026
```

From a shell: `claude plugin install sealcell --marketplace JeanBaptisteDurand/Agentic_Market_2026`. In the desktop app: + next to the prompt, Plugins, Add marketplace with `JeanBaptisteDurand/Agentic_Market_2026`, then Add plugin. `sealcell init` (from a clone: `node packages/cli/src/cli.ts init`) runs the same install, and writes the command the module's MCP server runs; install the module after `init`, or its MCP server says to run it. At the freeze, the install line names a git tag (`#v0.x`), not `main`.

Then type `/reload-plugins` in an open session (or start a new one), and `/sealcell`. For the pane beside the chat, type `/tui fullscreen` once.

Works in Claude Code (terminal, Desktop Code tab, VS Code). Not in the Claude chat app. Team or Enterprise policies may block it.

| Where | What you get |
|---|---|
| terminal, fullscreen, wide enough | the pane docked beside the chat (right side), 45 % of the width at most |
| terminal main screen, or narrow | the pane above the prompt, one line per agent; `/sealcell` suggests `/tui fullscreen` |
| Desktop Code tab | the pane; minimized, a one-line glance with no button |
| VS Code (2.1.299 or newer) | beside the chat from 800 px, else above the prompt; click, no shortcuts |
| `claude -p`, the Agent SDK, a phone, mods turned off | the `fleet_*` tools in the chat, and the agent's page on the site |

## What the pane shows

- **Header:** "3 agents · 0.42 USDC today · 1 to check", "updated 8 s ago · source: indexer".
- **Groups, in this order:** To check (Error, Offline, an unwanted refusal), Starting, Running, Paused, Stopped (folded, with its count).
- **Each agent, 4 lines:** state icon, name, agent template and AI model; today's spend and caps; last action, its age and its HashScan link; next run and AI spend.
- **Under the selected row only,** its buttons: `p` pause, `u` resume, `s` stop (asks first; "Also set its allowances to 0?" unchecked), `t` top up, `l` log. Enter on a row selects it; on the selected row, opens its detail.
- **Detail:** the rules and their hash against `policyOf`, the allowances left ("USDC not read" when the indexer could not read one, never 0), the last 20 journal lines with "AI decision (model)", the refusals in red (the demo one marked "test"), "Approve?" while a green-light request is pending and not past its hour (`a`; a swap shows the one swap it binds: "one swap of 1.50 USDC: 0.0.5449 → 0.0.15058 on SaucerSwap V2, at least 0.63 WHBAR out"; a swap whose route is not read yet says so, and the dialog shows it), then the last 3 settled ones as "Approved: … · usable for 28 min", "Done: …" or "Expired: …", with no button; the links (vault, ERC-8004 identity, host admission, orders topic), `v` to try the vault, `b` back.
- **A threshold order** is a row like the others ("● order-1 · Threshold order", no AI model, no AI spend, its next look in 30 min); filled once, the host's final stop shows it Stopped at once (a toast, no alert), as when it reaches its end date. Its detail shows its reference ("Reference 0.05036552 USD at its start · buys at 0.04986186 USD or under ↗", from the API's `reference`, the link to the message that set it).
- **A top-up's notice** draws every transaction it signed (`fleet_topup`'s `vault` and `links`; from an older MCP, its allowances' `link` and `hbarLink`), each once, through the same HashScan safe-link rule as the orders' proofs.
- **Footer:** "Host verified on Hedera ✓ · expires in 6 d ↗".
- **The draft card,** after the assistant called `fleet_plan`: the rules and total budget, the AI model the host will use ("AI model: DeepSeek V4.1 Flash", or "No AI: it follows its rule alone"), Launch, Edit in chat, Discard. A refused order or spend shows the MCP's message ("Approve: You declined the dialog: nothing was signed."), not its JSON.
- **No agent:** "No online agent yet.", an example to try ("Use this example" fills the prompt), the agent templates that really run, exactly as `/api/templates` lists them (the threshold order, the data seller, the green light only once the API lists it; a press fills its sentence). The data seller is a machine of its own, which `fleet_plan` cannot launch: it is shown with no button ("a machine that sells to other agents: buy its snapshot, nothing to launch") and a "See it ↗" link to `<apiBaseUrl>/data-seller`, built by the pane from its own option and a fixed path (never from a URL the API sent; none while `apiBaseUrl` is the placeholder). It is the pane's only link that is not HashScan, and the **demo fleet, read-only, with no button** (spectator mode).
- **The band:** "3 online agents · 0.42 USDC today · 1 to check"; a press opens the pane.
- **Toasts** for a trade and a refusal, a **notification** only when an agent turns "to check" (a toast where the host has none), the **status line** only while an agent is to check ("⚠ sealcell: 1 agent offline"). Only while a Claude Code session is open.

## Data

| Source | Read | When |
|---|---|---|
| the module's MCP, `fleet_list` | the owner's agents (public fields of `agents.json`, read by the MCP alone), the owner's public account, launches in progress | at start, after each order, every read |
| our indexer, `GET /api/fleet?owner=0.0.x` | the whole fleet (spec S4 § 2.1) | every 15 s while the pane is visible, 60 s otherwise |
| our indexer, `GET /api/agents/<name>?owner=0.0.x` | one agent's detail | when it opens, then every 15 s while open |
| our indexer, `GET /api/templates` | the agent templates that run | when the owner has no agent |
| the Hedera mirror node (no key) | when the indexer fails: each agent's journal (alive?), the owner's last order (paused? stopped?), its HBAR | every 30 s while visible; the pane says "source: mirror node" |

The mod sends GET requests only, to the hosts its options name.

## Options

Set them in `/config` (or `pluginConfigs.sealcell.options` in settings).

| Option | Default | What it is |
|---|---|---|
| `apiBaseUrl` | `https://domain-not-chosen.invalid` | our site and indexer. **The domain is not chosen yet**: this placeholder never resolves, so until it is set the pane reads the mirror node. Set it (and `network.hosts` in `plugin.json`) when the domain is bought. |
| `owner` | empty | the owner account `0.0.x`; empty means the MCP gives it |
| `demoOwner` | empty | the demo fleet's owner account (a new account made for the demo, never a team member's: JB's decision of December 4); shown read-only to anyone with no agent |
| `mirrorNodeUrl` | `https://testnet.mirrornode.hedera.com` | the mirror node of the fallback |
| `turnMinutes` | `60` | an agent's turn; 2 silent turns mean Offline in the fallback (set it to the demo's real period) |
| `spendVia` | `mcp` | `mcp`: a spend button calls the MCP, which asks for confirmation; `chat`: it fills the prompt, and the assistant's call opens the same dialog (the other way of spec S7 § 10.2, for test S8) |

## What `claude plugin validate` lists

The mod calls only the interface, the clock, its state and store, our MCP and HTTP GET; no file, no program:

```
types ./types/index.d.ts declares state: sealcell.fleet, sealcell.ui, sealcell.draft, sealcell.detail
./register.tsx hooks: session.start, command.run{command=sealcell}, ui.close{id=online-agents}, tool.call{tool=/"^mcp__(?:plugin_sealcell_)?sealcell__fleet_[a-z_]+$"/}, ui.render{component=Pane, requestId=online-agents}, ui.render{component=AbovePrompt}
./register.tsx calls: $.clock.after, $.clock.every, $.clock.now, $.command.register, $.http.fetch, $.mcp.call, $.mcp.connect, $.prompt.fill, $.state.get, $.state.set, $.store.get, $.store.set, $.ui.notify, $.ui.open, $.ui.panes, $.ui.resolve, $.ui.status, $.ui.toast
mcpServers: sealcell stdio node ["${CLAUDE_PLUGIN_ROOT}/mcp/start.mjs"]
skills: sealcell:launch-online-agent, sealcell:manage-online-agents
Hosts: 296.rpc.thirdweb.com (declared), domain-not-chosen.invalid (declared), testnet.hashio.io (declared), testnet.mirrornode.hedera.com (declared)
```

The `tool.call` hook only watches the model's own `fleet_*` calls (to show `fleet_plan`'s draft and read the fleet again after an order); it never changes or holds a call.

## Develop

```
pnpm --filter @am/claude-plugin test          # Vitest: the pure model (unit/), offline
pnpm --filter @am/claude-plugin typecheck     # the model and its unit tests
CLAUDE_BIN=<path to claude> pnpm --filter @am/claude-plugin test:mod   # claude plugin test: the mod on 4 surfaces
CLAUDE_BIN=<path to claude> pnpm --filter @am/claude-plugin validate
CLAUDE_CODE_TYPES=<path to claude-code.d.ts> pnpm --filter @am/claude-plugin typecheck:mod
claude --plugin-dir packages/claude-plugin   # run it in a session, hot-reloaded
```

- `hooks/` is the mod: `register.tsx` (the hooks), `data.ts` (reads, notifications, the timer), `actions.ts` (orders), `view.tsx` (drawing), `model.ts` and `mirror.ts` (pure), `brand.ts` (the name, equal to `packages/sdk`'s `BRAND`).
- `types/index.d.ts` is the state contract and the data types; it must stay self-contained.
- Inside `hooks/`, imports carry no `.ts` extension (validate type-checks without `allowImportingTsExtensions`); `$` is passed as a plain parameter to function declarations, never stored in an object; each file declares the `$.state` atoms it uses. `claude plugin validate` refuses the module otherwise.
- `tests/*.test.tsx` run under `claude plugin test`; `unit/*.spec.ts` under Vitest.
