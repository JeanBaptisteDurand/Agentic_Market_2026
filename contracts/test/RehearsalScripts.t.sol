// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {EnclaveRegistry} from "../src/EnclaveRegistry.sol";
import {ReceiptVotes} from "../src/ReceiptVotes.sol";
import {SkillRegistry} from "../src/SkillRegistry.sol";
import {DeployPlatform} from "../script/DeployPlatform.s.sol";
import {DeployVaultFactory} from "../script/DeployVaultFactory.s.sol";
import {HederaTestnet} from "../script/HederaTestnet.sol";
import {Deployments} from "../script/Deployments.sol";

/// @notice The guarded local rehearsal of the deploy scripts (docs/rehearsal.md): chain 298 is accepted only with
/// `HEDERA_LOCAL_REHEARSAL=1`; the setting changes nothing on 296 or on any other chain. Throw-away keys only.
/// The environment is the process's, shared by tests running in parallel: the cases run in ONE test, in order.
contract RehearsalScriptsTest is Test {
    address internal platform;
    uint256 internal platformKey;

    function setUp() public {
        (platform, platformKey) = makeAddrAndKey("throw-away platform");
        vm.setEnv("PLATFORM_PRIVATE_KEY", vm.toString(platformKey));
        // the same values as DeployScriptsTest, which may run at the same time in this process
        (, uint256 vaultOwnerKey) = makeAddrAndKey("throw-away vault owner");
        vm.setEnv("VAULT_DEPLOYER_PRIVATE_KEY", vm.toString(vaultOwnerKey));
        vm.setEnv("DCAP_VERIFIER_ADDRESS", vm.toString(makeAddr("automata verifier")));
        vm.setEnv("MACHINE_VERIFIER_ADDRESS", vm.toString(makeAddr("machine verifier")));
        vm.setEnv("SKILL_VERIFIER_ADDRESS", vm.toString(makeAddr("skill verifier")));
        vm.setEnv("REHEARSAL_ERC8004_IDENTITY", vm.toString(makeAddr("local identity stand-in")));
        vm.setEnv("REHEARSAL_ERC8004_VALIDATION", vm.toString(makeAddr("local validation stand-in")));
        vm.setEnv("HEDERA_LOCAL_REHEARSAL", "0");
        vm.setEnv("HEDERA_JSON_RPC_URL", "http://127.0.0.1:7546");
        vm.setEnv("MIRROR_NODE_URL", "http://127.0.0.1:5551");
    }

    function test_local_theGuardedLocalMode() public {
        _chain298IsRefusedWithoutTheSetting();
        _theSettingNeverOpensAnotherChain();
        _chain298WithTheSettingDeploysOnTheStandIns();
        _chain298RefusesRemoteUrls();
        _onTestnetTheSettingChangesNothing();
        _theDeploymentsFileFollowsTheMode();
        vm.setEnv("HEDERA_LOCAL_REHEARSAL", "0");
    }

    /// The scripts that read a recorded address (AllowImage, DeployVaultFactory, CreateVault) read the local file only
    /// in the guarded local mode, where the recorder writes; testnet's file everywhere else (the runbook, literally).
    function _theDeploymentsFileFollowsTheMode() internal {
        vm.setEnv("HEDERA_JSON_RPC_URL", "http://127.0.0.1:7546");
        vm.setEnv("MIRROR_NODE_URL", "http://127.0.0.1:5551");
        vm.setEnv("HEDERA_LOCAL_REHEARSAL", "1");
        vm.chainId(HederaTestnet.LOCAL_CHAIN_ID);
        assertEq(Deployments.path(), Deployments.LOCAL_FILE);
        vm.chainId(HederaTestnet.CHAIN_ID);
        assertEq(Deployments.path(), Deployments.FILE);
        vm.setEnv("HEDERA_LOCAL_REHEARSAL", "0");
        vm.chainId(HederaTestnet.LOCAL_CHAIN_ID);
        assertEq(Deployments.path(), Deployments.FILE);
    }

    function test_local_isLocalUrl() public pure {
        assertTrue(HederaTestnet.isLocalUrl("http://127.0.0.1:7546"));
        assertTrue(HederaTestnet.isLocalUrl("http://localhost:5551/"));
        assertTrue(HederaTestnet.isLocalUrl("http://[::1]:7546"));
        assertFalse(HederaTestnet.isLocalUrl(""));
        assertFalse(HederaTestnet.isLocalUrl("https://testnet.hashio.io/api"));
        assertFalse(HederaTestnet.isLocalUrl("http://127.0.0.1.nip.io:7546"));
        assertFalse(HederaTestnet.isLocalUrl("http://localhost.attacker.example:7546"));
        assertFalse(HederaTestnet.isLocalUrl("http://127.0.0.1:1@remote.example"));
        assertFalse(HederaTestnet.isLocalUrl("http://127.0.0.1"));
    }

    /// The setting on chain 298 with a remote URL in the environment: refused (the forge script run without deploy.sh).
    function _chain298RefusesRemoteUrls() internal {
        vm.setEnv("HEDERA_LOCAL_REHEARSAL", "1");
        vm.chainId(HederaTestnet.LOCAL_CHAIN_ID);
        DeployPlatform script = new DeployPlatform();
        string[3] memory remote = ["https://testnet.hashio.io/api", "http://127.0.0.1:1@relay.example", "http://127.0.0.1.nip.io:7546"];
        for (uint256 i = 0; i < remote.length; ++i) {
            vm.setEnv("HEDERA_JSON_RPC_URL", remote[i]);
            vm.expectRevert(bytes("local rehearsal: HEDERA_JSON_RPC_URL and MIRROR_NODE_URL must be on 127.0.0.1"));
            script.run();
        }
        vm.setEnv("HEDERA_JSON_RPC_URL", "http://127.0.0.1:7546");
        vm.setEnv("MIRROR_NODE_URL", "https://testnet.mirrornode.hedera.com");
        vm.expectRevert(bytes("local rehearsal: HEDERA_JSON_RPC_URL and MIRROR_NODE_URL must be on 127.0.0.1"));
        script.run();
        vm.setEnv("MIRROR_NODE_URL", "http://127.0.0.1:5551");
    }

    function _chain298IsRefusedWithoutTheSetting() internal {
        vm.chainId(HederaTestnet.LOCAL_CHAIN_ID);
        DeployPlatform script = new DeployPlatform();
        vm.expectRevert(bytes("not Hedera testnet (chain 296)"));
        script.run();
        vm.setEnv("HEDERA_LOCAL_REHEARSAL", "2");
        vm.expectRevert(bytes("not Hedera testnet (chain 296)"));
        script.run();
    }

    function _theSettingNeverOpensAnotherChain() internal {
        vm.setEnv("HEDERA_LOCAL_REHEARSAL", "1");
        DeployPlatform platformScript = new DeployPlatform();
        DeployVaultFactory factoryScript = new DeployVaultFactory();
        for (uint256 id = 294; id <= 300; ++id) {
            if (id == HederaTestnet.CHAIN_ID || id == HederaTestnet.LOCAL_CHAIN_ID) continue;
            vm.chainId(id);
            vm.expectRevert(bytes("not Hedera testnet (chain 296)"));
            platformScript.run();
            vm.expectRevert(bytes("not Hedera testnet (chain 296)"));
            factoryScript.run();
        }
    }

    function _chain298WithTheSettingDeploysOnTheStandIns() internal {
        vm.setEnv("HEDERA_LOCAL_REHEARSAL", "1");
        vm.chainId(HederaTestnet.LOCAL_CHAIN_ID);
        (EnclaveRegistry enclaveRegistry, SkillRegistry skillRegistry, ReceiptVotes receiptVotes) = new DeployPlatform().run();
        assertEq(enclaveRegistry.owner(), platform);
        assertEq(address(receiptVotes.registry()), address(enclaveRegistry));
        assertEq(address(enclaveRegistry.skillRegistry()), address(skillRegistry));
        assertEq(address(enclaveRegistry.identityRegistry()), makeAddr("local identity stand-in"));
        assertEq(address(enclaveRegistry.validationRegistry()), makeAddr("local validation stand-in"));
    }

    function _onTestnetTheSettingChangesNothing() internal {
        vm.setEnv("HEDERA_LOCAL_REHEARSAL", "1");
        vm.chainId(HederaTestnet.CHAIN_ID);
        (EnclaveRegistry enclaveRegistry,,) = new DeployPlatform().run();
        // testnet's ERC-8004 registries, never the stand-ins named in the environment
        assertEq(address(enclaveRegistry.identityRegistry()), HederaTestnet.ERC8004_IDENTITY);
        assertEq(address(enclaveRegistry.validationRegistry()), HederaTestnet.ERC8004_VALIDATION);
    }
}
