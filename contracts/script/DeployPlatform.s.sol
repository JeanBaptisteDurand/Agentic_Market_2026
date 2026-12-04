// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {EnclaveRegistry} from "../src/EnclaveRegistry.sol";
import {ReceiptVotes} from "../src/ReceiptVotes.sol";
import {SkillRegistry} from "../src/SkillRegistry.sol";
import {HederaTestnet} from "./HederaTestnet.sol";

/// @notice Deploys EnclaveRegistry, SkillRegistry and ReceiptVotes, owned by the platform account, and wires them.
/// Env: PLATFORM_PRIVATE_KEY (required, never in a file). Optional: DCAP_VERIFIER_ADDRESS (Automata's verifier,
/// route A), MACHINE_VERIFIER_ADDRESS (route C signer), SKILL_VERIFIER_ADDRESS (sets skill statuses),
/// PREVIOUS_RECEIPT_VOTES_ADDRESS (on a redeploy: the ReceiptVotes this one replaces).
/// Then `node script/record-deployment.mjs platform` writes `deployments/hedera-testnet.json` (see README).
contract DeployPlatform is Script {
    function run() external returns (EnclaveRegistry enclaveRegistry, SkillRegistry skillRegistry, ReceiptVotes receiptVotes) {
        HederaTestnet.requireTestnet();
        uint256 platformKey = vm.envUint("PLATFORM_PRIVATE_KEY");
        address platform = vm.addr(platformKey);
        vm.startBroadcast(platformKey);
        (enclaveRegistry, skillRegistry, receiptVotes) = deploy(platform);
        vm.stopBroadcast();
        console.log("EnclaveRegistry", address(enclaveRegistry));
        console.log("SkillRegistry", address(skillRegistry));
        console.log("ReceiptVotes", address(receiptVotes));
    }

    function deploy(address platform)
        public
        returns (EnclaveRegistry enclaveRegistry, SkillRegistry skillRegistry, ReceiptVotes receiptVotes)
    {
        enclaveRegistry = new EnclaveRegistry(platform);
        skillRegistry = new SkillRegistry(platform);
        // A redeploy names the ReceiptVotes it replaces, so a receipt never votes twice across deployments.
        receiptVotes = new ReceiptVotes(enclaveRegistry, ReceiptVotes(vm.envOr("PREVIOUS_RECEIPT_VOTES_ADDRESS", address(0))));
        enclaveRegistry.setSkillRegistry(address(skillRegistry));
        (address identity, address validation) = HederaTestnet.erc8004Registries();
        enclaveRegistry.setErc8004Registries(identity, validation);

        address dcapVerifier = vm.envOr("DCAP_VERIFIER_ADDRESS", address(0));
        if (dcapVerifier != address(0)) enclaveRegistry.setDcapVerifier(dcapVerifier);
        address machineVerifier = vm.envOr("MACHINE_VERIFIER_ADDRESS", address(0));
        if (machineVerifier != address(0)) enclaveRegistry.setVerifier(machineVerifier, true);
        address skillVerifier = vm.envOr("SKILL_VERIFIER_ADDRESS", address(0));
        if (skillVerifier != address(0)) skillRegistry.setVerifier(skillVerifier);
    }
}
