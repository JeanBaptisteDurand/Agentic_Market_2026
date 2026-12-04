// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {ReceiptVotes} from "../../src/ReceiptVotes.sol";
import {ReachDriver} from "./ReachDriver.sol";
import {VotesHandler} from "./VotesHandler.sol";

/// @notice The checks of the vote invariants, shared by the fuzzing suite and the reach test.
abstract contract VotesInvariantChecks is Test {
    VotesHandler internal handler;

    function _deployHandler() internal {
        handler = new VotesHandler();
        handler.setUp();
    }

    function _selectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](10);
        s[0] = VotesHandler.vote.selector;
        s[1] = VotesHandler.replay.selector;
        s[2] = VotesHandler.revokeMachine.selector;
        s[3] = VotesHandler.warp.selector;
        s[4] = VotesHandler.voteAgainOnAnOlderDeployment.selector;
        s[5] = VotesHandler.tryRetire.selector;
        s[6] = VotesHandler.deployNext.selector;
        s[7] = VotesHandler.retireToNext.selector;
        s[8] = VotesHandler.vote.selector;
        s[9] = VotesHandler.replay.selector;
    }

    function _noViolation(uint256 kind) internal view {
        assertEq(handler.violations(kind), 0, handler.firstViolation(kind));
    }

    /// A receipt votes at most once on a deployment, never again on a newer one, and every deployment knows every
    /// receipt that voted on it or on an earlier one (`isUsed`), the newest (even pending) included: what voted
    /// before a move stays used after it.
    function _check_I10_oncePerDeploymentAndNeverOnANewerOne() internal view {
        _noViolation(0);
        bytes32[] memory digests = handler.digests();
        uint256 n = handler.deployed();
        for (uint256 i; i < digests.length; ++i) {
            uint256 seen = handler.votedOn(digests[i]);
            for (uint256 d; d < n; ++d) {
                ReceiptVotes dep = handler.deploymentAt(d);
                assertEq(dep.used(digests[i]), seen & (1 << d) != 0, "used flag differs from the votes");
                assertEq(
                    dep.isUsed(digests[i]),
                    seen & ((2 << d) - 1) != 0,
                    "isUsed differs from the votes on this deployment and the earlier ones"
                );
            }
        }
    }

    /// A vote weighs exactly the receipt's amount; each tally is the sum of its own votes.
    function _check_I10_aVoteWeighsTheReceiptAmount() internal view {
        _noViolation(1);
        for (uint256 d; d < handler.deployed(); ++d) {
            ReceiptVotes.Tally memory t = handler.deploymentAt(d).tallyOf("video-cut");
            assertEq(t.votes, handler.gVotes(d), "votes");
            assertEq(t.totalWeight, handler.gWeight(d), "total weight");
            assertEq(t.weightedRatingSum, handler.gWeightedSum(d), "weighted rating sum");
            assertLe(t.distinctPayers, t.votes, "more payers than votes");
            assertLe(t.distinctPayers, 3, "more payers than exist");
        }
    }

    /// Only receipts signed by a machine that was admitted for this skill's role and is not revoked count, and
    /// only their payer votes, with a rating of 1 to 5 and a non-zero amount.
    function _check_I10_onlyAdmittedMachinesReceiptsCount() internal view {
        _noViolation(2);
        _noViolation(3);
    }

    /// I10 as the brief states it: a receipt votes at most once across all deployments, so it never votes on an
    /// older deployment after a newer one either (found broken by this suite, journal 2026-12-04-fuzzsol; holds
    /// since the older deployments are retired, journal 2026-12-04-retire), and only the open deployment takes
    /// votes: never a retired one, never a pending one in the window of a move.
    function _check_I10_aReceiptVotesAtMostOnceAcrossDeployments() internal view {
        _check_I10_oncePerDeploymentAndNeverOnANewerOne();
        _noViolation(4);
        _noViolation(6);
    }

    /// Only the deployer retires a deployment, once, to the one that names it as `previous`: each deployment before
    /// the open one is retired to the next, the open one and a pending one are not, whoever tries what; and the
    /// deployer's own move is never refused.
    function _check_I10_onlyTheDeployerRetiresOnceToItsSuccessor() internal view {
        _noViolation(5);
        uint256 n = handler.deployed();
        uint256 o = handler.open();
        assertTrue(o < n && n <= o + 2, "open and deployed out of step");
        for (uint256 d; d < n; ++d) {
            ReceiptVotes dep = handler.deploymentAt(d);
            address expected = d < o ? address(handler.deploymentAt(d + 1)) : address(0);
            assertEq(address(dep.successor()), expected, "a deployment's successor changed");
            assertEq(address(dep.previous()), d == 0 ? address(0) : address(handler.deploymentAt(d - 1)));
        }
    }

    function _checkAll() internal view {
        _check_I10_oncePerDeploymentAndNeverOnANewerOne();
        _check_I10_aReceiptVotesAtMostOnceAcrossDeployments();
        _check_I10_aVoteWeighsTheReceiptAmount();
        _check_I10_onlyAdmittedMachinesReceiptsCount();
        _check_I10_onlyTheDeployerRetiresOnceToItsSuccessor();
    }
}

/// @notice Stateful invariants of `ReceiptVotes` (I10) across three chained deployments, checked after every call
/// of a random sequence of `VotesHandler` actions.
contract ReceiptVotesInvariantTest is VotesInvariantChecks {
    function setUp() public {
        _deployHandler();
        targetSelector(FuzzSelector(address(handler), _selectors()));
        targetContract(address(handler));
    }

    function invariant_I10_oncePerDeploymentAndNeverOnANewerOne() public view {
        _check_I10_oncePerDeploymentAndNeverOnANewerOne();
    }

    function invariant_I10_aVoteWeighsTheReceiptAmount() public view {
        _check_I10_aVoteWeighsTheReceiptAmount();
    }

    function invariant_I10_onlyAdmittedMachinesReceiptsCount() public view {
        _check_I10_onlyAdmittedMachinesReceiptsCount();
    }

    function invariant_I10_aReceiptVotesAtMostOnceAcrossDeployments() public view {
        _check_I10_aReceiptVotesAtMostOnceAcrossDeployments();
    }

    function invariant_I10_onlyTheDeployerRetiresOnceToItsSuccessor() public view {
        _check_I10_onlyTheDeployerRetiresOnceToItsSuccessor();
    }
}

/// @notice The votes handler under a fixed pseudo-random sequence (24 runs of 60 calls, every invariant checked
/// after every call): votes are counted, replays and malleated signatures are tried and refused.
contract ReceiptVotesHandlerReachTest is VotesInvariantChecks, ReachDriver {
    function setUp() public {
        _deployHandler();
    }

    function checkAllNow() external view override {
        _checkAll();
    }

    function _boolArgs(bytes4) internal pure override returns (uint256) {
        return 0;
    }

    function _reachedThisRun() internal view override returns (uint256[] memory r) {
        r = new uint256[](8);
        r[0] = handler.reachedVotes();
        r[1] = handler.reachedRevocations();
        r[2] = handler.backwardTried();
        r[3] = handler.backwardVotes();
        r[4] = handler.retireTried();
        r[5] = handler.moves();
        r[6] = handler.closedTried();
        r[7] = handler.carriedTried();
    }

    function test_theHandlerReachesVotesReplaysAndRevocations() public {
        bytes4[] memory selectors = _selectors();
        Outcome memory out = _drive(address(handler), selectors, 24, 60, "votes reach");
        string[] memory names = new string[](8);
        names[0] = "vote";
        names[1] = "replay";
        names[2] = "revokeMachine";
        names[3] = "warp";
        names[4] = "voteAgainOnAnOlderDeployment";
        names[5] = "tryRetire";
        names[6] = "deployNext";
        names[7] = "retireToNext";
        _print(selectors, names, out);
        uint256[] memory r = out.reached;
        console.log("reached: votes, revocations", r[0], r[1]);
        console.log("receipts voted on an older deployment after a newer one: tried, accepted", r[2], r[3]);
        console.log("retirements tried that must be refused", r[4]);
        console.log("moves done, votes tried on a retired or pending deployment", r[5], r[6]);
        console.log("receipts that voted before a move tried on the open deployment after it", r[7]);
        // Thresholds at about half of what was measured with `retire` (61 votes, 19 revocations, 100 backward votes
        // tried, 186 retirements tried; journal 2026-12-04-retire).
        assertGe(r[0], 30, "votes counted");
        assertGe(r[1], 3, "machine revocations");
        // The state that broke I10 before `retire` is still tried; the invariants check that it is refused.
        assertGe(r[2], 10, "receipts voted again on an older deployment after a newer one (tried)");
        assertGe(r[4], 90, "retirements tried by others, twice or to a wrong successor");
        // The move itself (review of 2026-12-04): deployments open one after the other during the run, the closed
        // ones are tried, and receipts that voted before a move are tried after it.
        assertGe(r[5], 15, "moves done");
        assertGe(r[6], 30, "votes tried on a retired or pending deployment");
        assertGe(r[7], 10, "receipts that voted before a move tried after it");
        assertGt(out.refused[1] + out.refused[9], 100, "replays tried");
    }
}
