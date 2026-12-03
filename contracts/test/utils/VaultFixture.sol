// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AgentVault} from "../../src/AgentVault.sol";
import {AgentVaultFactory} from "../../src/AgentVaultFactory.sol";
import {MockHtsToken} from "../mocks/MockHtsToken.sol";
import {MockSaucerSwapV1Router, MockSaucerSwapV2Router} from "../mocks/MockSaucerSwapRouters.sol";
import {RegistryFixture} from "./RegistryFixture.sol";

/// @notice A vault with the demo rules of spec S6 § 2, created through the factory, before the agent is born:
/// - Circle USDC: 1 USDC per 24 h, 0.20 per operation; `topUp` sub-cap 0.40 per 24 h;
/// - SaucerSwap USDC: 2 USDC per 24 h, 0.50 per operation;
/// - recipients: the AI gateway and the two SaucerSwap routers; 7 days; a guardian (the Sentinel);
/// - swap routes: SaucerSwap USDC -> WHBAR on V2 and on V1, and one V2 multi-hop path, no minimum rate.
/// The fleet host is admitted for `fleet-host` (route C) and signs the agent's birth certificate.
abstract contract VaultFixture is RegistryFixture {
    AgentVaultFactory internal factory;
    AgentVault internal vault;
    MockHtsToken internal usdc;
    MockHtsToken internal saucerUsdc;
    MockHtsToken internal whbar;
    MockSaucerSwapV2Router internal routerV2;
    MockSaucerSwapV1Router internal routerV1;

    address internal owner = makeAddr("owner wallet");
    address internal gateway = makeAddr("AI gateway account");
    address internal sentinel = makeAddr("sentinel agent key");
    address internal host;
    uint256 internal hostPk;
    address internal agent = makeAddr("night agent key");
    address internal midToken = makeAddr("intermediate token");

    uint120 internal constant USDC_DAILY = 1_000_000;
    uint120 internal constant USDC_PER_OP = 200_000;
    uint120 internal constant TOPUP_DAILY = 400_000;
    uint120 internal constant SAUCER_DAILY = 2_000_000;
    uint120 internal constant SAUCER_PER_OP = 500_000;

    bytes32 internal rulesHash = keccak256(bytes('{"template":"smart-dca","maxPerDay":"2 USDC","days":7}'));
    bytes32 internal templateHash = keccak256("smart-dca-plus recipe v1");

    function setUp() public virtual override {
        super.setUp();
        (host, hostPk) = makeAddrAndKey("fleet host machine key");
        bytes32 hostImage = allowRole("fleet-host", composeHash);
        admitC(host, "fleet-host", hostImage);

        usdc = new MockHtsToken("USD Coin (Circle, 0.0.429274)", "USDC");
        saucerUsdc = new MockHtsToken("USD Coin (SaucerSwap, 0.0.5449)", "USDC");
        whbar = new MockHtsToken("Wrapped HBAR (0.0.15058)", "WHBAR");
        routerV2 = new MockSaucerSwapV2Router();
        routerV1 = new MockSaucerSwapV1Router();
        factory = new AgentVaultFactory(registry);

        vm.prank(owner);
        vault = AgentVault(factory.createVault(defaultConfig()));

        // The owner keeps the money and gives the vault one allowance per token (HIP-336).
        usdc.mint(owner, 100e6);
        saucerUsdc.mint(owner, 100e6);
        vm.startPrank(owner);
        usdc.approve(address(vault), 50e6);
        saucerUsdc.approve(address(vault), 50e6);
        vm.stopPrank();
    }

    function defaultConfig() internal view returns (AgentVault.Config memory cfg) {
        cfg.tokens = new AgentVault.TokenLimit[](2);
        cfg.tokens[0] = AgentVault.TokenLimit(address(usdc), USDC_DAILY, USDC_PER_OP, 0);
        cfg.tokens[1] = AgentVault.TokenLimit(address(saucerUsdc), SAUCER_DAILY, SAUCER_PER_OP, 0);
        cfg.topUpToken = address(usdc);
        cfg.topUpDailyCap = TOPUP_DAILY;
        cfg.recipients = new address[](3);
        cfg.recipients[0] = gateway;
        cfg.recipients[1] = address(routerV2);
        cfg.recipients[2] = address(routerV1);
        cfg.routerV2 = address(routerV2);
        cfg.routerV1 = address(routerV1);
        cfg.endsAt = uint64(block.timestamp + 7 days);
        cfg.guardian = sentinel;
        cfg.rulesHash = rulesHash;
        cfg.swapRoutes = new AgentVault.SwapRoute[](3);
        cfg.swapRoutes[0] = AgentVault.SwapRoute(AgentVault.Venue.V2, pathV2(address(saucerUsdc), address(whbar)), 0);
        cfg.swapRoutes[1] = AgentVault.SwapRoute(AgentVault.Venue.V1, pathV1(address(saucerUsdc), address(whbar)), 0);
        cfg.swapRoutes[2] = AgentVault.SwapRoute(AgentVault.Venue.V2, multiHopPath(), 0);
    }

    function multiHopPath() internal view returns (bytes memory) {
        return abi.encodePacked(address(saucerUsdc), uint24(3000), midToken, uint24(500), address(whbar));
    }

    function certificate(address agentKey) internal view returns (AgentVault.BirthCertificate memory cert) {
        cert = AgentVault.BirthCertificate({
            agent: agentKey,
            owner: owner,
            templateHash: templateHash,
            rulesHash: rulesHash,
            vault: address(vault),
            bornAt: uint64(block.timestamp)
        });
    }

    function signCertificate(AgentVault.BirthCertificate memory cert, uint256 pk) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, vault.certificateDigest(cert));
        return abi.encodePacked(r, s, v);
    }

    function registerAgent() internal {
        AgentVault.BirthCertificate memory cert = certificate(agent);
        bytes memory sig = signCertificate(cert, hostPk);
        vm.prank(owner);
        vault.registerAgent(cert, sig);
    }

    function pathV2(address tokenIn, address tokenOut) internal pure returns (bytes memory) {
        return abi.encodePacked(tokenIn, uint24(3000), tokenOut);
    }

    function pathV1(address tokenIn, address tokenOut) internal pure returns (bytes memory) {
        return abi.encodePacked(tokenIn, tokenOut);
    }

    function swapV2(uint256 amountIn) internal returns (uint256) {
        vm.prank(agent);
        return vault.swap(amountIn, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }

    function pay(uint256 amount) internal {
        vm.prank(agent);
        vault.pay(address(usdc), gateway, amount, keccak256("x402 decision"));
    }
}
