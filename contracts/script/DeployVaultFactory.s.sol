// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {IEnclaveRegistry} from "../src/interfaces/IEnclaveRegistry.sol";
import {Deployments} from "./Deployments.sol";
import {HederaTestnet} from "./HederaTestnet.sol";

/// @notice Deploys the AgentVaultFactory (no privileged role: anyone creates their own vault with it).
/// Env: VAULT_DEPLOYER_PRIVATE_KEY (required). ENCLAVE_REGISTRY_ADDRESS, or else the address recorded in
/// `deployments/hedera-testnet.json`. Then `node script/record-deployment.mjs factory`.
contract DeployVaultFactory is Script {
    function run() external returns (AgentVaultFactory factory) {
        HederaTestnet.requireTestnet();
        address registry = vm.envOr("ENCLAVE_REGISTRY_ADDRESS", address(0));
        if (registry == address(0)) registry = Deployments.contractAddress(vm, "EnclaveRegistry");
        uint256 deployerKey = vm.envUint("VAULT_DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(deployerKey);
        factory = new AgentVaultFactory(IEnclaveRegistry(registry));
        vm.stopBroadcast();
        console.log("AgentVaultFactory", address(factory));
    }
}
