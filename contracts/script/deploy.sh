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

# Hedera testnet only (chain id 296): never broadcast to mainnet (295) or anywhere else by mistake.
if [ -z "${CAST:-}" ]; then
  if [ -x "$HOME/.foundry/bin/cast" ]; then CAST="$HOME/.foundry/bin/cast"; else CAST=cast; fi
fi
CHAIN_ID="$("$CAST" chain-id --rpc-url "$HEDERA_JSON_RPC_URL")"
# The guarded local rehearsal (docs/rehearsal.md): chain 298 only with HEDERA_LOCAL_REHEARSAL=1 AND the relay
# and the mirror node on this machine; the records then go to ops/rehearsal/out, never to deployments/.
is_local_url() {
  case "$1" in *@*) return 1;; esac   # never userinfo: http://127.0.0.1:1@remote.example is remote
  case "$1" in
    http://127.0.0.1:*|http://127.0.0.1/*|http://localhost:*|http://localhost/*|http://\[::1\]:*) return 0;;
    *) return 1;;
  esac
}
if [ "${HEDERA_LOCAL_REHEARSAL:-}" = "1" ]; then
  if [ "$CHAIN_ID" != "298" ] || ! is_local_url "$HEDERA_JSON_RPC_URL" || ! is_local_url "${MIRROR_NODE_URL:-}"; then
    echo "refused: the local rehearsal needs chain id 298 and HEDERA_JSON_RPC_URL and MIRROR_NODE_URL on 127.0.0.1" >&2
    exit 1
  fi
  echo "LOCAL REHEARSAL: chain 298 on this machine, records in ops/rehearsal/out" >&2
elif [ "$CHAIN_ID" != "296" ]; then
  echo "refused: HEDERA_JSON_RPC_URL answers chain id $CHAIN_ID, not Hedera testnet (296)" >&2
  exit 1
fi
# The recorder refuses a broadcast file older than this run.
RECORD_SINCE="$(date +%s)"
export RECORD_SINCE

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
