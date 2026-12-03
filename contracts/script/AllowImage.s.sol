// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {EnclaveRegistry} from "../src/EnclaveRegistry.sol";
import {Deployments} from "./Deployments.sol";
import {HederaTestnet} from "./HederaTestnet.sol";

/// @notice Platform setup after test S3: allows the production system image (dstack 0.6.6) and one software image
/// for one role. Run once per role and per VM size (RTMR0 depends on the size).
/// Env: PLATFORM_PRIVATE_KEY; ROLE (inference, fleet-host, verifier or skill:<id>); MRTD, RTMR0, RTMR1, RTMR2
/// (48-byte hex, read in the quote of our own VM); COMPOSE_HASH (sha256 of app-compose.json, 32-byte hex);
/// ENCLAVE_REGISTRY_ADDRESS, or else the address recorded in `deployments/hedera-testnet.json`.
/// @dev Check the compose before running it: no `dev-box` (no service with privileged, pid, network_mode or uts
/// set to host) and `public_logs: false`, `public_sysinfo: false` (I14, spec S2 § 3). For `skill:<id>`, the image
/// must be the one the verifier built and approved in SkillRegistry (I13), or the call reverts.
contract AllowImage is Script {
    function run() external returns (bytes32 osId, bytes32 imageId) {
        HederaTestnet.requireTestnet();
        address registryAddress = vm.envOr("ENCLAVE_REGISTRY_ADDRESS", address(0));
        if (registryAddress == address(0)) registryAddress = Deployments.contractAddress(vm, "EnclaveRegistry");
        EnclaveRegistry registry = EnclaveRegistry(registryAddress);
        string memory role = vm.envString("ROLE");
        bytes memory mrTd = vm.envBytes("MRTD");
        bytes memory rtMr0 = vm.envBytes("RTMR0");
        bytes memory rtMr1 = vm.envBytes("RTMR1");
        bytes memory rtMr2 = vm.envBytes("RTMR2");
        bytes32 composeHash = vm.envBytes32("COMPOSE_HASH");

        uint256 platformKey = vm.envUint("PLATFORM_PRIVATE_KEY");
        vm.startBroadcast(platformKey);
        osId = registry.computeOsId(mrTd, rtMr1, rtMr2);
        if (!registry.osAllowed(osId)) registry.allowOs(mrTd, rtMr1, rtMr2);
        imageId = registry.allowImage(role, mrTd, rtMr0, rtMr1, rtMr2, composeHash);
        vm.stopBroadcast();
        console.log(string.concat("role ", role));
        console.logBytes32(osId);
        console.logBytes32(imageId);
    }
}
