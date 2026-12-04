// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ReceiptVotes} from "../src/ReceiptVotes.sol";
import {SkillRegistry} from "../src/SkillRegistry.sol";
import {RegistryFixture} from "./utils/RegistryFixture.sol";

contract ReceiptVotesTest is RegistryFixture {
    ReceiptVotes internal votes;
    SkillRegistry internal skills;
    address internal skillMachine;
    uint256 internal skillMachinePk;
    address internal payer = makeAddr("payer");
    string internal constant ROLE = "skill:video-cut";

    function setUp() public override {
        super.setUp();
        (skillMachine, skillMachinePk) = makeAddrAndKey("video-cut machine key");
        votes = new ReceiptVotes(registry, ReceiptVotes(address(0)));

        // video-cut 1.0.0 is published, built from source and verified, then its machine is admitted.
        skills = new SkillRegistry(platform);
        address skillVerifier = makeAddr("skill verifier");
        vm.startPrank(platform);
        skills.setVerifier(skillVerifier);
        registry.setSkillRegistry(address(skills));
        vm.stopPrank();
        bytes32 imageId = registry.computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composeHash);
        vm.prank(makeAddr("creator"));
        skills.publish(SkillRegistry.Publication("video-cut", "1.0.0", keccak256("m"), keccak256("p"), imageId, 50_000, 8500, 1000, 500));
        vm.prank(skillVerifier);
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, keccak256("r"), imageId, keccak256("p"));
        allowRole(ROLE, composeHash);
        admitC(skillMachine, ROLE, imageId);
    }

    function _receipt(uint256 amount, bytes32 nonce) internal view returns (ReceiptVotes.Receipt memory r) {
        r.version = 1;
        r.role = ROLE;
        r.skillVersion = "1.0.0";
        r.payer = payer;
        r.amount = amount;
        r.payment = "0.0.5005-1796320800-123456789";
        r.requestHash = keccak256("request");
        r.responseHash = keccak256("response");
        r.timestamp = uint64(block.timestamp);
        r.nonce = nonce;
    }

    function _sign(ReceiptVotes.Receipt memory r, uint256 pk) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(pk, votes.receiptDigest(r));
        return abi.encodePacked(rr, s, v);
    }

    function test_vote_countsTheReceiptWithItsAmountAsWeight() public {
        ReceiptVotes.Receipt memory r = _receipt(50_000, "n1");
        bytes memory sig = _sign(r, skillMachinePk);
        bytes32 digest = votes.receiptDigest(r);
        vm.expectEmit(address(votes));
        emit ReceiptVotes.Voted(keccak256("video-cut"), payer, digest, "video-cut", "1.0.0", 5, 50_000);
        vm.prank(payer);
        bytes32 receiptHash = votes.vote(r, sig, 5);
        assertEq(receiptHash, digest);
        assertTrue(votes.used(digest));
        ReceiptVotes.Tally memory t = votes.tallyOf("video-cut");
        assertEq(t.votes, 1);
        assertEq(t.distinctPayers, 1);
        assertEq(t.totalWeight, 50_000);
        assertEq(votes.averageRatingX100("video-cut"), 500);
    }

    /// I10: the same receipt twice → refused.
    function test_I10_sameReceiptTwiceRefused() public {
        ReceiptVotes.Receipt memory r = _receipt(50_000, "n1");
        bytes memory sig = _sign(r, skillMachinePk);
        vm.startPrank(payer);
        votes.vote(r, sig, 4);
        vm.expectRevert(bytes("ReceiptVotes: receipt already used"));
        votes.vote(r, sig, 1);
        vm.stopPrank();
    }

    /// I10: another caller than the payer → refused.
    function test_I10_otherCallerRefused() public {
        ReceiptVotes.Receipt memory r = _receipt(50_000, "n1");
        bytes memory sig = _sign(r, skillMachinePk);
        vm.prank(makeAddr("not the payer"));
        vm.expectRevert(bytes("ReceiptVotes: only the payer votes"));
        votes.vote(r, sig, 5);
    }

    function test_vote_refusesReceiptSignedByAKeyNeverAdmitted() public {
        (, uint256 strangerPk) = makeAddrAndKey("never admitted");
        ReceiptVotes.Receipt memory r = _receipt(50_000, "n1");
        bytes memory sig = _sign(r, strangerPk);
        vm.prank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt not signed by an admitted machine"));
        votes.vote(r, sig, 5);
    }

    function test_vote_refusesReceiptOfARevokedMachine() public {
        ReceiptVotes.Receipt memory r = _receipt(50_000, "n1");
        bytes memory sig = _sign(r, skillMachinePk);
        vm.prank(platform);
        registry.revoke(skillMachine);
        vm.prank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt not signed by an admitted machine"));
        votes.vote(r, sig, 5);
    }

    function test_vote_acceptsReceiptOfAMachineAdmittedBefore() public {
        ReceiptVotes.Receipt memory r = _receipt(50_000, "n1");
        bytes memory sig = _sign(r, skillMachinePk);
        vm.warp(block.timestamp + 9 days); // the admission expired: the VM restarted with new keys
        assertFalse(registry.isAdmitted(skillMachine, ROLE));
        vm.prank(payer);
        votes.vote(r, sig, 3);
        assertEq(votes.tallyOf("video-cut").votes, 1);
    }

    function test_vote_refusesTamperedReceipt() public {
        ReceiptVotes.Receipt memory r = _receipt(50_000, "n1");
        bytes memory sig = _sign(r, skillMachinePk);
        r.amount = 50_000_000;
        vm.prank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt not signed by an admitted machine"));
        votes.vote(r, sig, 5);
    }

    function test_vote_refusesInferenceReceiptsAndBadInput() public {
        ReceiptVotes.Receipt memory r = _receipt(50_000, "n1");
        r.role = "inference";
        bytes memory sig = _sign(r, skillMachinePk);
        vm.startPrank(payer);
        vm.expectRevert(bytes("ReceiptVotes: not a skill receipt"));
        votes.vote(r, sig, 5);
        r = _receipt(50_000, "n1");
        sig = _sign(r, skillMachinePk);
        vm.expectRevert(bytes("ReceiptVotes: rating out of range"));
        votes.vote(r, sig, 6);
        vm.expectRevert(bytes("ReceiptVotes: rating out of range"));
        votes.vote(r, sig, 0);
        r.amount = 0;
        vm.expectRevert(bytes("ReceiptVotes: nothing paid"));
        votes.vote(r, sig, 5);
        r = _receipt(50_000, "n1");
        r.version = 2;
        vm.expectRevert(bytes("ReceiptVotes: unknown receipt version"));
        votes.vote(r, sig, 5);
        vm.stopPrank();
    }

    function test_tally_weightedAverageAndDistinctPayers() public {
        vm.startPrank(payer);
        ReceiptVotes.Receipt memory r1 = _receipt(10_000, "n1");
        votes.vote(r1, _sign(r1, skillMachinePk), 5);
        ReceiptVotes.Receipt memory r2 = _receipt(30_000, "n2");
        votes.vote(r2, _sign(r2, skillMachinePk), 1);
        vm.stopPrank();

        address payer2 = makeAddr("payer 2");
        ReceiptVotes.Receipt memory r3 = _receipt(60_000, "n3");
        r3.payer = payer2;
        bytes memory sig3 = _sign(r3, skillMachinePk);
        vm.prank(payer2);
        votes.vote(r3, sig3, 4);

        ReceiptVotes.Tally memory t = votes.tallyOf("video-cut");
        assertEq(t.votes, 3);
        assertEq(t.distinctPayers, 2);
        assertEq(t.totalWeight, 100_000);
        // (10 000 × 5 + 30 000 × 1 + 60 000 × 4) / 100 000 = 3.2
        assertEq(votes.averageRatingX100("video-cut"), 320);
    }

    // ---------------------------------------------------------------- REST-4: one vote per receipt, across deployments

    function test_REST4_aReceiptDoesNotVoteAgainInARedeployedContract() public {
        ReceiptVotes.Receipt memory r = _receipt(50_000, keccak256("n1"));
        bytes memory sig = _sign(r, skillMachinePk);
        vm.prank(payer);
        bytes32 receiptHash = votes.vote(r, sig, 5);

        ReceiptVotes next = new ReceiptVotes(registry, votes);
        votes.retire(next);
        vm.prank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt already used"));
        next.vote(r, sig, 5);
        ReceiptVotes third = new ReceiptVotes(registry, next);
        next.retire(third);
        assertTrue(third.isUsed(receiptHash), "used two deployments back");
        vm.prank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt already used"));
        third.vote(r, sig, 5);

        // A new receipt votes in the new deployment.
        ReceiptVotes.Receipt memory fresh = _receipt(50_000, keccak256("n2"));
        bytes memory freshSig = _sign(fresh, skillMachinePk);
        vm.prank(payer);
        third.vote(fresh, freshSig, 4);
        assertEq(third.tallyOf("video-cut").votes, 1);
    }

    function test_REST4_aPreviousThatCannotAnswerIsRefusedAtDeployment() public {
        vm.expectRevert();
        new ReceiptVotes(registry, ReceiptVotes(makeAddr("an account, not a contract")));
        // A contract without `isUsed` (here the registry itself).
        vm.expectRevert();
        new ReceiptVotes(registry, ReceiptVotes(address(registry)));
        // A previous one already retired to another deployment: this one could never open.
        ReceiptVotes newer = new ReceiptVotes(registry, votes);
        votes.retire(newer);
        vm.expectRevert(bytes("ReceiptVotes: the previous one is already retired"));
        new ReceiptVotes(registry, votes);
    }

    // ---------------------------------------------------------------- I10 across deployments: the old one retires

    event Retired(ReceiptVotes indexed successor);

    /// I10 (found by the invariant fuzzing, journal 2026-12-04-fuzzsol): a receipt that voted on the newest
    /// deployment cannot vote on an older one, because the older one is retired when the newer one replaces it.
    function test_I10_anOlderDeploymentRefusesAReceiptThatVotedOnANewerOne() public {
        ReceiptVotes newer = new ReceiptVotes(registry, votes);
        votes.retire(newer);
        ReceiptVotes.Receipt memory r = _receipt(50_000, keccak256("n1"));
        bytes memory sig = _sign(r, skillMachinePk);

        vm.startPrank(payer);
        newer.vote(r, sig, 5);
        vm.expectRevert(bytes("ReceiptVotes: retired, vote on the newest deployment"));
        votes.vote(r, sig, 1);
        vm.stopPrank();

        assertEq(newer.tallyOf("video-cut").votes, 1);
        assertEq(votes.tallyOf("video-cut").votes, 0, "the older deployment counted a receipt already used");
    }

    /// No vote is lost or counted twice in the move: what voted before the retirement stays counted where it
    /// voted and stays used for the successor; the reads of the retired deployment do not change.
    function test_I10_retirementKeepsTheVotesAndTheReads() public {
        ReceiptVotes.Receipt memory r = _receipt(50_000, keccak256("before"));
        bytes memory sig = _sign(r, skillMachinePk);
        vm.prank(payer);
        bytes32 h = votes.vote(r, sig, 4);
        ReceiptVotes.Tally memory before = votes.tallyOf("video-cut");
        uint256 averageBefore = votes.averageRatingX100("video-cut");

        ReceiptVotes newer = new ReceiptVotes(registry, votes);
        vm.expectEmit(true, false, false, false, address(votes));
        emit Retired(newer);
        votes.retire(newer);

        assertEq(address(votes.successor()), address(newer));
        assertEq(address(newer.successor()), address(0), "the newest is not retired");
        ReceiptVotes.Tally memory afterT = votes.tallyOf("video-cut");
        assertEq(afterT.votes, before.votes);
        assertEq(afterT.distinctPayers, before.distinctPayers);
        assertEq(afterT.totalWeight, before.totalWeight);
        assertEq(afterT.weightedRatingSum, before.weightedRatingSum);
        assertEq(votes.averageRatingX100("video-cut"), averageBefore);
        assertTrue(votes.used(h) && votes.isUsed(h) && votes.hasVoted(keccak256("video-cut"), payer));
        assertEq(votes.receiptDigest(r), h);

        // The receipt used before the move cannot vote again on the successor; a fresh one votes there.
        vm.startPrank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt already used"));
        newer.vote(r, sig, 4);
        vm.stopPrank();
        ReceiptVotes.Receipt memory fresh = _receipt(50_000, keccak256("after"));
        bytes memory freshSig = _sign(fresh, skillMachinePk);
        vm.prank(payer);
        newer.vote(fresh, freshSig, 2);
        assertEq(newer.tallyOf("video-cut").votes, 1);
    }

    /// No window in the move (review of 2026-12-04): the deploy and the retirement are two transactions, and in
    /// between the new deployment refuses every vote, so a receipt cannot vote on the new one and then on the old
    /// one that is still open. Exactly one deployment takes votes at any time.
    function test_I10_aNewDeploymentIsClosedUntilThePreviousIsRetiredToIt() public {
        ReceiptVotes newer = new ReceiptVotes(registry, votes);
        ReceiptVotes.Receipt memory r = _receipt(50_000, keccak256("in the window"));
        bytes memory sig = _sign(r, skillMachinePk);

        vm.startPrank(payer);
        vm.expectRevert(bytes("ReceiptVotes: not open until the previous one is retired to it"));
        newer.vote(r, sig, 5);
        // The old one is still the open one: the receipt votes there, once.
        votes.vote(r, sig, 1);
        vm.stopPrank();

        votes.retire(newer);
        vm.startPrank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt already used"));
        newer.vote(r, sig, 5);
        vm.expectRevert(bytes("ReceiptVotes: retired, vote on the newest deployment"));
        votes.vote(r, sig, 1);
        vm.stopPrank();
        assertEq(votes.tallyOf("video-cut").votes, 1);
        assertEq(newer.tallyOf("video-cut").votes, 0, "counted twice in the move");

        ReceiptVotes.Receipt memory fresh = _receipt(50_000, keccak256("after the move"));
        bytes memory freshSig = _sign(fresh, skillMachinePk);
        vm.prank(payer);
        newer.vote(fresh, freshSig, 3);
        assertEq(newer.tallyOf("video-cut").votes, 1);
    }

    function test_retire_onlyTheDeployer() public {
        ReceiptVotes newer = new ReceiptVotes(registry, votes);
        address[3] memory others = [payer, platform, address(newer)];
        for (uint256 i; i < others.length; ++i) {
            vm.prank(others[i]);
            vm.expectRevert(bytes("ReceiptVotes: only the deployer retires"));
            votes.retire(newer);
        }
        assertEq(votes.deployer(), address(this));
        assertEq(address(votes.successor()), address(0));
    }

    function test_retire_onlyOnce() public {
        ReceiptVotes newer = new ReceiptVotes(registry, votes);
        ReceiptVotes other = new ReceiptVotes(registry, votes);
        votes.retire(newer);
        vm.expectRevert(bytes("ReceiptVotes: already retired"));
        votes.retire(other);
        vm.expectRevert(bytes("ReceiptVotes: already retired"));
        votes.retire(newer);
        assertEq(address(votes.successor()), address(newer));
    }

    /// The successor must name this deployment as its `previous`: not a deployment that replaces another one, not
    /// a first deployment, not an account, not a contract without `previous`, not zero, not itself.
    function test_retire_onlyToASuccessorThatNamesThisOne() public {
        ReceiptVotes newer = new ReceiptVotes(registry, votes);
        ReceiptVotes first = new ReceiptVotes(registry, ReceiptVotes(address(0)));
        ReceiptVotes ofAnother = new ReceiptVotes(registry, newer);
        vm.expectRevert(bytes("ReceiptVotes: the successor does not replace this one"));
        votes.retire(first);
        vm.expectRevert(bytes("ReceiptVotes: the successor does not replace this one"));
        votes.retire(ofAnother);
        vm.expectRevert(bytes("ReceiptVotes: the successor does not replace this one"));
        votes.retire(votes);
        vm.expectRevert();
        votes.retire(ReceiptVotes(address(0)));
        vm.expectRevert();
        votes.retire(ReceiptVotes(makeAddr("an account, not a contract")));
        vm.expectRevert();
        votes.retire(ReceiptVotes(address(registry)));
        assertEq(address(votes.successor()), address(0));
    }

    /// Anyone can deploy a ReceiptVotes that names ours as `previous`; that gives them no way to retire ours, so
    /// the newest deployment keeps taking votes.
    function test_retire_aStrangersSuccessorCannotBlockTheNewest() public {
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        ReceiptVotes squatter = new ReceiptVotes(registry, votes);
        assertEq(squatter.deployer(), stranger);
        vm.prank(stranger);
        vm.expectRevert(bytes("ReceiptVotes: only the deployer retires"));
        votes.retire(squatter);

        ReceiptVotes.Receipt memory r = _receipt(50_000, keccak256("still open"));
        bytes memory sig = _sign(r, skillMachinePk);
        // The squatter never opens, so it cannot take the receipt either.
        vm.prank(payer);
        vm.expectRevert(bytes("ReceiptVotes: not open until the previous one is retired to it"));
        squatter.vote(r, sig, 5);
        vm.prank(payer);
        votes.vote(r, sig, 5);
        assertEq(votes.tallyOf("video-cut").votes, 1);
    }

    // ---------------------------------------------------------------- REST-5: a key votes only for its own role

    /// A machine admitted for skill:video-cut cannot sign a receipt that votes for another skill.
    function test_REST5_aSkillKeyCannotSignForAnotherSkill() public {
        ReceiptVotes.Receipt memory r = _receipt(50_000, keccak256("other skill"));
        r.role = "skill:other-skill";
        bytes memory sig = _sign(r, skillMachinePk);
        vm.prank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt not signed by an admitted machine"));
        votes.vote(r, sig, 5);
    }

    /// A machine admitted only for inference cannot sign a skill receipt.
    function test_REST5_anInferenceKeyCannotSignASkillReceipt() public {
        (address gateway, uint256 gatewayPk) = makeAddrAndKey("inference gateway key");
        allowRole("inference", composeHash);
        admitC(gateway, "inference", registry.computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composeHash));
        ReceiptVotes.Receipt memory r = _receipt(50_000, keccak256("from the gateway"));
        bytes memory sig = _sign(r, gatewayPk);
        vm.prank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt not signed by an admitted machine"));
        votes.vote(r, sig, 5);
    }
}
