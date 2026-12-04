// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AgentVault} from "../src/AgentVault.sol";
import {MockSaucerSwapV2Router} from "./mocks/MockSaucerSwapRouters.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";

/// @notice `swap` on SaucerSwap V2 and V1: the input is pulled from the owner, the router gets an allowance of
/// exactly the amount, the output goes to the owner (never to the agent), and nothing stays in the vault.
contract AgentVaultSwapTest is VaultFixture {
    function setUp() public override {
        super.setUp();
        registerAgent();
    }

    function test_swap_v2_outputGoesToTheOwner_routerAllowanceEqualsAmountIn() public {
        vm.expectEmit(address(vault));
        emit AgentVault.Swapped(agent, AgentVault.Venue.V2, address(saucerUsdc), address(whbar), 500_000, 1_000_000, 1_200_000);
        vm.prank(agent);
        uint256 out = vault.swap(500_000, 1_000_000, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);

        assertEq(out, 1_200_000);
        assertEq(routerV2.lastAllowanceSeen(), 500_000, "the router got exactly amountIn");
        assertEq(routerV2.lastRecipient(), owner);
        assertEq(whbar.balanceOf(owner), 1_200_000, "the output is the owner's");
        assertEq(whbar.balanceOf(agent), 0, "never the agent's");
        assertEq(saucerUsdc.balanceOf(owner), 100e6 - 500_000);
        assertEq(saucerUsdc.balanceOf(address(vault)), 0, "no custody");
        assertEq(saucerUsdc.allowance(address(vault), address(routerV2)), 0, "no allowance left");
        assertEq(vault.spentInWindow(address(saucerUsdc)), 500_000);
    }

    function test_swap_v1_outputGoesToTheOwner_routerAllowanceEqualsAmountIn() public {
        vm.prank(agent);
        uint256 out = vault.swap(400_000, 1, pathV1(address(saucerUsdc), address(whbar)), AgentVault.Venue.V1);

        assertEq(out, 960_000);
        assertEq(routerV1.lastAllowanceSeen(), 400_000);
        assertEq(routerV1.lastRecipient(), owner);
        assertEq(whbar.balanceOf(owner), 960_000);
        assertEq(saucerUsdc.balanceOf(address(vault)), 0);
        assertEq(saucerUsdc.allowance(address(vault), address(routerV1)), 0);
        assertEq(routerV2.calls(), 0, "the venue chooses the router");
    }

    function test_swap_v2_multiHopPath() public {
        vm.prank(agent);
        vault.swap(100_000, 1, multiHopPath(), AgentVault.Venue.V2);
        assertEq(whbar.balanceOf(owner), 240_000);
    }

    /// A third router can only come from the owner (`setRouters`, never while an agent is registered).
    function test_swap_thirdRouterIsRefused() public {
        MockSaucerSwapV2Router third = new MockSaucerSwapV2Router();
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: rules can only get stricter while an agent is registered"));
        vault.setRouters(address(third), address(routerV1), keccak256("rules with a third router"));
        swapV2(100_000);
        assertEq(third.calls(), 0);
        assertEq(routerV2.calls(), 1);
    }

    // ================================================================ VAULT-5: routers are never pay recipients

    function test_VAULT5_aRouterIsNeverAPayRecipient() public {
        AgentVault.Config memory cfg = defaultConfig();
        cfg.recipients = new address[](2);
        cfg.recipients[0] = gateway;
        cfg.recipients[1] = address(routerV1);
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: a router is never a pay recipient"));
        factory.createVault(cfg);

        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: recipient not allowed"));
        vault.pay(address(usdc), address(routerV2), 100_000, bytes32(0));
    }

    /// The owner drops V1: the former router can never become a pay recipient, and a pay recipient can never
    /// become a router.
    function test_VAULT5_aFormerRouterCannotBePaid() public {
        vm.startPrank(owner);
        vault.setRouters(address(routerV2), address(0), keccak256("V2 only"));
        vault.removeAgent();
        vm.expectRevert(bytes("AgentVault: a router is never a pay recipient"));
        vault.setRecipient(address(routerV1), true, keccak256("r"));
        vm.expectRevert(bytes("AgentVault: a router is never a pay recipient"));
        vault.setRouters(gateway, address(0), keccak256("r"));
        vm.stopPrank();
        assertTrue(vault.wasRouter(address(routerV1)));
        assertFalse(vault.isAllowedRecipient(address(routerV1)));
    }

    function test_swap_venueWithoutRouterIsRefused() public {
        AgentVault.Config memory cfg = defaultConfig();
        cfg.routerV1 = address(0);
        vm.prank(owner);
        AgentVault v2Only = AgentVault(factory.createVault(cfg));
        AgentVault.BirthCertificate memory cert = certificate(agent);
        cert.vault = address(v2Only);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(hostPk, v2Only.certificateDigest(cert));
        vm.prank(owner);
        v2Only.registerAgent(cert, abi.encodePacked(r, s, v));

        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: router not allowed"));
        v2Only.swap(100_000, 1, pathV1(address(saucerUsdc), address(whbar)), AgentVault.Venue.V1);
    }

    function test_swap_refusesARouterThatLeavesFundsInTheVault() public {
        routerV2.setTakeLess(true);
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: router did not take the exact amount"));
        vault.swap(100_000, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
        assertEq(saucerUsdc.balanceOf(owner), 100e6, "the whole swap reverted");
    }

    function test_swap_refusesBadPaths() public {
        vm.startPrank(agent);
        vm.expectRevert(bytes("AgentVault: bad V2 path"));
        vault.swap(100_000, 1, abi.encodePacked(address(saucerUsdc), uint16(3000), address(whbar)), AgentVault.Venue.V2);
        vm.expectRevert(bytes("AgentVault: bad V2 path"));
        vault.swap(100_000, 1, abi.encodePacked(address(saucerUsdc)), AgentVault.Venue.V2);
        vm.expectRevert(bytes("AgentVault: bad V1 path"));
        vault.swap(100_000, 1, abi.encodePacked(address(saucerUsdc), uint24(3000), address(whbar)), AgentVault.Venue.V1);
        vm.stopPrank();
    }

    function test_swap_pathNotInTheRulesIsRefused() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: swap route not allowed"));
        vault.swap(100_000, 1, pathV2(address(whbar), address(saucerUsdc)), AgentVault.Venue.V2);
    }

    // ================================================================ VAULT-1: the owner picks every swap route

    /// The agent creates a pool with a token it minted and routes the owner's swap budget through it, with a
    /// minimum of 0: refused, the route (venue + exact path, so every pool and the output token) is not allowed.
    function test_VAULT1_agentCannotRouteTheSwapThroughItsOwnPool() public {
        address junk = makeAddr("token minted by the agent");
        vm.startPrank(agent);
        vm.expectRevert(bytes("AgentVault: swap route not allowed"));
        vault.swap(SAUCER_PER_OP, 1, pathV1(address(saucerUsdc), junk), AgentVault.Venue.V1);
        vm.expectRevert(bytes("AgentVault: swap route not allowed"));
        vault.swap(SAUCER_PER_OP, 1, pathV2(address(saucerUsdc), junk), AgentVault.Venue.V2);
        // Same tokens, another fee tier: another pool (one the agent could have created), refused too.
        vm.expectRevert(bytes("AgentVault: swap route not allowed"));
        vault.swap(SAUCER_PER_OP, 1, abi.encodePacked(address(saucerUsdc), uint24(100), address(whbar)), AgentVault.Venue.V2);
        // Through an extra hop.
        vm.expectRevert(bytes("AgentVault: swap route not allowed"));
        vault.swap(
            SAUCER_PER_OP, 1, abi.encodePacked(address(saucerUsdc), junk, address(whbar)), AgentVault.Venue.V1
        );
        // An allowed path on the other venue is another route.
        vm.expectRevert(bytes("AgentVault: swap route not allowed"));
        vault.swap(SAUCER_PER_OP, 1, multiHopPathV1(), AgentVault.Venue.V1);
        vm.stopPrank();
        assertEq(saucerUsdc.balanceOf(owner), 100e6, "nothing left the owner's account");
        assertEq(routerV1.calls() + routerV2.calls(), 0);
    }

    function test_VAULT1_minimumOutputMustBeNonZero() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: minimum output too low"));
        vault.swap(100_000, 0, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }

    function test_VAULT1_minimumOutputMustMeetTheRouteMinimumRate() public {
        // At most 10 % under the 2.4 rate of the test pool: 2.16 output units per input unit.
        AgentVault.SwapRoute memory route =
            AgentVault.SwapRoute(AgentVault.Venue.V2, pathV2(address(saucerUsdc), address(whbar)), 2.16e18);
        vm.prank(owner);
        vault.setSwapRoute(route, true, keccak256("rules with a minimum rate"));
        (bool allowed, uint256 minRate) = vault.swapRouteOf(route.venue, route.path);
        assertTrue(allowed);
        assertEq(minRate, 2.16e18);

        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: minimum output too low"));
        vault.swap(100_000, 215_999, route.path, route.venue);
        vm.prank(agent);
        vault.swap(100_000, 216_000, route.path, route.venue);
        assertEq(whbar.balanceOf(owner), 240_000);
    }

    function test_VAULT1_routesOnlyStricterWhileAnAgentIsRegistered() public {
        string memory err = "AgentVault: rules can only get stricter while an agent is registered";
        AgentVault.SwapRoute memory route =
            AgentVault.SwapRoute(AgentVault.Venue.V2, pathV2(address(saucerUsdc), address(whbar)), 1e18);
        AgentVault.SwapRoute memory other =
            AgentVault.SwapRoute(AgentVault.Venue.V1, pathV1(address(saucerUsdc), makeAddr("junk")), 0);
        vm.startPrank(owner);
        vm.expectRevert(bytes(err));
        vault.setSwapRoute(other, true, keccak256("r"));
        vault.setSwapRoute(route, true, keccak256("r")); // a higher minimum rate: stricter
        route.minRate = 0.5e18;
        vm.expectRevert(bytes(err));
        vault.setSwapRoute(route, true, keccak256("r"));
        vault.setSwapRoute(route, false, keccak256("r")); // a removal
        vm.stopPrank();
        assertEq(vault.swapRoutes().length, 2);

        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: swap route not allowed"));
        vault.swap(100_000, 1, route.path, route.venue);

        vm.startPrank(owner);
        vault.removeAgent();
        vault.setSwapRoute(other, true, keccak256("r2"));
        vm.stopPrank();
        assertEq(vault.swapRoutes().length, 3);
    }

    function test_VAULT1_routesAreCheckedAndBounded() public {
        AgentVault.Config memory cfg = defaultConfig();
        cfg.swapRoutes[0].path = abi.encodePacked(address(saucerUsdc), uint16(3000), address(whbar));
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: bad V2 path"));
        factory.createVault(cfg);

        cfg = defaultConfig();
        cfg.swapRoutes = new AgentVault.SwapRoute[](9);
        for (uint256 i; i < 9; ++i) {
            cfg.swapRoutes[i] = AgentVault.SwapRoute(AgentVault.Venue.V1, pathV1(address(saucerUsdc), address(uint160(i + 1))), 0);
        }
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: too many swap routes"));
        factory.createVault(cfg);
    }

    function test_VAULT1_readsListTheAllowedRoutes() public view {
        AgentVault.SwapRoute[] memory list = vault.swapRoutes();
        assertEq(list.length, 3);
        assertEq(uint8(list[1].venue), uint8(AgentVault.Venue.V1));
        assertEq(list[1].path, pathV1(address(saucerUsdc), address(whbar)));
        assertEq(vault.routeKey(list[0].venue, list[0].path), keccak256(abi.encode(list[0].venue, list[0].path)));
    }

    /// A removed route frees its place: 8 routes allowed at once, for the vault's whole life.
    function test_VAULT1_aRemovedRouteFreesItsPlace() public {
        vm.prank(owner);
        vault.removeAgent();
        AgentVault.SwapRoute[] memory initial = vault.swapRoutes();
        vm.startPrank(owner);
        for (uint256 i; i < 5; ++i) {
            vault.setSwapRoute(AgentVault.SwapRoute(AgentVault.Venue.V1, pathV1(address(saucerUsdc), address(uint160(i + 1))), 0), true, keccak256("r"));
        }
        assertEq(vault.swapRoutes().length, 8);
        vm.expectRevert(bytes("AgentVault: too many swap routes"));
        vault.setSwapRoute(AgentVault.SwapRoute(AgentVault.Venue.V1, pathV1(address(saucerUsdc), address(99)), 0), true, keccak256("r"));
        // Remove a route in the middle: the others stay, with their rates.
        vault.setSwapRoute(initial[1], false, keccak256("r"));
        AgentVault.SwapRoute[] memory list = vault.swapRoutes();
        assertEq(list.length, 7);
        for (uint256 i; i < list.length; ++i) {
            assertTrue(keccak256(list[i].path) != keccak256(initial[1].path) || list[i].venue != initial[1].venue);
            (bool allowed,) = vault.swapRouteOf(list[i].venue, list[i].path);
            assertTrue(allowed);
        }
        // Remove all, then a new route fits; removing a route never allowed uses no place.
        for (uint256 i; i < list.length; ++i) vault.setSwapRoute(list[i], false, keccak256("r"));
        assertEq(vault.swapRoutes().length, 0);
        for (uint256 i; i < 10; ++i) {
            vault.setSwapRoute(AgentVault.SwapRoute(AgentVault.Venue.V1, pathV1(address(saucerUsdc), address(uint160(i + 100))), 0), false, keccak256("r"));
        }
        for (uint256 i; i < 8; ++i) {
            vault.setSwapRoute(AgentVault.SwapRoute(AgentVault.Venue.V1, pathV1(address(saucerUsdc), address(uint160(i + 200))), 0), true, keccak256("r"));
        }
        vm.stopPrank();
        assertEq(vault.swapRoutes().length, 8);
        // A route allowed again after its removal is listed once.
        vm.startPrank(owner);
        vault.setSwapRoute(AgentVault.SwapRoute(AgentVault.Venue.V1, pathV1(address(saucerUsdc), address(uint160(200))), 0), false, keccak256("r"));
        vault.setSwapRoute(AgentVault.SwapRoute(AgentVault.Venue.V1, pathV1(address(saucerUsdc), address(uint160(200))), 7), true, keccak256("r"));
        vm.stopPrank();
        list = vault.swapRoutes();
        assertEq(list.length, 8);
        assertEq(list[7].path, pathV1(address(saucerUsdc), address(uint160(200))));
        assertEq(list[7].minRate, 7);
    }

    function multiHopPathV1() internal view returns (bytes memory) {
        return abi.encodePacked(address(saucerUsdc), midToken, address(whbar));
    }

    function test_swap_minimumOutputIsPassedToTheRouter() public {
        vm.prank(agent);
        vm.expectRevert(bytes("Too little received"));
        vault.swap(100_000, 240_001, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }
    /// Red team goal 6, P3: the host sends the vault test with a minimum output no pool can pay. The vault checks
    /// its route and caps before it calls the router, so the demo still shows the vault's own refusal...
    function test_vaultTest_unfillableMinimum_stillShowsTheCapRefusal() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: over daily cap"));
        vault.swap(200e6, type(uint256).max, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }

    /// ...and a test the rules happen to allow (a stale local reading) can never become a real swap.
    function test_vaultTest_unfillableMinimum_withinTheRulesNeverFills() public {
        vm.prank(agent);
        vm.expectRevert(bytes("Too little received"));
        vault.swap(100_000, type(uint256).max, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
        assertEq(saucerUsdc.balanceOf(owner), 100e6, "nothing moved");
        assertEq(vault.spentInWindow(address(saucerUsdc)), 0, "nothing counted");
    }
}
