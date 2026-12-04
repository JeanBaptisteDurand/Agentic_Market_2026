// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AgentVault} from "../../src/AgentVault.sol";
import {TransferLog} from "./RecordingHtsToken.sol";
import {ReachDriver} from "./ReachDriver.sol";
import {VaultHandler} from "./VaultHandler.sol";

/// @notice The checks of the vault invariants, shared by the fuzzing suite and the reach test.
abstract contract VaultInvariantChecks is Test {
    VaultHandler internal handler;
    AgentVault internal vault;

    function _deployHandler() internal {
        handler = new VaultHandler();
        handler.setUp();
        vault = AgentVault(handler.vaultAddress());
    }

    /// @dev The handler's actions, the money-moving ones twice (drawn twice as often).
    function _selectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](38);
        s[0] = VaultHandler.agentPay.selector;
        s[1] = VaultHandler.agentTopUp.selector;
        s[2] = VaultHandler.agentSwap.selector;
        s[3] = VaultHandler.agentRequestLarge.selector;
        s[4] = VaultHandler.agentRequestLargeSwap.selector;
        s[5] = VaultHandler.agentExecuteRequest.selector;
        s[6] = VaultHandler.agentLargeFlow.selector;
        s[7] = VaultHandler.ownerApprove.selector;
        s[8] = VaultHandler.ownerSetSoftLimit.selector;
        s[9] = VaultHandler.ownerRegisterAgent.selector;
        s[10] = VaultHandler.ownerRemoveAgent.selector;
        s[11] = VaultHandler.ownerPause.selector;
        s[12] = VaultHandler.guardianPause.selector;
        s[13] = VaultHandler.ownerUnpause.selector;
        s[14] = VaultHandler.ownerKill.selector;
        s[15] = VaultHandler.ownerSetGuardian.selector;
        s[16] = VaultHandler.ownerSetTokenLimit.selector;
        s[17] = VaultHandler.ownerLowersCaps.selector;
        s[18] = VaultHandler.ownerSetTopUp.selector;
        s[19] = VaultHandler.ownerSetRecipient.selector;
        s[20] = VaultHandler.ownerSetRouters.selector;
        s[21] = VaultHandler.ownerSetSwapRoute.selector;
        s[22] = VaultHandler.ownerSetEndsAt.selector;
        s[23] = VaultHandler.ownerSetsAllowance.selector;
        s[24] = VaultHandler.associateCalls.selector;
        s[25] = VaultHandler.warp.selector;
        s[26] = VaultHandler.platformRevokesHostB.selector;
        s[27] = VaultHandler.intruderCalls.selector;
        s[28] = VaultHandler.ownerRelaunch.selector;
        s[29] = VaultHandler.agentReplacedRequestFlow.selector;
        s[30] = VaultHandler.hostBRenews.selector;
        s[31] = VaultHandler.routerMisbehaves.selector;
        s[32] = VaultHandler.agentPay.selector;
        s[33] = VaultHandler.agentSwap.selector;
        s[34] = VaultHandler.agentTopUp.selector;
        s[35] = VaultHandler.agentLargeFlow.selector;
        s[36] = VaultHandler.intruderCalls.selector;
        s[37] = VaultHandler.ownerRelaunch.selector;
    }

    function _noViolation(uint256 kind) internal view {
        assertEq(handler.violations(kind), 0, handler.firstViolation());
    }

    /// I7: for every spend, what was spent of its token in the 24 h before it (itself included) is within the
    /// daily cap in force when it ran. Read from the tokens' transfer log, not from the handler's intentions.
    function _checkDailyCap() internal view {
        VaultHandler.Spend[] memory spends = handler.spends();
        for (uint256 i; i < spends.length; ++i) {
            uint256 total;
            for (uint256 j; j <= i; ++j) {
                if (spends[j].token == spends[i].token && spends[j].at + 1 days > spends[i].at) {
                    total += spends[j].amount;
                }
            }
            assertLe(total, spends[i].cap, "spent over the daily cap in a rolling 24 h window");
        }
        _noViolation(0);
    }

    function _checkMaxPerOp() internal view {
        VaultHandler.Spend[] memory spends = handler.spends();
        for (uint256 i; i < spends.length; ++i) {
            assertLe(spends[i].amount, spends[i].maxPerOp, "one operation over the per-operation maximum");
        }
        _noViolation(1);
        _noViolation(13); // the top-up sub-cap
    }

    function _checkKill() internal view {
        _noViolation(4);
        (, bool killed,,,) = handler.ghostState();
        assertEq(vault.killed(), killed, "kill state differs from the owner's calls");
        if (!killed) return;
        assertTrue(vault.isStopped(), "a killed vault does not say it is stopped");
        TransferLog log = handler.transferLog();
        address owner = handler.ownerAddress();
        for (uint256 i = handler.killedAtLogLength(); i < log.length(); ++i) {
            assertTrue(log.at(i).from != owner && log.at(i).from != address(vault), "money moved after kill");
        }
    }

    function _checkApprovals() internal view {
        _noViolation(8);
        uint256[] memory ids = handler.requestIds();
        uint256 executed;
        for (uint256 i; i < ids.length; ++i) {
            AgentVault.LargeRequest memory r = vault.requestOf(ids[i]);
            if (r.executed) {
                ++executed;
                assertTrue(handler.ghostRequestUsed(ids[i]), "the vault used a request the model did not");
            }
        }
        assertEq(executed, handler.gLargeExecuted(), "large spends and used approvals differ");
    }

    function _checkNoCustody() internal view {
        _noViolation(9);
        address[3] memory tokens = handler.tokenList();
        address[6] memory others = handler.recipientPool();
        for (uint256 i; i < tokens.length; ++i) {
            assertEq(IERC20(tokens[i]).balanceOf(address(vault)), 0, "the vault holds tokens");
            for (uint256 j; j < others.length; ++j) {
                assertEq(IERC20(tokens[i]).allowance(address(vault), others[j]), 0, "the vault left an allowance");
            }
        }
    }

    function _checkAgent() internal view {
        _noViolation(7);
        _noViolation(10);
        _noViolation(12);
        _noViolation(14);
        assertEq(vault.agent(), handler.ghostAgent(), "agent differs from the owner's registrations");
    }

    function _checkRulesMatch() internal view {
        (bool paused, bool killed, uint64 endsAt, address guardian, bytes32 rules) = handler.ghostState();
        assertEq(vault.paused(), paused, "paused");
        assertEq(vault.killed(), killed, "killed");
        assertEq(vault.endsAt(), endsAt, "endsAt");
        assertEq(vault.guardian(), guardian, "guardian");
        assertEq(vault.rulesHash(), rules, "rulesHash");
        address[3] memory tokens = handler.tokenList();
        for (uint256 i; i < tokens.length; ++i) {
            (bool listed, uint120 cap, uint120 max, uint120 soft) = handler.ghostLimit(tokens[i]);
            (bool vListed, uint120 vCap, uint120 vMax) = vault.limitOf(tokens[i]);
            assertEq(vListed, listed, "listed");
            assertEq(vCap, cap, "dailyCap");
            assertEq(vMax, max, "maxPerOp");
            assertEq(vault.softLimitOf(tokens[i]), soft, "softLimit");
        }
        (address topUpToken, uint120 topUpCap) = handler.ghostTopUp();
        assertEq(vault.topUpToken(), topUpToken, "topUpToken");
        assertEq(vault.topUpDailyCap(), topUpCap, "topUpDailyCap");
        (address v2, address v1, uint256 routeCount) = handler.ghostRouters();
        assertEq(vault.routerV2(), v2, "routerV2");
        assertEq(vault.routerV1(), v1, "routerV1");
        assertEq(vault.swapRoutes().length, routeCount, "number of swap routes");
        for (uint8 p; p < 6; ++p) {
            (bool allowed, uint256 minRate) = handler.ghostRoute(p);
            (AgentVault.Venue venue, bytes memory path) = handler.pathAt(p);
            (bool vAllowed, uint256 vMinRate) = vault.swapRouteOf(venue, path);
            assertEq(vAllowed, allowed, "route allowed");
            if (allowed) assertEq(vMinRate, minRate, "route minimum rate");
        }
        address[6] memory pool = handler.recipientPool();
        for (uint256 i; i < pool.length; ++i) {
            assertEq(vault.isAllowedRecipient(pool[i]), handler.ghostRecipient(pool[i]), "recipient");
        }
    }

    function _checkAll() internal view {
        _checkDailyCap();
        _checkMaxPerOp();
        _noViolation(2);
        _noViolation(3);
        _checkKill();
        _noViolation(5);
        _noViolation(6);
        _checkAgent();
        _checkApprovals();
        _checkNoCustody();
        _noViolation(11);
        _checkRulesMatch();
    }
}

/// @notice Stateful invariants of `AgentVault` (I6, I7, I8, I17, I18 and "no custody"), checked after every call
/// of a random sequence of `VaultHandler` actions. Runs and depth: `foundry.toml` (`[invariant]` for CI,
/// `FOUNDRY_PROFILE=deep` for the long run reported in the journal).
contract AgentVaultInvariantTest is VaultInvariantChecks {
    function setUp() public {
        _deployHandler();
        targetSelector(FuzzSelector(address(handler), _selectors()));
        targetContract(address(handler));
    }

    /// I7: never over a token's daily cap in any rolling 24 h.
    function invariant_I7_neverOverTheDailyCapInAnyRolling24h() public view {
        _checkDailyCap();
    }

    /// I7: no single operation above the token's maximum per operation, nor the top-up sub-cap.
    function invariant_I7_noOperationOverItsMaximum() public view {
        _checkMaxPerOp();
    }

    /// I7: paid only to allowed recipients (never a router), swapped only on an allowed route with a non-zero
    /// minimum at or above the route's rate, the output to the owner, the input only to the venue's router.
    function invariant_I7_onlyAllowedRecipientsAndRoutes() public view {
        _noViolation(2);
        _noViolation(3);
    }

    /// I8: after `kill`, nothing ever moves again, and the vault stays killed.
    function invariant_I8_nothingSpentAfterKill() public view {
        _checkKill();
    }

    /// I8: the owner can always pause, kill and lower caps (a refusal of any of them is counted).
    function invariant_I8_theOwnerCanAlwaysStopAndLowerCaps() public view {
        _noViolation(6);
    }

    /// I17: the guardian can pause and do nothing else.
    function invariant_I17_theGuardianOnlyPauses() public view {
        _noViolation(5);
    }

    /// I6 and I7: only the current agent spends, only while the vault is active and its host still admitted;
    /// an agent is registered only with a valid certificate from an admitted host; nobody else moves money.
    function invariant_I6_onlyTheCurrentAgentSpends() public view {
        _checkAgent();
    }

    /// I18: an approved large request is used at most once, for its exact terms, by the agent that asked,
    /// before its approval expires; and only a fresh, latest, current-agent request can be approved.
    function invariant_I18_anApprovalIsUsedOnceForItsExactTerms() public view {
        _checkApprovals();
    }

    /// No custody: after every call the vault holds none of the tokens and leaves no allowance behind.
    function invariant_noCustody() public view {
        _checkNoCustody();
    }

    /// While an agent is registered, the rules only get stricter.
    function invariant_rulesOnlyGetStricterWhileAnAgentIsRegistered() public view {
        _noViolation(11);
    }

    /// The vault's rules are exactly what the owner's successful calls set (so the model reads the right rules).
    function invariant_theVaultReportsTheRulesTheOwnerSet() public view {
        _checkRulesMatch();
    }
}

/// @notice The same handler driven by a fixed pseudo-random sequence (32 runs of 60 calls, every invariant
/// checked after every call), to prove the handler reaches the states that matter: an invariant that holds
/// because nothing ever happened proves nothing. Prints the successes and refusals of each action with `-vv`.
contract AgentVaultHandlerReachTest is VaultInvariantChecks, ReachDriver {
    function setUp() public {
        _deployHandler();
    }

    function checkAllNow() external view override {
        _checkAll();
    }

    function _boolArgs(bytes4 selector) internal pure override returns (uint256) {
        if (selector == VaultHandler.ownerSetRecipient.selector || selector == VaultHandler.ownerSetSwapRoute.selector)
        {
            return 1 << 1;
        }
        return 0;
    }

    function _reachedThisRun() internal view override returns (uint256[] memory r) {
        r = new uint256[](11);
        r[0] = handler.reachedPays();
        r[1] = handler.reachedTopUps();
        r[2] = handler.reachedSwaps();
        r[3] = handler.reachedLarge();
        r[4] = handler.reachedApprovals();
        r[5] = handler.reachedPauses();
        r[6] = handler.reachedKills();
        r[7] = handler.reachedRegistrations();
        r[8] = handler.reachedReplacedApprovalsTried();
        r[9] = handler.reachedExpiredHostCertificatesTried();
        r[10] = handler.reachedSwapsWithAShortRouter();
    }

    function test_theHandlerReachesSpendsSwapsApprovalsPausesAndKills() public {
        bytes4[] memory selectors = _selectors();
        Outcome memory out = _drive(address(handler), selectors, 32, 60, "vault reach");
        string[] memory names = new string[](32);
        names[0] = "agentPay";
        names[1] = "agentTopUp";
        names[2] = "agentSwap";
        names[3] = "agentRequestLarge";
        names[4] = "agentRequestLargeSwap";
        names[5] = "agentExecuteRequest";
        names[6] = "agentLargeFlow";
        names[7] = "ownerApprove";
        names[8] = "ownerSetSoftLimit";
        names[9] = "ownerRegisterAgent";
        names[10] = "ownerRemoveAgent";
        names[11] = "ownerPause";
        names[12] = "guardianPause";
        names[13] = "ownerUnpause";
        names[14] = "ownerKill";
        names[15] = "ownerSetGuardian";
        names[16] = "ownerSetTokenLimit";
        names[17] = "ownerLowersCaps";
        names[18] = "ownerSetTopUp";
        names[19] = "ownerSetRecipient";
        names[20] = "ownerSetRouters";
        names[21] = "ownerSetSwapRoute";
        names[22] = "ownerSetEndsAt";
        names[23] = "ownerSetsAllowance";
        names[24] = "associateCalls";
        names[25] = "warp";
        names[26] = "platformRevokesHostB";
        names[27] = "intruderCalls";
        names[28] = "ownerRelaunch";
        names[29] = "agentReplacedRequestFlow";
        names[30] = "hostBRenews";
        names[31] = "routerMisbehaves";
        _print(selectors, names, out);
        uint256[] memory r = out.reached;
        console.log("reached: pays, top-ups, swaps", r[0], r[1], r[2]);
        console.log("reached: large spends, approvals, pauses", r[3], r[4], r[5]);
        console.log("reached: kills, registrations", r[6], r[7]);
        console.log("tried: approvals of a replaced request, certificates of an expired host, swaps on a short router");
        console.log(r[8], r[9], r[10]);

        // Each kind of state is reached many times (measured on 4/12, see the journal); the thresholds keep half
        // of it as a margin.
        assertGe(r[0], 10, "pays");
        assertGe(r[1], 25, "top-ups");
        assertGe(r[2], 10, "swaps");
        assertGe(r[3], 5, "large spends with an approval");
        assertGe(r[4], 5, "approvals");
        assertGe(r[5], 12, "pauses");
        assertGe(r[6], 4, "kills");
        assertGe(r[7], 35, "registrations");
        // The states added after the review (measured 13, 4 and 16): tried whatever the vault answers.
        assertGe(r[8], 6, "approvals of a request replaced by a newer one, tried");
        assertGe(r[9], 2, "birth certificates signed by a host whose admission ran out, tried");
        assertGe(r[10], 8, "swaps while the router takes less than its allowance, tried");
        // Intruders tried often (each success would be a violation, checked after every call).
        assertGt(out.refused[27] + out.refused[36], 50, "intruder calls tried");
    }
}
