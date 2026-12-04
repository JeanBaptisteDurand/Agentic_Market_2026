// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ReceiptVotes} from "../../src/ReceiptVotes.sol";
import {SkillRegistry} from "../../src/SkillRegistry.sol";
import {RegistryFixture} from "../utils/RegistryFixture.sol";

/// @notice KNOWN BUG of I10 found by the vote fuzzing, kept as a named test of the behaviour we want (journal
/// 2026-12-04-fuzzsol, Requests to the lead 1). A deployment knows the ones it replaces (`previous`), not the ones
/// that replace it: a receipt that voted on the newest deployment can still vote on an older one, whose own
/// `tallyOf` and `averageRatingX100` then count it. Skipped in CI until the lead decides (it fails today); run it
/// with `FUZZ_KNOWN_BUGS=true forge test --match-contract KnownBug`. Remove the skip with the fix.
contract ReceiptVotesKnownBugsTest is RegistryFixture {
    ReceiptVotes internal older;
    ReceiptVotes internal newer;
    address internal machine;
    uint256 internal machinePk;
    address internal payer = makeAddr("payer");
    string internal constant ROLE = "skill:video-cut";

    function setUp() public override {
        vm.skip(!vm.envOr("FUZZ_KNOWN_BUGS", false));
        super.setUp();
        (machine, machinePk) = makeAddrAndKey("video-cut machine key");
        SkillRegistry skills = new SkillRegistry(platform);
        address skillVerifier = makeAddr("skill verifier");
        vm.startPrank(platform);
        skills.setVerifier(skillVerifier);
        registry.setSkillRegistry(address(skills));
        vm.stopPrank();
        bytes32 imageId = registry.computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composeHash);
        vm.prank(makeAddr("creator"));
        skills.publish(
            SkillRegistry.Publication(
                "video-cut", "1.0.0", keccak256("m"), keccak256("p"), imageId, 50_000, 8500, 1000, 500
            )
        );
        vm.prank(skillVerifier);
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, keccak256("r"), imageId, keccak256("p"));
        allowRole(ROLE, composeHash);
        admitC(machine, ROLE, imageId);
        older = new ReceiptVotes(registry, ReceiptVotes(address(0)));
        newer = new ReceiptVotes(registry, older);
        // With the fix, the deployer retires `older` when it chains `newer` (today: no `retire`, nothing happens).
        (bool ok,) = address(older).call(abi.encodeWithSignature("retire(address)", newer));
        ok;
    }

    function test_KNOWN_BUG_I10_anOlderDeploymentRefusesAReceiptThatVotedOnANewerOne() public {
        ReceiptVotes.Receipt memory r;
        r.version = 1;
        r.role = ROLE;
        r.skillVersion = "1.0.0";
        r.payer = payer;
        r.amount = 50_000;
        r.payment = "0.0.5005-1796320800-123456789";
        r.requestHash = keccak256("request");
        r.responseHash = keccak256("response");
        r.timestamp = uint64(block.timestamp);
        r.nonce = keccak256("n1");
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(machinePk, newer.receiptDigest(r));
        bytes memory sig = abi.encodePacked(rr, s, v);

        vm.startPrank(payer);
        newer.vote(r, sig, 5);
        // I10: the receipt already voted (on `newer`), so the older deployment must refuse it. Today it accepts it.
        vm.expectRevert();
        older.vote(r, sig, 1);
        vm.stopPrank();

        assertEq(newer.tallyOf("video-cut").votes, 1);
        assertEq(older.tallyOf("video-cut").votes, 0, "the older deployment counted a receipt already used");
    }
}
