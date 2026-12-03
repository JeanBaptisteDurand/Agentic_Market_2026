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
        uint256 out = vault.swap(400_000, 0, pathV1(address(saucerUsdc), address(whbar)), AgentVault.Venue.V1);

        assertEq(out, 960_000);
        assertEq(routerV1.lastAllowanceSeen(), 400_000);
        assertEq(routerV1.lastRecipient(), owner);
        assertEq(whbar.balanceOf(owner), 960_000);
        assertEq(saucerUsdc.balanceOf(address(vault)), 0);
        assertEq(saucerUsdc.allowance(address(vault), address(routerV1)), 0);
        assertEq(routerV2.calls(), 0, "the venue chooses the router");
    }

    function test_swap_v2_multiHopPath() public {
        address mid = makeAddr("intermediate token");
        bytes memory path = abi.encodePacked(address(saucerUsdc), uint24(3000), mid, uint24(500), address(whbar));
        vm.prank(agent);
        vault.swap(100_000, 0, path, AgentVault.Venue.V2);
        assertEq(whbar.balanceOf(owner), 240_000);
    }

    function test_swap_thirdRouterIsRefused() public {
        MockSaucerSwapV2Router third = new MockSaucerSwapV2Router();
        vm.startPrank(owner);
        vault.removeAgent();
        vault.setRouters(address(third), address(routerV1), keccak256("rules with a third router"));
        vm.stopPrank();
        AgentVault.BirthCertificate memory cert = certificate(agent);
        cert.rulesHash = keccak256("rules with a third router");
        bytes memory sig = signCertificate(cert, hostPk);
        vm.prank(owner);
        vault.registerAgent(cert, sig);

        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: router not allowed"));
        vault.swap(100_000, 0, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
        assertEq(third.calls(), 0);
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
        v2Only.swap(100_000, 0, pathV1(address(saucerUsdc), address(whbar)), AgentVault.Venue.V1);
    }

    function test_swap_refusesARouterThatLeavesFundsInTheVault() public {
        routerV2.setTakeLess(true);
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: router did not take the exact amount"));
        vault.swap(100_000, 0, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
        assertEq(saucerUsdc.balanceOf(owner), 100e6, "the whole swap reverted");
    }

    function test_swap_refusesBadPaths() public {
        vm.startPrank(agent);
        vm.expectRevert(bytes("AgentVault: bad V2 path"));
        vault.swap(100_000, 0, abi.encodePacked(address(saucerUsdc), uint16(3000), address(whbar)), AgentVault.Venue.V2);
        vm.expectRevert(bytes("AgentVault: bad V2 path"));
        vault.swap(100_000, 0, abi.encodePacked(address(saucerUsdc)), AgentVault.Venue.V2);
        vm.expectRevert(bytes("AgentVault: bad V1 path"));
        vault.swap(100_000, 0, abi.encodePacked(address(saucerUsdc), uint24(3000), address(whbar)), AgentVault.Venue.V1);
        vm.stopPrank();
    }

    function test_swap_inputTokenMustBeInTheRules() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: token not in the rules"));
        vault.swap(100_000, 0, pathV2(address(whbar), address(saucerUsdc)), AgentVault.Venue.V2);
    }

    function test_swap_minimumOutputIsPassedToTheRouter() public {
        vm.prank(agent);
        vm.expectRevert(bytes("Too little received"));
        vault.swap(100_000, 240_001, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }
}
