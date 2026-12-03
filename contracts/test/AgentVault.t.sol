// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";

contract AgentVaultTest is VaultFixture {
    function setUp() public override {
        super.setUp();
        registerAgent();
    }

    /// The revert of a token `transferFrom` beyond the allowance the owner gave the vault.
    function _allowanceError(uint256 allowance, uint256 needed) internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            IERC20Errors.ERC20InsufficientAllowance.selector, address(vault), allowance, needed
        );
    }

    // ================================================================ I6: only a born agent key

    function test_I6_registerAgent_acceptsCertificateFromAdmittedFleetHost() public view {
        assertEq(vault.agent(), agent);
        assertEq(vault.agentHost(), host);
        assertEq(vault.agentTemplateHash(), templateHash);
    }

    /// I6: a key "not born" in an admitted host → refused.
    function test_I6_registerAgent_refusesCertificateSignedByANonAdmittedKey() public {
        (, uint256 fakeHostPk) = makeAddrAndKey("laptop pretending to be a host");
        AgentVault.BirthCertificate memory cert = certificate(makeAddr("unborn key"));
        bytes memory sig = signCertificate(cert, fakeHostPk);
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: certificate not signed by an admitted fleet host"));
        vault.registerAgent(cert, sig);
    }

    function test_I6_registerAgent_refusesHostAdmittedForAnotherRole() public {
        (address gatewayKey, uint256 gatewayPk) = makeAddrAndKey("gateway machine key");
        admitC(gatewayKey, "inference", allowRole("inference", composeHash));
        AgentVault.BirthCertificate memory cert = certificate(makeAddr("other agent"));
        bytes memory sig = signCertificate(cert, gatewayPk);
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: certificate not signed by an admitted fleet host"));
        vault.registerAgent(cert, sig);
    }

    function test_I6_registerAgent_refusesExpiredHost() public {
        vm.warp(block.timestamp + 8 days); // the host's 8-day admission is over
        AgentVault.BirthCertificate memory cert = certificate(makeAddr("late agent"));
        bytes memory sig = signCertificate(cert, hostPk);
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: certificate not signed by an admitted fleet host"));
        vault.registerAgent(cert, sig);
    }

    /// I6: the certificate of another vault → refused.
    function test_I6_registerAgent_refusesCertificateCitingAnotherVault() public {
        AgentVault.BirthCertificate memory cert = certificate(makeAddr("agent of another vault"));
        cert.vault = makeAddr("another vault");
        bytes memory sig = signCertificate(cert, hostPk);
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: certificate cites another vault"));
        vault.registerAgent(cert, sig);
    }

    function test_I6_registerAgent_refusesCertificateForAnotherOwnerOrRules() public {
        AgentVault.BirthCertificate memory cert = certificate(makeAddr("agent"));
        cert.owner = makeAddr("someone else");
        bytes memory sig = signCertificate(cert, hostPk);
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: certificate cites another owner"));
        vault.registerAgent(cert, sig);

        cert = certificate(makeAddr("agent"));
        cert.rulesHash = keccak256("looser rules");
        sig = signCertificate(cert, hostPk);
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: certificate cites other rules"));
        vault.registerAgent(cert, sig);
    }

    function test_I6_registerAgent_refusesTamperedCertificate() public {
        AgentVault.BirthCertificate memory cert = certificate(makeAddr("real agent"));
        bytes memory sig = signCertificate(cert, hostPk);
        cert.agent = makeAddr("swapped agent");
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: certificate not signed by an admitted fleet host"));
        vault.registerAgent(cert, sig);
    }

    function test_I6_registerAgent_onlyOwner() public {
        AgentVault.BirthCertificate memory cert = certificate(makeAddr("agent"));
        bytes memory sig = signCertificate(cert, hostPk);
        vm.prank(host);
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.registerAgent(cert, sig);
    }

    /// I6: a key that was never registered cannot spend.
    function test_I6_unbornKeyCannotSpend() public {
        vm.startPrank(makeAddr("unborn key"));
        vm.expectRevert(bytes("AgentVault: only the registered agent"));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
        vm.expectRevert(bytes("AgentVault: only the registered agent"));
        vault.topUp(100_000);
        vm.expectRevert(bytes("AgentVault: only the registered agent"));
        vault.swap(100_000, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
        vm.stopPrank();
    }

    function test_I6_revokedHostStopsItsAgent() public {
        vm.prank(platform);
        registry.revoke(host);
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: agent host revoked or disallowed"));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
    }

    /// VAULT-3: the platform withdraws the fleet host's image (a build that leaks agent keys): its agents stop.
    function test_VAULT3_disallowedHostImageStopsItsAgent() public {
        bytes32 hostImage = registry.admissionOf(host, "fleet-host").imageId;
        vm.prank(platform);
        registry.disallowImage("fleet-host", hostImage);
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: agent host revoked or disallowed"));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
    }

    function test_VAULT3_disallowedHostSystemImageStopsItsAgent() public {
        vm.prank(platform);
        registry.disallowOs(osId);
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: agent host revoked or disallowed"));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
    }

    /// The host's 8 days running out does not stop the agents it certified (builder decision 14).
    function test_VAULT3_expiredHostAdmissionDoesNotStopItsAgent() public {
        // A vault that lasts longer than the host's 8 days.
        vm.startPrank(owner);
        vault.removeAgent();
        vault.setEndsAt(uint64(block.timestamp + 10 days), keccak256("ten days"));
        vm.stopPrank();
        AgentVault.BirthCertificate memory cert = certificate(agent);
        cert.rulesHash = keccak256("ten days");
        bytes memory sig = signCertificate(cert, hostPk);
        vm.prank(owner);
        vault.registerAgent(cert, sig);

        vm.warp(registry.admissionOf(host, "fleet-host").expiresAt + 1);
        assertFalse(registry.isAdmitted(host, "fleet-host"));
        assertTrue(registry.isAdmittedIgnoringExpiry(host, keccak256("fleet-host")));
        pay(100_000);
        assertEq(usdc.balanceOf(gateway), 100_000);
    }

    function test_removeAgent_thenItCannotSpend() public {
        vm.prank(owner);
        vault.removeAgent();
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: only the registered agent"));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
    }

    // ================================================================ I7: the five refusals, for each token

    function test_pay_movesMoneyStraightFromOwnerToRecipient() public {
        vm.expectEmit(address(vault));
        emit AgentVault.Paid(agent, address(usdc), gateway, 150_000, keccak256("x402 decision"));
        pay(150_000);
        assertEq(usdc.balanceOf(gateway), 150_000);
        assertEq(usdc.balanceOf(owner), 100e6 - 150_000);
        assertEq(usdc.balanceOf(address(vault)), 0, "no custody");
        assertEq(vault.spentInWindow(address(usdc)), 150_000);
    }

    function test_I7_dailyCap_usdc() public {
        for (uint256 i; i < 5; ++i) pay(USDC_PER_OP); // 5 × 0.20 = 1 USDC, the cap
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: over daily cap"));
        vault.pay(address(usdc), gateway, 1, bytes32(0));
    }

    function test_I7_dailyCap_saucerUsdc() public {
        for (uint256 i; i < 4; ++i) swapV2(SAUCER_PER_OP); // 4 × 0.50 = 2 USDC, the cap
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: over daily cap"));
        vault.swap(1, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }

    function test_I7_maxPerOp_usdc() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: over per-operation max"));
        vault.pay(address(usdc), gateway, USDC_PER_OP + 1, bytes32(0));
    }

    function test_I7_maxPerOp_saucerUsdc() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: over per-operation max"));
        vault.swap(SAUCER_PER_OP + 1, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }

    function test_I7_recipientNotAllowed_usdc() public {
        vm.startPrank(agent);
        vm.expectRevert(bytes("AgentVault: recipient not allowed"));
        vault.pay(address(usdc), makeAddr("attacker"), 100_000, bytes32(0));
        vm.expectRevert(bytes("AgentVault: recipient not allowed"));
        vault.pay(address(usdc), address(routerV2), 100_000, bytes32(0)); // a router is never paid directly
        vm.stopPrank();
    }

    function test_I7_recipientNotAllowed_saucerUsdc() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: recipient not allowed"));
        vault.pay(address(saucerUsdc), makeAddr("attacker"), 100_000, bytes32(0));

        vm.prank(owner);
        vault.setRouters(address(0), address(routerV1), keccak256("rules without V2"));
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: router not allowed"));
        vault.swap(100_000, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }

    function test_I7_endDate_usdc() public {
        vm.warp(vault.endsAt());
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: past end date"));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
    }

    function test_I7_endDate_saucerUsdc() public {
        vm.warp(vault.endsAt());
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: past end date"));
        vault.swap(100_000, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }

    function test_I7_paused_usdc() public {
        vm.prank(owner);
        vault.pause();
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: vault paused"));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
    }

    function test_I7_paused_saucerUsdc() public {
        vm.prank(owner);
        vault.pause();
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: vault paused"));
        vault.swap(100_000, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }

    function test_I7_killed_usdc() public {
        vm.prank(owner);
        vault.kill();
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: vault killed"));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
    }

    function test_I7_killed_saucerUsdc() public {
        vm.prank(owner);
        vault.kill();
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: vault killed"));
        vault.swap(100_000, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
    }

    function test_I7_capReachedOnOneTokenDoesNotBlockTheOther() public {
        for (uint256 i; i < 4; ++i) swapV2(SAUCER_PER_OP);
        assertEq(vault.remainingInWindow(address(saucerUsdc)), 0);
        pay(USDC_PER_OP);
        vm.prank(agent);
        vault.topUp(100_000);
        assertEq(vault.spentInWindow(address(usdc)), USDC_PER_OP + 100_000);
    }

    function test_I7_tokenNotInTheRules() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: token not in the rules"));
        vault.pay(address(whbar), gateway, 1, bytes32(0));
    }

    function test_zeroAmountRefused() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: zero amount"));
        vault.pay(address(usdc), gateway, 0, bytes32(0));
    }

    /// The demo gesture: the agent key signs "Spend 200 USDC now" without the host's local check, and the vault
    /// refuses it on chain (CONTRACT_REVERT_EXECUTED on HashScan, with this reason).
    function test_demo_spend200UsdcRefusedByTheVault() public {
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: over daily cap"));
        vault.swap(200e6, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
        assertEq(saucerUsdc.balanceOf(owner), 100e6, "nothing moved");
    }

    // ================================================================ the rolling 24 h window

    function test_window_spendCountsFor24To25Hours() public {
        for (uint256 i; i < 5; ++i) pay(USDC_PER_OP);
        vm.warp(block.timestamp + 24 hours - 1);
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: over daily cap"));
        vault.pay(address(usdc), gateway, 1, bytes32(0));
        vm.warp(block.timestamp + 1 hours + 1);
        pay(USDC_PER_OP);
        assertEq(vault.spentInWindow(address(usdc)), USDC_PER_OP);
    }

    /// Whatever the timing of the spends, what passes in any 24 h never exceeds the cap.
    function testFuzz_I7_rollingWindowNeverExceedsTheCap(uint256 seed) public {
        uint256 n = 24;
        uint256[] memory times = new uint256[](n);
        uint256[] memory amounts = new uint256[](n);
        uint256 accepted;
        for (uint256 i; i < n; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            vm.warp(block.timestamp + (r % 10 hours));
            uint256 amount = 1 + ((r >> 64) % USDC_PER_OP);
            vm.prank(agent);
            try vault.pay(address(usdc), gateway, amount, bytes32(0)) {
                times[accepted] = block.timestamp;
                amounts[accepted] = amount;
                ++accepted;
                uint256 inLast24h;
                for (uint256 j; j < accepted; ++j) {
                    if (times[j] + 24 hours > block.timestamp) inLast24h += amounts[j];
                }
                assertLe(inLast24h, USDC_DAILY, "more than the cap in 24 h");
            } catch {}
        }
    }

    // ================================================================ topUp

    function test_topUp_sendsToTheAgentWithinTheSubCap() public {
        vm.startPrank(agent);
        vault.topUp(200_000);
        vault.topUp(200_000);
        vm.expectRevert(bytes("AgentVault: over top-up cap"));
        vault.topUp(1);
        vm.stopPrank();
        assertEq(usdc.balanceOf(agent), TOPUP_DAILY);
        assertEq(vault.topUpSpentInWindow(), TOPUP_DAILY);
    }

    function test_topUp_countsInTheTokenDailyCap() public {
        for (uint256 i; i < 4; ++i) pay(USDC_PER_OP); // 0.80 of 1.00
        vm.prank(agent);
        vault.topUp(USDC_PER_OP); // 1.00
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: over daily cap"));
        vault.topUp(1);
    }

    // ================================================================ I8: the owner can always stop

    function test_I8_killWorksWithoutTheEnclaveOrTheRegistry() public {
        vm.mockCallRevert(address(registry), bytes(""), bytes("registry unreachable"));
        vm.prank(owner);
        vault.kill();
        assertTrue(vault.killed());
        assertTrue(vault.isStopped());
        vm.clearMockedCalls();
        vm.prank(agent);
        vm.expectRevert(bytes("AgentVault: vault killed"));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
    }

    function test_I8_allowancesAtZeroStopEveryTransferFrom() public {
        vm.startPrank(owner);
        usdc.approve(address(vault), 0);
        saucerUsdc.approve(address(vault), 0);
        vm.stopPrank();

        // The token itself refuses (on Hedera: AMOUNT_EXCEEDS_ALLOWANCE in the child record), not the vault rules.
        vm.startPrank(agent);
        vm.expectRevert(_allowanceError(0, 100_000));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
        vm.expectRevert(_allowanceError(0, 100_000));
        vault.topUp(100_000);
        vm.expectRevert(_allowanceError(0, 100_000));
        vault.swap(100_000, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
        vm.stopPrank();
        assertEq(usdc.balanceOf(owner), 100e6);
        assertEq(saucerUsdc.balanceOf(owner), 100e6);
    }

    function test_I8_allowanceSmallerThanTheCapStillBounds() public {
        vm.prank(owner);
        usdc.approve(address(vault), 250_000);
        pay(USDC_PER_OP);
        vm.prank(agent);
        vm.expectRevert(_allowanceError(50_000, USDC_PER_OP));
        vault.pay(address(usdc), gateway, USDC_PER_OP, bytes32(0));
        assertEq(usdc.balanceOf(gateway), USDC_PER_OP, "the allowance, not the cap, stopped the second payment");
    }

    // ================================================================ I17: the guardian can only pause

    function test_I17_guardianCanPause() public {
        vm.expectEmit(address(vault));
        emit AgentVault.PausedBy(sentinel);
        vm.prank(sentinel);
        vault.pause();
        assertTrue(vault.paused());
    }

    function test_I17_guardianCannotUnpause() public {
        vm.prank(sentinel);
        vault.pause();
        vm.prank(sentinel);
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.unpause();
        vm.prank(owner);
        vault.unpause();
        assertFalse(vault.paused());
    }

    function test_I17_guardianCannotKill() public {
        vm.prank(sentinel);
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.kill();
    }

    function test_I17_guardianCannotSpend() public {
        vm.startPrank(sentinel);
        vm.expectRevert(bytes("AgentVault: only the registered agent"));
        vault.pay(address(usdc), gateway, 100_000, bytes32(0));
        vm.expectRevert(bytes("AgentVault: only the registered agent"));
        vault.topUp(100_000);
        vm.expectRevert(bytes("AgentVault: only the registered agent"));
        vault.swap(100_000, 1, pathV2(address(saucerUsdc), address(whbar)), AgentVault.Venue.V2);
        vm.stopPrank();
    }

    function test_I17_guardianCannotChangeTheRules() public {
        vm.startPrank(sentinel);
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.setTokenLimit(address(usdc), 0, 0, keccak256("r"));
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.setRecipient(gateway, false, keccak256("r"));
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.setEndsAt(uint64(block.timestamp + 1), keccak256("r"));
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.setTopUp(address(usdc), 0, keccak256("r"));
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.setGuardian(sentinel, keccak256("r"));
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.setRouters(address(0), address(0), keccak256("r"));
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.removeAgent();
        vm.stopPrank();
    }

    function test_pause_refusedForStrangers() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(bytes("AgentVault: only the owner or the guardian can pause"));
        vault.pause();
    }

    // ================================================================ reads (ERC-8511 style)

    function test_policyOf_isTheRulesHashPublishedOnHcs() public view {
        assertEq(vault.policyOf(), rulesHash);
    }

    function test_isStopped_afterKillAndAfterEndDate() public {
        assertFalse(vault.isStopped());
        vm.prank(owner);
        vault.pause();
        assertFalse(vault.isStopped(), "a pause is not a stop");
        vm.warp(vault.endsAt());
        assertTrue(vault.isStopped());
    }

    function test_isStopped_afterKill() public {
        vm.prank(owner);
        vault.kill();
        assertTrue(vault.isStopped());
    }

    function test_reads_tokensAndRecipients() public view {
        AgentVault.TokenLimit[] memory list = vault.tokens();
        assertEq(list.length, 2);
        assertEq(list[1].token, address(saucerUsdc));
        assertEq(list[1].dailyCap, SAUCER_DAILY);
        address[] memory recipients = vault.allowedRecipients();
        assertEq(recipients.length, 1);
        assertEq(recipients[0], gateway);
    }

    // ================================================================ rule changes

    function test_rules_onlyStricterWhileAnAgentIsRegistered() public {
        string memory err = "AgentVault: rules can only get stricter while an agent is registered";
        bytes32 h = keccak256("new rules");
        uint64 end = vault.endsAt();
        vm.startPrank(owner);
        vm.expectRevert(bytes(err));
        vault.setTokenLimit(address(usdc), USDC_DAILY + 1, USDC_PER_OP, h);
        vm.expectRevert(bytes(err));
        vault.setTokenLimit(address(whbar), 1, 1, h);
        vm.expectRevert(bytes(err));
        vault.setRecipient(makeAddr("new recipient"), true, h);
        vm.expectRevert(bytes(err));
        vault.setEndsAt(end + 1, h);
        vm.expectRevert(bytes(err));
        vault.setTopUp(address(usdc), TOPUP_DAILY + 1, h);
        vm.expectRevert(bytes(err));
        vault.setRouters(makeAddr("new router"), address(routerV1), h);

        vault.setTokenLimit(address(usdc), 500_000, 100_000, h);
        vault.setRouters(address(routerV2), address(0), h); // dropping a venue is stricter
        vault.setEndsAt(end - 1 days, h);
        vault.setTopUp(address(usdc), 100_000, h);
        vm.stopPrank();
        assertEq(vault.policyOf(), h);
        (, uint120 dailyCap, uint120 maxPerOp) = vault.limitOf(address(usdc));
        assertEq(dailyCap, 500_000);
        assertEq(maxPerOp, 100_000);
    }

    function test_rules_looserOnlyWithoutAnAgent() public {
        vm.startPrank(owner);
        vault.removeAgent();
        vault.setTokenLimit(address(whbar), 1e8, 1e7, keccak256("sell rules"));
        vault.setRecipient(makeAddr("new recipient"), true, keccak256("r2"));
        vault.setEndsAt(vault.endsAt() + 7 days, keccak256("r3"));
        vm.stopPrank();
        assertEq(vault.tokens().length, 3);
        assertEq(vault.policyOf(), keccak256("r3"));
    }

    function test_rules_changeNeedsARulesHash() public {
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: zero rules hash"));
        vault.setGuardian(address(0), bytes32(0));
    }

    function test_unpause_refusedAfterKill() public {
        vm.startPrank(owner);
        vault.kill();
        vm.expectRevert(bytes("AgentVault: vault killed"));
        vault.unpause();
        vm.stopPrank();
    }

    // ================================================================ creation checks

    function test_constructor_refusesBadRules() public {
        AgentVault.Config memory cfg = defaultConfig();
        cfg.endsAt = uint64(block.timestamp);
        vm.expectRevert(bytes("AgentVault: end date in the past"));
        factory.createVault(cfg);

        cfg = defaultConfig();
        cfg.tokens[1].token = address(usdc);
        vm.expectRevert(bytes("AgentVault: token listed twice"));
        factory.createVault(cfg);

        cfg = defaultConfig();
        cfg.topUpToken = address(whbar);
        vm.expectRevert(bytes("AgentVault: top-up token not in the rules"));
        factory.createVault(cfg);

        cfg = defaultConfig();
        cfg.rulesHash = bytes32(0);
        vm.expectRevert(bytes("AgentVault: zero rules hash"));
        factory.createVault(cfg);
    }

    // ================================================================ token calls

    function test_tokenCalls_aTokenReturningFalseIsRefused() public {
        address bad = address(new BadToken());
        vm.prank(owner);
        vault.removeAgent();
        vm.prank(owner);
        vault.setTokenLimit(bad, 1e6, 1e6, keccak256("with bad token"));
        _registerWithCurrentRules();
        vm.prank(agent);
        vm.expectRevert(bytes("TokenCalls: token call did not return true"));
        vault.pay(bad, gateway, 1, bytes32(0));
    }

    function test_tokenCalls_anAddressWithoutCodeIsRefused() public {
        address noCode = makeAddr("not a token");
        vm.prank(owner);
        vault.removeAgent();
        vm.prank(owner);
        vault.setTokenLimit(noCode, 1e6, 1e6, keccak256("with no-code token"));
        _registerWithCurrentRules();
        vm.prank(agent);
        vm.expectRevert(bytes("TokenCalls: token call did not return true"));
        vault.pay(noCode, gateway, 1, bytes32(0));
    }

    // ================================================================ HTS association (Hedera only)

    /// The real HTS system contract at 0x167 exists only on Hedera and is never called here. A local stand-in
    /// placed at 0x167 checks that the vault sends the right call and accepts SUCCESS and ALREADY_ASSOCIATED.
    function test_associateTokens_withALocalStandInForHts() public {
        vm.etch(address(0x167), address(new HtsStandIn()).code);
        vm.prank(owner);
        vault.associateTokens();
        assertEq(HtsStandIn(address(0x167)).associations(address(vault)), 2);

        HtsStandIn(address(0x167)).setResponse(194); // TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT
        vm.prank(owner);
        vault.associate(address(usdc));

        HtsStandIn(address(0x167)).setResponse(15); // INVALID_ACCOUNT_ID
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: HTS association refused"));
        vault.associate(address(usdc));

        vm.prank(sentinel);
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.associateTokens();
    }

    function _registerWithCurrentRules() internal {
        AgentVault.BirthCertificate memory cert = certificate(agent);
        cert.rulesHash = vault.policyOf();
        bytes memory sig = signCertificate(cert, hostPk);
        vm.prank(owner);
        vault.registerAgent(cert, sig);
    }
}

/// @notice Returns `false` from transferFrom and approve.
contract BadToken {
    function transferFrom(address, address, uint256) external pure returns (bool) {
        return false;
    }

    function approve(address, uint256) external pure returns (bool) {
        return false;
    }

    function balanceOf(address) external pure returns (uint256) {
        return 0;
    }
}

/// @notice A local stand-in for Hedera's HTS system contract (`associateToken` only). Placed with `vm.etch`,
/// so it starts with empty storage: a zero override means SUCCESS (22).
contract HtsStandIn {
    int64 public responseOverride;
    mapping(address account => uint256) public associations;

    function setResponse(int64 value) external {
        responseOverride = value;
    }

    function associateToken(address account, address) external returns (int64) {
        require(msg.sender == account, "only the account itself");
        associations[account] += 1;
        return responseOverride == 0 ? int64(22) : responseOverride;
    }
}
