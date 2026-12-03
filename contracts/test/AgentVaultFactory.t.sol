// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AgentVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {IEnclaveRegistry} from "../src/interfaces/IEnclaveRegistry.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";

/// @notice One vault per launch, owned by its creator, created before the agent is born.
contract AgentVaultFactoryTest is VaultFixture {
    function test_createVault_ownedByTheCaller() public {
        address alice = makeAddr("alice");
        vm.expectEmit(true, false, false, true, address(factory));
        emit AgentVaultFactory.VaultCreated(alice, address(0), rulesHash);
        vm.prank(alice);
        address created = factory.createVault(defaultConfig());

        AgentVault v = AgentVault(created);
        assertEq(v.owner(), alice);
        assertEq(address(v.registry()), address(registry));
        assertEq(v.policyOf(), rulesHash);
        assertEq(v.agent(), address(0), "no agent before its birth");
        assertTrue(factory.isVault(created));
        address[] memory list = factory.vaultsOf(alice);
        assertEq(list.length, 1);
        assertEq(list[0], created);
    }

    function test_createVault_keepsTheRules() public {
        assertEq(vault.owner(), owner);
        (bool listed, uint120 dailyCap, uint120 maxPerOp) = vault.limitOf(address(saucerUsdc));
        assertTrue(listed);
        assertEq(dailyCap, SAUCER_DAILY);
        assertEq(maxPerOp, SAUCER_PER_OP);
        assertEq(vault.topUpToken(), address(usdc));
        assertEq(vault.topUpDailyCap(), TOPUP_DAILY);
        assertEq(vault.routerV2(), address(routerV2));
        assertEq(vault.routerV1(), address(routerV1));
        assertTrue(vault.isAllowedRecipient(gateway));
        assertEq(vault.guardian(), sentinel);
        assertFalse(factory.isVault(makeAddr("random")));
    }

    function test_constructor_refusesZeroRegistry() public {
        vm.expectRevert(bytes("AgentVaultFactory: zero registry"));
        new AgentVaultFactory(IEnclaveRegistry(address(0)));
    }
}
