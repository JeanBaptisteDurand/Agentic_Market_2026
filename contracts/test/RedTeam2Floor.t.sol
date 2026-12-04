// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AgentVault} from "../src/AgentVault.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";

/// @notice Red team 2, goal 4 (docs/security-review-2.md): attacks on the vault's price floor (PR 69) that held.
/// - a route removed while the agent runs, then added again with a lower floor (or a new route next to it);
/// - a large swap requested at the floor, the floor raised before the owner approves: the approved swap is
///   checked against the floor of the moment it runs;
/// - rounding at the floor: the least output is `amountIn × minRate / 1e18` rounded down, so a minimum one unit
///   under it is refused at every size, and a size whose floor rounds to 0 still needs a non-zero minimum.
contract RedTeam2FloorTest is VaultFixture {
    AgentVault.SwapRoute internal routeV2;
    string internal constant STRICTER = "AgentVault: rules can only get stricter while an agent is registered";

    function setUp() public override {
        super.setUp();
        routeV2 = AgentVault.SwapRoute(AgentVault.Venue.V2, pathV2(address(saucerUsdc), address(whbar)), 1.2e18);
        rulesHash = keccak256("rules with the launch floor");
        vm.prank(owner);
        vault.setSwapRoute(routeV2, true, rulesHash);
        registerAgent();
    }

    function test_redteam2_removedRouteCannotComeBackWithALowerFloor() public {
        vm.startPrank(owner);
        vault.setSwapRoute(routeV2, false, keccak256("route removed"));
        AgentVault.SwapRoute memory lower = routeV2;
        lower.minRate = 0;
        vm.expectRevert(bytes(STRICTER));
        vault.setSwapRoute(lower, true, keccak256("route back without a floor"));
        // Not even at its old floor: a removed route stays removed while the agent runs.
        vm.expectRevert(bytes(STRICTER));
        vault.setSwapRoute(routeV2, true, keccak256("route back"));
        // Nor the same pair on another fee tier (another route key).
        AgentVault.SwapRoute memory otherFee = AgentVault.SwapRoute(
            AgentVault.Venue.V2, abi.encodePacked(address(saucerUsdc), uint24(500), address(whbar)), 0
        );
        vm.expectRevert(bytes(STRICTER));
        vault.setSwapRoute(otherFee, true, keccak256("cheaper fee tier"));
        vm.stopPrank();
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: swap route not allowed"));
        vault.swap(SAUCER_PER_OP, 1, routeV2.path, routeV2.venue);
    }

    function test_redteam2_anApprovedLargeSwapMeetsTheFloorOfTheMomentItRuns() public {
        vm.prank(owner);
        vault.setSoftLimit(address(saucerUsdc), 100_000, keccak256("soft limit"));
        uint256 least = (uint256(SAUCER_PER_OP) * routeV2.minRate) / 1e18;
        vm.prank(agent);
        uint256 id = vault.requestLargeSwap(SAUCER_PER_OP, least, routeV2.path, routeV2.venue);
        vm.prank(owner);
        vault.approve(id);
        // The owner raises the floor before the host makes the approved swap.
        AgentVault.SwapRoute memory raised = routeV2;
        raised.minRate = 2e18;
        vm.prank(owner);
        vault.setSwapRoute(raised, true, keccak256("higher floor"));
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: minimum output too low"));
        vault.swap(SAUCER_PER_OP, least, routeV2.path, routeV2.venue);
        assertEq(routerV2.calls(), 0, "the router was never called");
    }

    function testFuzz_redteam2_oneUnitUnderTheFloorIsAlwaysRefused(uint256 amountIn) public {
        amountIn = bound(amountIn, 1, SAUCER_PER_OP);
        uint256 least = (amountIn * routeV2.minRate) / 1e18;
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: minimum output too low"));
        vault.swap(amountIn, least == 0 ? 0 : least - 1, routeV2.path, routeV2.venue);
    }
}
