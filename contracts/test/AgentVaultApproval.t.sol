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

    function _path(AgentVault.Venue venue) internal view returns (bytes memory) {
        return venue == AgentVault.Venue.V2
            ? pathV2(address(saucerUsdc), address(whbar))
            : pathV1(address(saucerUsdc), address(whbar));
    }

    function _swap(uint256 amount, AgentVault.Venue venue) internal {
        vm.prank(agent);
        vault.swap(amount, 1, _path(venue), venue);
    }

    function _requestSwap(uint256 amount, AgentVault.Venue venue) internal returns (uint256 id) {
        vm.prank(agent);
        id = vault.requestLargeSwap(amount, 1, _path(venue), venue);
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
        uint256 id = _requestSwap(400_000, AgentVault.Venue.V2);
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
        uint256 id = _requestSwap(400_000, AgentVault.Venue.V2);
        _approve(id);
        vm.warp(block.timestamp + 30 minutes + 1);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        _swap(400_000, AgentVault.Venue.V2);
    }

    function test_I18_approvalForAnotherRequestRefused() public {
        uint256 id = _requestSwap(400_000, AgentVault.Venue.V2);
        _approve(id);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        _swap(450_000, AgentVault.Venue.V2); // another amount
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        _swap(400_000, AgentVault.Venue.V1); // another router
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        vault.swap(400_000, 1, multiHopPath(), AgentVault.Venue.V2); // another path, same router
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        vault.swap(400_000, 2, _path(AgentVault.Venue.V2), AgentVault.Venue.V2); // another minimum output
    }

    /// VAULT-2: the owner approves "0.40 USDC -> WHBAR on V2, at least 0.95 WHBAR": the approval is for that
    /// path and that minimum only. The request shows them to the owner.
    function test_VAULT2_largeSwapApprovalBindsThePathAndTheMinimumOutput() public {
        bytes memory path = _path(AgentVault.Venue.V2);
        vm.expectEmit(address(vault));
        emit AgentVault.LargeSwapRequested(1, AgentVault.Venue.V2, path, 950_000);
        vm.prank(agent);
        uint256 id = vault.requestLargeSwap(400_000, 950_000, path, AgentVault.Venue.V2);
        assertEq(vault.requestOf(id).terms, keccak256(abi.encode(AgentVault.Venue.V2, path, uint256(950_000))));
        _approve(id);

        vm.startPrank(agent);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        vault.swap(400_000, 1, path, AgentVault.Venue.V2);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        vault.swap(400_000, 950_000, multiHopPath(), AgentVault.Venue.V2);
        vault.swap(400_000, 950_000, path, AgentVault.Venue.V2);
        vm.stopPrank();
        assertTrue(vault.requestOf(id).executed);
        assertEq(whbar.balanceOf(owner), 960_000);
    }

    function test_VAULT2_aLargeSwapRequestNeedsAnAllowedRoute() public {
        vm.startPrank(agent);
        vm.expectRevert(bytes("AgentVault: swap route not allowed"));
        vault.requestLargeSwap(400_000, 1, pathV1(address(saucerUsdc), makeAddr("junk")), AgentVault.Venue.V1);
        vm.expectRevert(bytes("AgentVault: minimum output too low"));
        vault.requestLargeSwap(400_000, 0, _path(AgentVault.Venue.V2), AgentVault.Venue.V2);
        vm.expectRevert(bytes("AgentVault: a large swap uses requestLargeSwap"));
        vault.requestLarge(AgentVault.Action.Swap, address(saucerUsdc), address(routerV2), 400_000);
        vm.stopPrank();
    }

    function test_I18_unapprovedRequestDoesNothing() public {
        _requestSwap(400_000, AgentVault.Venue.V2);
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
        uint256 id = _requestSwap(400_000, AgentVault.Venue.V2);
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
        uint256 id = _requestSwap(400_000, AgentVault.Venue.V2);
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
        vm.expectRevert(bytes("AgentVault: bad large request"));
        vault.requestLarge(AgentVault.Action.Pay, address(whbar), gateway, 400_000);
        vm.stopPrank();
        vm.prank(sentinel);
        vm.expectRevert(bytes("AgentVault: only the registered agent"));
        vault.requestLargeSwap(400_000, 1, _path(AgentVault.Venue.V2), AgentVault.Venue.V2);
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

    /// VAULT-4: the owner approves agent A's request, then replaces A by B: B cannot use A's approval, and the
    /// owner cannot approve A's old request for B.
    function test_VAULT4_anApprovalIsForTheAgentThatAsked() public {
        uint256 id = _request(AgentVault.Action.Pay, address(usdc), gateway, 150_000);
        assertEq(vault.requestOf(id).agent, agent);
        _approve(id);

        address agentB = makeAddr("replacement agent");
        AgentVault.BirthCertificate memory cert = certificate(agentB);
        bytes memory sig = signCertificate(cert, hostPk);
        vm.startPrank(owner);
        vault.removeAgent();
        vault.registerAgent(cert, sig);
        vm.stopPrank();

        vm.prank(agentB);
        vm.expectRevert(bytes("AgentVault: above the soft limit without the owner's approval"));
        vault.pay(address(usdc), gateway, 150_000, bytes32(0));
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: request from another agent"));
        vault.approve(id);
        assertFalse(vault.requestOf(id).executed);
    }

    /// VAULT-6: a flood of requests leaves one approvable request per action, and a request expires.
    function test_VAULT6_aNewRequestReplacesThePendingOne() public {
        uint256 first = _request(AgentVault.Action.Pay, address(usdc), gateway, 150_000);
        uint256 topUpId = _request(AgentVault.Action.TopUp, address(usdc), agent, 150_000);
        uint256 second = _request(AgentVault.Action.Pay, address(usdc), gateway, 160_000);
        assertEq(vault.pendingRequestOf(AgentVault.Action.Pay), second);
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: request replaced by a newer one"));
        vault.approve(first);
        _approve(second);
        _approve(topUpId); // another action keeps its own pending request
    }

    function test_VAULT6_aRequestOlderThanAnHourCannotBeApproved() public {
        uint256 id = _request(AgentVault.Action.Pay, address(usdc), gateway, 150_000);
        vm.warp(block.timestamp + 1 hours + 1);
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: request too old"));
        vault.approve(id);
        vm.warp(block.timestamp - 2);
        _approve(id);
    }

    function test_I18_capsStillApplyToAnApprovedSpend() public {
        uint256 id = _requestSwap(600_000, AgentVault.Venue.V2);
        _approve(id);
        vm.expectRevert(bytes("AgentVault: over per-operation max"));
        _swap(600_000, AgentVault.Venue.V2);
    }
}
