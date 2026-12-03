// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";

/// @notice Reads addresses recorded in `deployments/hedera-testnet.json` (written by `record-deployment.mjs`).
library Deployments {
    string internal constant FILE = "../deployments/hedera-testnet.json";

    function contractAddress(Vm vm, string memory name) internal view returns (address) {
        string memory json = vm.readFile(FILE);
        return vm.parseJsonAddress(json, string.concat(".contracts.", name, ".address"));
    }
}
