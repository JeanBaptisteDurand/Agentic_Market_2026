// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AgentVault} from "../src/AgentVault.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";

/// @notice (P2) I18, the green light: above the soft limit, nothing runs without the owner's approval, within
/// the approval window, and only for the request that was approved.
contract AgentVaultApprovalTest is VaultFixture {
    uint120 internal constant USDC_SOFT = 100_000; // below the 0.20 per operation
    uint120 internal constant SAUCER_SOFT = 300_000; // below the 0.50 per operation

    function setUp() public override {
        super.setUp();
        AgentVault.Config memory cfg = defaultConfig();
        cfg.tokens[0].softLimit = USDC_SOFT;
        cfg.tokens[1].softLimit = SAUCER_SOFT;
        vm.prank(owner);
        vault = AgentVault(factory.createVault(cfg));
        vm.startPrank(owner);
        usdc.approve(address(vault), 50e6);
        saucerUsdc.approve(address(vault), 50e6);
        vm.stopPrank();
        registerAgent();
    }

    function _request(AgentVault.Action action, address token, address to, uint256 amount) internal returns (uint256 id) {
        vm.prank(agent);
        id = vault.requestLarge(action, token, to, amount);
    }

    function _approve(uint256 id) internal {
        vm.prank(owner);
        vault.approve(id);
    }

    function _swap(uint256 amount, AgentVault.Venue venue) internal {
        bytes memory path = venue == AgentVault.Venue.V2
            ? pathV2(address(saucerUsdc), address(whbar))
            : pathV1(address(saucerUsdc), address(whbar));
        vm.prank(agent);
        vault.swap(amount, 0, path, venue);
    }

    function test_I18_aboveTheSoftLimitWithoutApprovalRefused() public {
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        _swap(400_000, AgentVault.Venue.V2);
    }

    function test_I18_atTheSoftLimitNoApprovalNeeded() public {
        _swap(SAUCER_SOFT, AgentVault.Venue.V2);
        assertEq(vault.spentInWindow(address(saucerUsdc)), SAUCER_SOFT);
    }

    function test_I18_approvedSpendRunsOnceWithinTheWindow() public {
        uint256 id = _request(AgentVault.Action.Swap, address(saucerUsdc), address(routerV2), 400_000);
        vm.expectEmit(address(vault));
        emit AgentVault.LargeApproved(id, uint64(block.timestamp + 30 minutes));
        _approve(id);
        vm.warp(block.timestamp + 29 minutes);
        _swap(400_000, AgentVault.Venue.V2);
        assertTrue(vault.requestOf(id).executed);

        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        _swap(400_000, AgentVault.Venue.V2);
    }

    function test_I18_expiredApprovalRefused() public {
        uint256 id = _request(AgentVault.Action.Swap, address(saucerUsdc), address(routerV2), 400_000);
        _approve(id);
        vm.warp(block.timestamp + 30 minutes + 1);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        _swap(400_000, AgentVault.Venue.V2);
    }

    function test_I18_approvalForAnotherRequestRefused() public {
        uint256 id = _request(AgentVault.Action.Swap, address(saucerUsdc), address(routerV2), 400_000);
        _approve(id);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        _swap(450_000, AgentVault.Venue.V2); // another amount
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        _swap(400_000, AgentVault.Venue.V1); // another router
    }

    function test_I18_unapprovedRequestDoesNothing() public {
        _request(AgentVault.Action.Swap, address(saucerUsdc), address(routerV2), 400_000);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        _swap(400_000, AgentVault.Venue.V2);
    }

    function test_I18_payAndTopUpAreGatedToo() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        vault.pay(address(usdc), gateway, 150_000, bytes32(0));
        _approve(_request(AgentVault.Action.Pay, address(usdc), gateway, 150_000));
        vm.prank(agent);
        vault.pay(address(usdc), gateway, 150_000, bytes32(0));
        assertEq(usdc.balanceOf(gateway), 150_000);

        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        vault.topUp(150_000);
        _approve(_request(AgentVault.Action.TopUp, address(usdc), agent, 150_000));
        vm.prank(agent);
        vault.topUp(150_000);
        assertEq(usdc.balanceOf(agent), 150_000);
    }

    function test_I18_onlyTheOwnerApproves() public {
        uint256 id = _request(AgentVault.Action.Swap, address(saucerUsdc), address(routerV2), 400_000);
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.approve(id);
        vm.prank(sentinel);
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.approve(id);
    }

    function test_I18_approveRefusesUnknownOrUsedRequests() public {
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: unknown or used request"));
        vault.approve(42);
        uint256 id = _request(AgentVault.Action.Swap, address(saucerUsdc), address(routerV2), 400_000);
        _approve(id);
        _swap(400_000, AgentVault.Venue.V2);
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: unknown or used request"));
        vault.approve(id);
    }

    function test_I18_requestLargeChecksItsTarget() public {
        vm.startPrank(agent);
        vm.expectRevert(bytes("AgentVault: recipient not allowed"));
        vault.requestLarge(AgentVault.Action.Pay, address(usdc), makeAddr("attacker"), 150_000);
        vm.expectRevert(bytes("AgentVault: a top-up goes to the agent"));
        vault.requestLarge(AgentVault.Action.TopUp, address(usdc), makeAddr("attacker"), 150_000);
        vm.expectRevert(bytes("AgentVault: router not allowed"));
        vault.requestLarge(AgentVault.Action.Swap, address(saucerUsdc), makeAddr("third router"), 400_000);
        vm.expectRevert(bytes("AgentVault: bad large request"));
        vault.requestLarge(AgentVault.Action.Swap, address(whbar), address(routerV2), 400_000);
        vm.stopPrank();
        vm.prank(sentinel);
        vm.expectRevert(bytes("AgentVault: only the registered agent"));
        vault.requestLarge(AgentVault.Action.Swap, address(saucerUsdc), address(routerV2), 400_000);
    }

    function test_I18_softLimitOnlyStricterWhileAnAgentIsRegistered() public {
        string memory err = "AgentVault: rules can only get stricter while an agent is registered";
        vm.startPrank(owner);
        vm.expectRevert(bytes(err));
        vault.setSoftLimit(address(saucerUsdc), SAUCER_SOFT + 1, keccak256("r"));
        vm.expectRevert(bytes(err));
        vault.setSoftLimit(address(saucerUsdc), 0, keccak256("r"));
        vault.setSoftLimit(address(saucerUsdc), 200_000, keccak256("r"));
        vm.stopPrank();
        assertEq(vault.softLimitOf(address(saucerUsdc)), 200_000);
        assertEq(vault.tokens()[1].softLimit, 200_000);
    }

    function test_I18_capsStillApplyToAnApprovedSpend() public {
        uint256 id = _request(AgentVault.Action.Swap, address(saucerUsdc), address(routerV2), 600_000);
        _approve(id);
        vm.expectRevert(bytes("AgentVault: over per-operation max"));
        _swap(600_000, AgentVault.Venue.V2);
    }
}
