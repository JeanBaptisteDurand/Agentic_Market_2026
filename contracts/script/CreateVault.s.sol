// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {Deployments} from "./Deployments.sol";
import {HederaTestnet} from "./HederaTestnet.sol";

/// @notice Creates one AgentVault through the factory. The account of VAULT_DEPLOYER_PRIVATE_KEY becomes the
/// vault's OWNER: the account whose money the vault will pull (within its allowances).
/// Env: VAULT_DEPLOYER_PRIVATE_KEY (required); VAULT_RULES_FILE (default `script/vault-rules.example.json`);
/// AGENT_VAULT_FACTORY_ADDRESS, or else the address recorded in `deployments/hedera-testnet.json`.
/// The rules hash (`policyOf`) is keccak256 of the rules file's exact bytes: publish the same bytes as the
/// first `set-rules` message of `orders-<agent>`. Then `node script/record-deployment.mjs vault`.
contract CreateVault is Script {
    function run() external returns (address vault) {
        HederaTestnet.requireTestnet();
        string memory json = vm.readFile(vm.envOr("VAULT_RULES_FILE", string("script/vault-rules.example.json")));
        AgentVault.Config memory cfg = configFromJson(json);
        address factory = vm.envOr("AGENT_VAULT_FACTORY_ADDRESS", address(0));
        if (factory == address(0)) factory = Deployments.contractAddress(vm, "AgentVaultFactory");
        uint256 ownerKey = vm.envUint("VAULT_DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(ownerKey);
        vault = AgentVaultFactory(factory).createVault(cfg);
        vm.stopBroadcast();
        console.log("AgentVault", vault);
        console.log("owner", vm.addr(ownerKey));
        console.logBytes32(cfg.rulesHash);
    }

    function configFromJson(string memory json) public view returns (AgentVault.Config memory cfg) {
        // Each field is read by its path, so the order of the keys in the file does not matter.
        uint256 count;
        while (vm.keyExistsJson(json, string.concat(".tokens[", vm.toString(count), "]"))) ++count;
        cfg.tokens = new AgentVault.TokenLimit[](count);
        for (uint256 i; i < count; ++i) {
            string memory at = string.concat(".tokens[", vm.toString(i), "]");
            string memory soft = string.concat(at, ".softLimit");
            cfg.tokens[i] = AgentVault.TokenLimit({
                token: vm.parseJsonAddress(json, string.concat(at, ".token")),
                dailyCap: SafeCast.toUint120(vm.parseJsonUint(json, string.concat(at, ".dailyCap"))),
                maxPerOp: SafeCast.toUint120(vm.parseJsonUint(json, string.concat(at, ".maxPerOp"))),
                // optional (P2, I18): above it, a spend needs the owner's approval
                softLimit: vm.keyExistsJson(json, soft) ? SafeCast.toUint120(vm.parseJsonUint(json, soft)) : 0
            });
        }
        cfg.topUpToken = vm.parseJsonAddress(json, ".topUpToken");
        cfg.topUpDailyCap = SafeCast.toUint120(vm.parseJsonUint(json, ".topUpDailyCap"));
        cfg.recipients = vm.parseJsonAddressArray(json, ".recipients");
        cfg.routerV2 = vm.parseJsonAddress(json, ".routerV2");
        cfg.routerV1 = vm.parseJsonAddress(json, ".routerV1");
        cfg.endsAt = SafeCast.toUint64(vm.parseJsonUint(json, ".endsAt"));
        cfg.guardian = vm.parseJsonAddress(json, ".guardian");
        cfg.swapRoutes = swapRoutesFromJson(json);
        cfg.rulesHash = keccak256(bytes(json));
    }

    /// @dev `swapRoutes`: `[{ "venue": "V2" | "V1", "path": "0x…", "minRate": n }]`, `minRate` optional (0).
    /// V2 path: token, 3-byte fee, token, …; V1 path: token, token, … (packed addresses).
    function swapRoutesFromJson(string memory json) public view returns (AgentVault.SwapRoute[] memory routes) {
        uint256 count;
        while (vm.keyExistsJson(json, string.concat(".swapRoutes[", vm.toString(count), "]"))) ++count;
        routes = new AgentVault.SwapRoute[](count);
        for (uint256 i; i < count; ++i) {
            string memory at = string.concat(".swapRoutes[", vm.toString(i), "]");
            bytes32 venue = keccak256(bytes(vm.parseJsonString(json, string.concat(at, ".venue"))));
            require(venue == keccak256("V2") || venue == keccak256("V1"), "CreateVault: venue is V2 or V1");
            string memory minRate = string.concat(at, ".minRate");
            routes[i] = AgentVault.SwapRoute({
                venue: venue == keccak256("V2") ? AgentVault.Venue.V2 : AgentVault.Venue.V1,
                path: vm.parseJsonBytes(json, string.concat(at, ".path")),
                minRate: vm.keyExistsJson(json, minRate) ? vm.parseJsonUint(json, minRate) : 0
            });
        }
    }
}
