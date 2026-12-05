# 2026-12-05, lane "chatlaunch": launch an online agent from the Chat, with the visitor's own wallet

**Asked** (brief `chatlaunch`, JB 5/12 23:10, "do all of it, as fast as possible"): the Chat's side of the browser
launch built in PR #130 (`front/src/lib/launch.ts`, the relay `/demo-runner/launch/*`): a model tool `launch_agent` and
a slash command `/launch` (`/launch resume`), the relay's health and the wallet checked first, a plan card, the agent's
name typed before the launch button is enabled (I15, as `fleet_launch`), the eleven steps signed by the visitor's
wallet with one row each, the state kept for resume; the words that said a launch is not done in the browser changed.

## Files written

- `front/src/ai/launchChat.ts` (new): `LAUNCH_TOOL`, `LAUNCH_TEMPLATES`, `relayHealth`, `readBalances` (mirror node,
  one account read), `launchCard` / `balanceLines` / `walletWindows`, the kept state (`launchKey`, `lastLaunchKey`,
  `saveLaunch`, `loadLaunch`, `browserLaunchStore`), `launchView` (the step rows with their HashScan links),
  `parseLaunchArgs`, `runLaunchTool`. `FACTORY_ADDRESS` and `REGISTRY_ADDRESS` from `deployments/hedera-testnet.json`.
  `src/lib/launch.ts` is reached only through `host.lib()` (a dynamic import: it stays its own 21 kB chunk).
- `front/src/ai/agents.ts`: `launch_agent` joins `AGENT_TOOL_NAMES` / `AGENT_TOOLS`; `AgentHost.launch?`; without a
  launch host the tool gives the terminal's way; the `LAUNCH` sentence now names `/launch` and `/sealy-agents`.
- `front/src/ai/slash.ts`: `/launch` (alone: the templates and their questions; `dca …`, `threshold …`, `resume [name]`
  hand the page `{ kind: "launch", args }`), `parseLaunchCommand`; `/agents` says "Launch one here with /launch" then
  the terminal's way; `/help` lists `/launch` (from `SLASH_COMMANDS`).
- `front/src/ai/context.ts`: the system message says Sealy can plan and launch with the visitor's own wallet after the
  plan card and the typed name, asks for missing inputs and never chooses amounts, every spend inside the vault's rules,
  still never recommends a trade or an asset; the terminal way stays.
- `front/src/ai/ChatParts.tsx`: `Confirm.typeName` (a required field; the OK button disabled until `typedMatches`;
  Enter confirms once it matches; "Cancelled: nothing was signed"), `LaunchSteps` (the plan's list style, one row per
  step, `is-failed` in the threat colour, the end or the stop line). `front/src/ai/terminal.css`: their few rules.
- `front/src/pages/Market.tsx`: `launchHost` (the chat's wallet and provider, page `fetch`, `import("@/lib/launch")`,
  `readAdmission` from `@/ai/sealed`, `localStorage`, the card with the name to type, one step block per run kept in
  `launchViews`), `agentControl.launch`, the `/launch` action, `who: "launch"` lines (not saved in the history), the
  greeting says "launch, pause, resume or stop".
- Tests: `front/test/fakeLaunch.ts` (new: the fake wallet, relay and fleet host moved out of `launch.test.ts`, plus
  the owner's balances on the mirror node and a relay without host), `front/test/launch.test.ts` (imports it; same 10
  tests), `front/test/chatlaunch.test.tsx` (new, 12 tests), `front/test/chatcode.test.tsx` (one test title).
- `front/check/check-front.ts`: `market-code` also types `/launch` and `/launch dca dca-9 0.5` (the fake demo runner has
  no launch relay, so the chat must say browser launches are closed). Not run here (no browser runs in this lane).
- `front/README.md` (the `/launch` row, a section "Launching an agent from the Chat"), `docs/status.md` (one row, and
  item 9 of "what the site does not do", which said a launch is never from the browser).

## Tests run

- `pnpm --filter @am/front typecheck`: green. `vitest run` in `front`: 24 files, 298 tests passed (12 new).
- `pnpm --filter @am/front build`: green (the size warning on `index` is the page's existing chunk; `launch` is its own).
- Root `pnpm typecheck`: green. Root `pnpm test`: green (exit 0, every package).

## Libraries

None added (React 19.2.0, viem 2.58.8 and `@am/sdk` as already pinned in `front/package.json`).

## Decisions to check

1. **The plan card's HBAR need** is the agent's HBAR plus about 10 HBAR of owner fees (`OWNER_FEES_TINYBARS`,
   ESTIMATED: five owner transactions, `createVault` at 6 M gas). Only shown, never blocking.
2. **Balances** come from one mirror node read (`/api/v1/accounts/<0.0.x>`, `balance.tokens`); a token absent from that
   list is read as 0 (not associated). A token held beyond the list's page would show 0 (low risk on testnet).
3. **The AI decision price** of the host's model: 0.015 for DeepSeek, 0.05 for GLM, the dearest for an unknown model,
   copied from `AI_DECISION_PRICES` of `packages/cli/src/mcp/fleet/plan.ts` (the front does not import the CLI).
4. **Resume asks for the typed name again** (the same card, titled "Resume the launch of …", with the step it stopped
   at), since it signs again. A finished launch is kept: the same name cannot be launched twice from this browser.
5. **Wrong network**: the tool refuses with "Switch to Hedera testnet" instead of letting `runLaunch` switch, because
   the `rules` step quotes SaucerSwap through the wallet's `eth_call` and would read another chain.
6. **`/launch dca|threshold <name> <usdc> …`** is a way to launch without the model (when the private AI is off); the
   brief only asked for `/launch` alone and `/launch resume`.
7. `docs/status.md`: besides the row, item 9 was changed (it said the site never launches); the row's PR number is
   left as `chat-launch` for the lead to fill.
8. Esc / Stop interrupts the model's answer but not a launch already signing (the wallet windows keep the visitor in
   control; a refused window stops it, resumable).

## Requests to the lead

- **Live check**: the demo runner must have `DEMO_RUNNER_FLEET_HOST_URL` (and its HCS submit key) set, else the Chat
  says browser launches are closed (by design). Then one real launch with a test wallet (MetaMask on chain 296, an
  account with a single ECDSA key, test HBAR from the portal): plan card, typed name, 6 windows and 3 signatures, the
  agent's page and `list_my_agents`. Also a refusal mid-way then `/launch resume`.
- The site's CSP must keep allowing the mirror node and Hedera's public relays (it does for the chat today); the
  launch adds no other origin.
- Optional: `front/check/check-front.ts` `market-code` now expects the "closed" line; run it once with the browser tools.

## Wiring with the other lanes

- Relay (`services/demo-runner/src/launch.ts`): read only through `/health`, `/topic`, `/order`, `/sealed`, unchanged.
- The indexer: `list_my_agents` shows the new agent once `/api/fleet?owner=` reads it (a few seconds); the result says so.

## Blockers

None.
