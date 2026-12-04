// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AgentVault} from "../src/AgentVault.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";

/// @notice Red team goal 6, "the price floor on chain": the owner's MCP sets each route's `minRate` at launch to
/// half the rate the pool gives for the per-operation maximum (`routeFloor`, packages/cli/src/mcp/fleet/plan.ts).
/// The vault then refuses any swap whose minimum output is under it, whatever the fleet host sends; the owner can
/// raise it while the agent runs, never lower it; and a pool that moved under it fills nothing.
contract AgentVaultFloorTest is VaultFixture {
    /// The MCP's floor: `ROUTE_FLOOR_BPS` (5000) of the quote's rate, × 1e18 per base unit in.
    function routeFloor(uint256 amountIn, uint256 amountOut) internal pure returns (uint256) {
        return (amountOut * 1e18 * 5000) / (amountIn * 10_000);
    }

    AgentVault.SwapRoute internal routeV2;

    function setUp() public override {
        super.setUp();
        // At launch, before the agent is registered: the mock pool gives 2.4 per unit, so 1.2 is the floor.
        uint256 quote = (uint256(SAUCER_PER_OP) * routerV2.rate()) / 1e6;
        routeV2 = AgentVault.SwapRoute(
            AgentVault.Venue.V2, pathV2(address(saucerUsdc), address(whbar)), routeFloor(SAUCER_PER_OP, quote)
        );
        rulesHash = keccak256("rules with the launch floor");
        vm.prank(owner);
        vault.setSwapRoute(routeV2, true, rulesHash);
        registerAgent();
    }

    function test_floor_demoNumbersHeldByTheVault() public {
        // Test S9: 0.50 USDC gives 21.190403 WHBAR on V2. The pool at that rate, and the MCP's floor from that
        // quote (half of it, per base unit in) set on the route: the owner raises the launch's floor to it.
        vm.store(address(routerV2), bytes32(uint256(0)), bytes32(uint256(42_380_807)));
        uint256 quote = (uint256(500_000) * routerV2.rate()) / 1e6;
        assertEq(quote, 21_190_403);
        AgentVault.SwapRoute memory demo = routeV2;
        demo.minRate = routeFloor(500_000, quote);
        assertEq(demo.minRate, 21_190_403e12);
        vm.prank(owner);
        vault.setSwapRoute(demo, true, keccak256("rules with the demo floor"));
        // The least output the vault accepts for 0.50 USDC is half the quote, rounded down.
        uint256 least = (uint256(500_000) * demo.minRate) / 1e18;
        assertEq(least, 10_595_201);
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: minimum output too low"));
        vault.swap(500_000, least - 1, demo.path, demo.venue);
        assertEq(routerV2.calls(), 0, "the router was never called");
        vm.prank(agent);
        assertEq(vault.swap(500_000, least, demo.path, demo.venue), quote);
    }

    function test_floor_refusesAHackedHostsMinimumWhateverItSends() public {
        assertEq(routeV2.minRate, 1.2e18);
        uint256 least = (uint256(SAUCER_PER_OP) * routeV2.minRate) / 1e18;
        uint256[3] memory sent = [uint256(1), least / 2, least - 1];
        for (uint256 i; i < sent.length; ++i) {
            vm.prank(agent);
            vm.expectRevert(bytes("AgentVault: minimum output too low"));
            vault.swap(SAUCER_PER_OP, sent[i], routeV2.path, routeV2.venue);
        }
        assertEq(vault.spentInWindow(address(saucerUsdc)), 0, "nothing spent");
        assertEq(routerV2.calls(), 0, "the router was never called");
        // At the floor, the swap goes through at the pool's price.
        vm.prank(agent);
        uint256 out = vault.swap(SAUCER_PER_OP, least, routeV2.path, routeV2.venue);
        assertEq(out, 1_200_000);
    }

    function test_floor_aPoolMovedUnderItFillsNothing() public {
        // Someone moves the pool to 1.0 per unit (under the 1.2 floor): slot 0 of the mock is its rate.
        vm.store(address(routerV2), bytes32(uint256(0)), bytes32(uint256(1_000_000)));
        // The host's honest minimum (its quote less 1 %) is under the floor: refused by the vault.
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: minimum output too low"));
        vault.swap(SAUCER_PER_OP, 495_000, routeV2.path, routeV2.venue);
        // A minimum at the floor: the pool cannot pay it.
        vm.prank(agent);
        vm.expectRevert(bytes("Too little received"));
        vault.swap(SAUCER_PER_OP, 600_000, routeV2.path, routeV2.venue);
        assertEq(saucerUsdc.balanceOf(owner), 100e6, "nothing moved");
    }

    function test_floor_theOwnerCanRaiseItWhileTheAgentRunsNeverLowerIt() public {
        AgentVault.SwapRoute memory raised = routeV2;
        raised.minRate = 2e18;
        vm.prank(owner);
        vault.setSwapRoute(raised, true, keccak256("rules with a higher floor"));
        (, uint256 minRate) = vault.swapRouteOf(raised.venue, raised.path);
        assertEq(minRate, 2e18);
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: minimum output too low"));
        vault.swap(SAUCER_PER_OP, 999_999, raised.path, raised.venue);

        AgentVault.SwapRoute memory lowered = routeV2;
        lowered.minRate = 0;
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: rules can only get stricter while an agent is registered"));
        vault.setSwapRoute(lowered, true, keccak256("rules without a floor"));
    }
}
