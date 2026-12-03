#!/usr/bin/env bash
# Writes the ABI of each deployable contract to contracts/abi/<Name>.json, for the TypeScript side.
# Run it after changing a contract, and commit the result (CI checks that abi/ is up to date).
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${FORGE:-}" ]; then
  if [ -x "$HOME/.foundry/bin/forge" ]; then FORGE="$HOME/.foundry/bin/forge"; else FORGE=forge; fi
fi
mkdir -p abi
for name in EnclaveRegistry SkillRegistry ReceiptVotes AgentVault AgentVaultFactory; do
  "$FORGE" inspect "src/$name.sol:$name" abi --json > "abi/$name.json"
done
echo "ABIs written to contracts/abi/"
