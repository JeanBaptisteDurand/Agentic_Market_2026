#!/usr/bin/env bash
# Deploys to Hedera testnet, then records the result in deployments/*.json (format shared by every lane).
# Keys come from the environment only, never from a file in git. Load your git-ignored .env first:
#   set -a; . ../.env; set +a
# Usage (from contracts/):
#   script/deploy.sh platform   EnclaveRegistry, SkillRegistry, ReceiptVotes, wired   (PLATFORM_PRIVATE_KEY)
#   script/deploy.sh factory    AgentVaultFactory                                     (VAULT_DEPLOYER_PRIVATE_KEY)
#   script/deploy.sh vault      one AgentVault owned by the VAULT_DEPLOYER_PRIVATE_KEY account, then its HTS association
set -euo pipefail
cd "$(dirname "$0")/.."

# The forge of ~/.foundry/bin (1.5.1) is the one this project is tested with.
if [ -z "${FORGE:-}" ]; then
  if [ -x "$HOME/.foundry/bin/forge" ]; then FORGE="$HOME/.foundry/bin/forge"; else FORGE=forge; fi
fi
: "${HEDERA_JSON_RPC_URL:?set HEDERA_JSON_RPC_URL (public relay: https://testnet.hashio.io/api)}"
ARGS=(--rpc-url "$HEDERA_JSON_RPC_URL" --broadcast --slow)

case "${1:-}" in
  platform)
    : "${PLATFORM_PRIVATE_KEY:?set PLATFORM_PRIVATE_KEY}"
    "$FORGE" script script/DeployPlatform.s.sol:DeployPlatform "${ARGS[@]}"
    node script/record-deployment.mjs platform
    ;;
  factory)
    : "${VAULT_DEPLOYER_PRIVATE_KEY:?set VAULT_DEPLOYER_PRIVATE_KEY}"
    "$FORGE" script script/DeployVaultFactory.s.sol:DeployVaultFactory "${ARGS[@]}"
    node script/record-deployment.mjs factory
    ;;
  vault)
    : "${VAULT_DEPLOYER_PRIVATE_KEY:?set VAULT_DEPLOYER_PRIVATE_KEY}"
    "$FORGE" script script/CreateVault.s.sol:CreateVault "${ARGS[@]}"
    VAULT_ADDRESS="$(node script/record-deployment.mjs vault | tail -n 1)"
    export VAULT_ADDRESS
    # No simulation: the HTS system contract (0x167) exists only on Hedera; gas is estimated by the relay.
    "$FORGE" script script/AssociateVault.s.sol:AssociateVault "${ARGS[@]}" --skip-simulation
    ;;
  *)
    echo "usage: script/deploy.sh platform|factory|vault" >&2
    exit 2
    ;;
esac
