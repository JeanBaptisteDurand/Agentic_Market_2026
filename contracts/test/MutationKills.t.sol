// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {VaultFixture} from "./utils/VaultFixture.sol";

/// Tests written by the mutation lane (docs/mutation.md): each kills a mutant of a guard that survived every
/// other Foundry unit test. The mutant's id is in the test's name.
contract MutationKillsTest is VaultFixture {
    function setUp() public override {
        super.setUp();
        registerAgent();
    }

    /// M191: a single amount over the daily cap is refused for that reason, before the window's sum is taken
    /// (with something already spent, the sum of a huge amount would overflow: a bare panic, not the owner's rule).
    function test_M191_anAmountOverTheDailyCapIsRefusedAsSuchEvenWhenTheSumWouldOverflow() public {
        pay(USDC_PER_OP);
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: over daily cap"));
        vault.pay(address(usdc), gateway, type(uint256).max, bytes32(0));
    }
}
