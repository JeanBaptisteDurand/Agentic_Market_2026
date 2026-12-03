// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {EnclaveRegistry} from "../src/EnclaveRegistry.sol";
import {ReceiptVotes} from "../src/ReceiptVotes.sol";
import {SkillRegistry} from "../src/SkillRegistry.sol";
import {AllowImage} from "../script/AllowImage.s.sol";
import {AssociateVault} from "../script/AssociateVault.s.sol";
import {CreateVault} from "../script/CreateVault.s.sol";
import {DeployPlatform} from "../script/DeployPlatform.s.sol";
import {DeployVaultFactory} from "../script/DeployVaultFactory.s.sol";
import {HederaTestnet} from "../script/HederaTestnet.sol";

/// @notice Runs the deploy scripts in the local EVM, with throw-away keys derived from labels (never a real key),
/// to check that they deploy, wire and configure what the README says. Nothing is broadcast to a network.
contract DeployScriptsTest is Test {
    address internal platform;
    uint256 internal platformKey;
    address internal vaultOwner;
    uint256 internal vaultOwnerKey;

    function setUp() public {
        (platform, platformKey) = makeAddrAndKey("throw-away platform");
        (vaultOwner, vaultOwnerKey) = makeAddrAndKey("throw-away vault owner");
        vm.setEnv("PLATFORM_PRIVATE_KEY", vm.toString(platformKey));
        vm.setEnv("VAULT_DEPLOYER_PRIVATE_KEY", vm.toString(vaultOwnerKey));
        vm.setEnv("DCAP_VERIFIER_ADDRESS", vm.toString(makeAddr("automata verifier")));
        vm.setEnv("MACHINE_VERIFIER_ADDRESS", vm.toString(makeAddr("machine verifier")));
        vm.setEnv("SKILL_VERIFIER_ADDRESS", vm.toString(makeAddr("skill verifier")));
        vm.warp(1_796_320_800); // 2026-12-03 18:00 UTC
        vm.chainId(HederaTestnet.CHAIN_ID); // the scripts refuse any other chain
    }

    /// REST-3: on Hedera mainnet (295), or any chain but 296, every script refuses before broadcasting.
    function test_REST3_everyScriptRefusesAnotherChain() public {
        DeployPlatform platformScript = new DeployPlatform();
        DeployVaultFactory factoryScript = new DeployVaultFactory();
        CreateVault vaultScript = new CreateVault();
        AllowImage imageScript = new AllowImage();
        AssociateVault associateScript = new AssociateVault();
        vm.chainId(295);
        vm.expectRevert(bytes("not Hedera testnet (chain 296)"));
        platformScript.run();
        vm.expectRevert(bytes("not Hedera testnet (chain 296)"));
        factoryScript.run();
        vm.expectRevert(bytes("not Hedera testnet (chain 296)"));
        vaultScript.run();
        vm.expectRevert(bytes("not Hedera testnet (chain 296)"));
        imageScript.run();
        vm.expectRevert(bytes("not Hedera testnet (chain 296)"));
        associateScript.run();
    }

    /// REST-3: the recorder only reads the chain 296 broadcast, and refuses one older than the deployment.
    function test_REST3_recorderChecksTheChainAndTheAge() public view {
        string memory recorder = vm.readFile("script/record-deployment.mjs");
        assertGt(vm.indexOf(recorder, "not Hedera testnet"), 0);
        assertGt(vm.indexOf(recorder, "RECORD_SINCE"), 0);
        string memory deploy = vm.readFile("script/deploy.sh");
        assertGt(vm.indexOf(deploy, "chain-id"), 0);
        assertGt(vm.indexOf(deploy, "RECORD_SINCE"), 0);
    }

    function test_deployPlatform_deploysAndWiresTheRegistries() public {
        (EnclaveRegistry enclaveRegistry, SkillRegistry skillRegistry, ReceiptVotes receiptVotes) =
            new DeployPlatform().run();
        assertEq(enclaveRegistry.owner(), platform);
        assertEq(skillRegistry.owner(), platform);
        assertEq(address(receiptVotes.registry()), address(enclaveRegistry));
        assertEq(address(receiptVotes.previous()), address(0), "first deployment: no previous ReceiptVotes");
        assertEq(address(enclaveRegistry.skillRegistry()), address(skillRegistry));
        assertEq(address(enclaveRegistry.identityRegistry()), HederaTestnet.ERC8004_IDENTITY);
        assertEq(address(enclaveRegistry.validationRegistry()), HederaTestnet.ERC8004_VALIDATION);
        assertEq(address(enclaveRegistry.dcapVerifier()), makeAddr("automata verifier"));
        assertTrue(enclaveRegistry.isVerifier(makeAddr("machine verifier")));
        assertEq(skillRegistry.verifier(), makeAddr("skill verifier"));
        assertEq(enclaveRegistry.validity(), 8 days);
    }

    function test_createVault_fromTheExampleRulesFile() public {
        (EnclaveRegistry enclaveRegistry,,) = new DeployPlatform().run();
        vm.setEnv("ENCLAVE_REGISTRY_ADDRESS", vm.toString(address(enclaveRegistry)));
        AgentVaultFactory factory = new DeployVaultFactory().run();
        vm.setEnv("AGENT_VAULT_FACTORY_ADDRESS", vm.toString(address(factory)));
        vm.setEnv("VAULT_RULES_FILE", "script/vault-rules.example.json");

        AgentVault vault = AgentVault(new CreateVault().run());

        assertTrue(factory.isVault(address(vault)));
        assertEq(vault.owner(), vaultOwner, "the script's key is the owner");
        assertEq(vault.policyOf(), keccak256(bytes(vm.readFile("script/vault-rules.example.json"))));
        (bool listed, uint120 dailyCap, uint120 maxPerOp) = vault.limitOf(HederaTestnet.SAUCER_USDC);
        assertTrue(listed);
        assertEq(dailyCap, 2_000_000);
        assertEq(maxPerOp, 500_000);
        assertEq(vault.topUpToken(), HederaTestnet.USDC);
        assertEq(vault.topUpDailyCap(), 400_000);
        assertEq(vault.routerV2(), HederaTestnet.SAUCERSWAP_ROUTER_V2);
        assertEq(vault.routerV1(), HederaTestnet.SAUCERSWAP_ROUTER_V1);
        // VAULT-5: the routers are not pay recipients.
        assertFalse(vault.isAllowedRecipient(HederaTestnet.SAUCERSWAP_ROUTER_V2));
        assertFalse(vault.isAllowedRecipient(HederaTestnet.SAUCERSWAP_ROUTER_V1));
        assertTrue(vault.wasRouter(HederaTestnet.SAUCERSWAP_ROUTER_V1));
        assertEq(vault.endsAt(), 1_797_033_600); // 2026-12-12 00:00 UTC
        assertEq(vault.guardian(), address(0));
        // VAULT-1: the two SaucerSwap USDC -> WHBAR routes (V2 pool at 0.3 %, V1 pair), no minimum rate yet.
        AgentVault.SwapRoute[] memory routes = vault.swapRoutes();
        assertEq(routes.length, 2);
        assertEq(uint8(routes[0].venue), uint8(AgentVault.Venue.V2));
        assertEq(routes[0].path, abi.encodePacked(HederaTestnet.SAUCER_USDC, uint24(3000), HederaTestnet.WHBAR));
        assertEq(uint8(routes[1].venue), uint8(AgentVault.Venue.V1));
        assertEq(routes[1].path, abi.encodePacked(HederaTestnet.SAUCER_USDC, HederaTestnet.WHBAR));
    }

    function test_allowImage_allowsTheSystemImageThenTheRoleImage() public {
        (EnclaveRegistry enclaveRegistry,,) = new DeployPlatform().run();
        vm.setEnv("ENCLAVE_REGISTRY_ADDRESS", vm.toString(address(enclaveRegistry)));
        bytes memory mrTd = abi.encodePacked(keccak256("mrtd"), bytes16(keccak256("mrtd tail")));
        bytes memory rtMr0 = abi.encodePacked(keccak256("rtmr0"), bytes16(keccak256("rtmr0 tail")));
        bytes memory rtMr1 = abi.encodePacked(keccak256("rtmr1"), bytes16(keccak256("rtmr1 tail")));
        bytes memory rtMr2 = abi.encodePacked(keccak256("rtmr2"), bytes16(keccak256("rtmr2 tail")));
        bytes32 composeHash = sha256("app-compose.json");
        vm.setEnv("ROLE", "inference");
        vm.setEnv("MRTD", vm.toString(mrTd));
        vm.setEnv("RTMR0", vm.toString(rtMr0));
        vm.setEnv("RTMR1", vm.toString(rtMr1));
        vm.setEnv("RTMR2", vm.toString(rtMr2));
        vm.setEnv("COMPOSE_HASH", vm.toString(composeHash));

        (bytes32 osId, bytes32 imageId) = new AllowImage().run();
        assertTrue(enclaveRegistry.osAllowed(osId));
        assertTrue(enclaveRegistry.imageAllowed(keccak256("inference"), imageId));
        assertEq(imageId, enclaveRegistry.computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composeHash));
        // A second size of VM: the system image is already allowed, only the new image is added.
        vm.setEnv("RTMR0", vm.toString(abi.encodePacked(keccak256("rtmr0 medium"), bytes16(0))));
        (, bytes32 second) = new AllowImage().run();
        assertTrue(enclaveRegistry.imageAllowed(keccak256("inference"), second));
    }

    /// The deployment recorder (Node) finds the vault by its VaultCreated event: its topic must match.
    function test_recorder_knowsTheVaultCreatedTopic() public view {
        string memory recorder = vm.readFile("script/record-deployment.mjs");
        string memory topic = vm.toString(AgentVaultFactory.VaultCreated.selector);
        assertGt(vm.indexOf(recorder, topic), 0, "record-deployment.mjs has a stale VaultCreated topic");
    }
}
