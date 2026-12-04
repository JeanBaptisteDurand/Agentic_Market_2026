# Brief of lane `rehearsal` (branch test/local-hedera-rehearsal)

## Folders you own
`ops/rehearsal/` (create it: the harness, its mocks and its README), `contracts/test/mocks/` or `contracts/script/rehearsal/` (mock contracts used only by the rehearsal), small guarded changes in `ops/src/` and `contracts/script/` to allow the local network (see 2), `docs/rehearsal.md` (the report), and your journal `docs/ai/journal/2026-12-04-rehearsal.md`. Two other agents are editing `packages/cli/` (the skill tools, the bridge) and `enclave/gateway/` right now: do not edit those; write any bug you find there under "Requests to the lead" with the exact fix. You may fix bugs you find in other packages (contracts, kit, fleet host, skill base, data seller, verifier, services, sdk), each with a test.

## Goal
Nothing has run on a real Hedera network yet. Before the team goes to testnet, run the product's real code against a **local Hedera network** (consensus node, mirror node and JSON-RPC relay, with real HTS precompiles), find every bug that only a real network shows (HTS association and allowances, HIP-336 `transferFrom` through a contract, hollow accounts and EVM aliases, gas and contract size, receipts and mirror-node formats, HCS topics and keys), fix what you can, and write the report.

## Rules for the local network (strict)
- Use the official local network tool `@hashgraph/hedera-local` (2.40.2: `npx @hashgraph/hedera-local@2.40.2 start -d` or its documented light options; read its README first). Docker has 8 GB and **other containers of the user are running: never stop, remove or touch any container, volume, image or network that is not created by this tool**. Before starting, list the running containers (names only) and leave them alone.
- Stop the local network at the end (`npx @hashgraph/hedera-local@2.40.2 stop`), even after a failure, and say in the report that you did.
- Its accounts and keys are the tool's public development keys (printed by the tool): they are not secrets, but still never write them into the repository; read them from the tool's output or its documented defaults at run time.
- No real network, no testnet transaction, no key of the team.

## What to do
1. **Bring up the local network** and check the relay answers `eth_chainId` (298) and the mirror node answers.
2. **A guarded local mode** for our scripts, which today refuse anything but testnet (chain 296): accept chain 298 ONLY when an explicit setting (for example `HEDERA_LOCAL_REHEARSAL=1`) is set AND every URL is on localhost; everything else unchanged (tests for both the refusal and the allowance).
3. **Stand-ins for what does not exist locally**: two HTS tokens with 6 decimals in place of Circle USDC and SaucerSwap USDC, a WHBAR-like token, a mock SaucerSwap V2 router and quoter (a fixed, documented rate; `exactInput` with the packed path, honoring `amountOutMin`), mock Chainlink and Supra oracles, the ERC-8004 identity, reputation and validation registries if our contracts call them (deploy simple mocks with the same ABI, or the public implementation if available), a local x402 facilitator if one can run from `@x402/hedera` (otherwise a documented fake that submits the signed transfer), and a deployments file for the local network written by our recorder in local mode.
4. **Run the flows with our real code**, each one end to end, recording what happened (transaction ids, mirror-node readbacks) in `docs/rehearsal.md`:
   - contracts deployed with our scripts (`EnclaveRegistry`, `SkillRegistry`, `ReceiptVotes`, `AgentVaultFactory`), sizes and gas noted;
   - the platform topics with `ops/scripts/create-topics.ts`;
   - a machine (mock TEE, `createTestMachine` or the kit with the mock dstack) funded, admitted by route C with our admission code, naming its operator, writing its ledger, answering its ERC-8004 validation;
   - a skill published (`publish-skill.ts`), its status set, its image allowed, `isAdmitted` true for its role;
   - the fleet: an owner account (a local prefunded account), `createVault` with Smart DCA+ rules from the fleet tools' transcription, `associateTokens`, the two HIP-336 allowances, `registerAgent` with a birth certificate signed by the fleet host's key, one Smart DCA+ swap through the vault on the allowed route with a non-zero minimum (mock router), the 200 USDC refusal (`fleet_test_vault` path: `CONTRACT_REVERT_EXECUTED` or `AMOUNT_EXCEEDS_ALLOWANCE`), pause by the Sentinel's guardian role, stop with allowances to 0;
   - a sealed skill split: one atomic transfer to creator, operator and platform with the skill base's code;
   - x402: one payment from a client account to a machine account through the facilitator (or the fake), the payTo check (I16) on the way;
   - the indexer (`services/api`) pointed at the local mirror node: it lists the machine, the skill, the agent and the ledger lines.
5. **Every bug found**: fix it in our code with a test (in the folders you may edit), or write it under "Requests to the lead" with the exact fix. The report lists each bug, its cause, its fix and whether the same issue would hit testnet.

Definition of done: the report written with what ran and what did not (and why), every fix committed with its tests (root typecheck and tests green), the local network stopped, few grouped commits, worktree clean.

## Security focus (for the review)
The local mode cannot be turned on against a remote network (chain id AND localhost URLs both required); no key of any kind in the repository; the harness never touches containers it did not create; fixes do not weaken any invariant.
