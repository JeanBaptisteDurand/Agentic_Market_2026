// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {HederaTestnet} from "./HederaTestnet.sol";

/// @notice Reads addresses recorded in `deployments/hedera-testnet.json` (written by `record-deployment.mjs`). On the
/// guarded local rehearsal (`HederaTestnet.isLocalRehearsal`), the local file `ops/rehearsal/out/hedera-local.json`
/// instead, where the recorder writes in that mode: the runbook's commands then read what `deploy.sh platform` just
/// recorded, as on testnet (docs/rehearsal.md § 7).
library Deployments {
    string internal constant FILE = "../deployments/hedera-testnet.json";
    string internal constant LOCAL_FILE = "../ops/rehearsal/out/hedera-local.json";

    function path() internal view returns (string memory) {
        return HederaTestnet.isLocalRehearsal() ? LOCAL_FILE : FILE;
    }

    function contractAddress(Vm vm, string memory name) internal view returns (address) {
        string memory json = vm.readFile(path());
        return vm.parseJsonAddress(json, string.concat(".contracts.", name, ".address"));
    }
}
