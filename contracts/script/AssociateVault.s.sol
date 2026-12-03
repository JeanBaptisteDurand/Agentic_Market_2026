// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {HederaTestnet} from "./HederaTestnet.sol";

/// @notice Associates a vault with its tokens on Hedera (`associateTokens`, owner only), once after creation.
/// Env: VAULT_ADDRESS, VAULT_DEPLOYER_PRIVATE_KEY (the vault owner).
/// @dev Run it with `--skip-simulation`: the HTS system contract at 0x167 does not exist in Foundry's EVM, so
/// the script's local run uses a stand-in that answers SUCCESS; that stand-in is never broadcast. Only the call
/// `associateTokens()` is sent to Hedera, where the real system contract answers. [À VÉRIFIER au test S7: the
/// gas limit forge picks without simulation; HTS association costs about 0.7 M gas per token on Hedera.]
contract AssociateVault is Script {
    function run() external {
        HederaTestnet.requireTestnet();
        address vault = vm.envAddress("VAULT_ADDRESS");
        uint256 ownerKey = vm.envUint("VAULT_DEPLOYER_PRIVATE_KEY");
        vm.etch(address(0x167), type(HtsLocalStandIn).runtimeCode);
        vm.startBroadcast(ownerKey);
        AgentVault(vault).associateTokens();
        vm.stopBroadcast();
    }
}

/// @notice Local stand-in for the HTS system contract, used only during the script's local run.
contract HtsLocalStandIn {
    function associateToken(address, address) external pure returns (int64) {
        return 22;
    }
}
