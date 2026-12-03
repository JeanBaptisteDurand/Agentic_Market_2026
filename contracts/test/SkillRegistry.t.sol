// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {SkillRegistry} from "../src/SkillRegistry.sol";

contract SkillRegistryTest is Test {
    SkillRegistry internal skills;
    address internal platform = makeAddr("platform");
    address internal verifier = makeAddr("skill verifier");
    address internal creator = makeAddr("creator");

    bytes32 internal imageId = keccak256("image built from source");
    bytes32 internal packageHash = keccak256("package");
    bytes32 internal report = keccak256("verification report");

    function setUp() public {
        skills = new SkillRegistry(platform);
        vm.prank(platform);
        skills.setVerifier(verifier);
    }

    function _pub(string memory id, string memory version) internal view returns (SkillRegistry.Publication memory) {
        return SkillRegistry.Publication(id, version, keccak256("manifest"), packageHash, imageId, 50_000, 8500, 1000, 500);
    }

    function _publish(string memory id, string memory version) internal {
        vm.prank(creator);
        skills.publish(_pub(id, version));
    }

    function test_publish_createsPendingEntry() public {
        vm.expectEmit(address(skills));
        emit SkillRegistry.SkillPublished(keccak256("video-cut"), creator, _pub("video-cut", "1.0.0"));
        _publish("video-cut", "1.0.0");
        SkillRegistry.Skill memory s = skills.get("video-cut", "1.0.0");
        assertEq(uint8(s.status), uint8(SkillRegistry.Status.Pending));
        assertEq(s.creator, creator);
        assertEq(s.imageId, imageId);
        assertEq(s.price, 50_000);
        assertEq(s.creatorBps, 8500);
        assertEq(skills.creatorOf(keccak256("video-cut")), creator);
    }

    function test_publish_refusesSameVersionTwice() public {
        _publish("video-cut", "1.0.0");
        vm.prank(creator);
        vm.expectRevert(bytes("SkillRegistry: version already published"));
        skills.publish(_pub("video-cut", "1.0.0"));
    }

    function test_publish_refusesAnotherCreatorOnSameId() public {
        _publish("video-cut", "1.0.0");
        vm.prank(makeAddr("squatter"));
        vm.expectRevert(bytes("SkillRegistry: id belongs to another creator"));
        skills.publish(_pub("video-cut", "1.0.1"));
    }

    function test_publish_refusesBadSplit() public {
        SkillRegistry.Publication memory p = _pub("video-cut", "1.0.0");
        p.platformBps = 501;
        vm.prank(creator);
        vm.expectRevert(bytes("SkillRegistry: split must total 10000"));
        skills.publish(p);
    }

    function test_publish_refusesBadIdOrVersion() public {
        vm.startPrank(creator);
        vm.expectRevert(bytes("SkillRegistry: bad id"));
        skills.publish(_pub("Video Cut", "1.0.0"));
        vm.expectRevert(bytes("SkillRegistry: bad id"));
        skills.publish(_pub("", "1.0.0"));
        vm.expectRevert(bytes("SkillRegistry: bad id"));
        skills.publish(_pub("skill:video-cut", "1.0.0"));
        vm.expectRevert(bytes("SkillRegistry: bad version"));
        skills.publish(_pub("video-cut", "1.0.0 beta"));
        vm.stopPrank();
    }

    function test_setStatus_verifiedWithMatchingFingerprints() public {
        _publish("video-cut", "1.0.0");
        vm.expectEmit(address(skills));
        emit SkillRegistry.SkillStatusChanged(
            keccak256("video-cut"), "video-cut", "1.0.0", SkillRegistry.Status.Verified, report, imageId
        );
        vm.prank(verifier);
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, report, imageId, packageHash);
        SkillRegistry.Skill memory s = skills.get("video-cut", "1.0.0");
        assertEq(uint8(s.status), uint8(SkillRegistry.Status.Verified));
        assertEq(s.reportHash, report);
        assertEq(s.measuredImageId, imageId);
        assertTrue(skills.isApprovedImage("video-cut", imageId));
    }

    /// I13: a published imageId different from the measured one → `verified` refused.
    function test_I13_setStatus_verifiedRefusedWhenMeasuredImageDiffers() public {
        _publish("video-cut", "1.0.0");
        vm.prank(verifier);
        vm.expectRevert(bytes("SkillRegistry: measured fingerprints differ from the published ones"));
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, report, keccak256("other image"), packageHash);
    }

    /// I13: the same for `flagged`.
    function test_I13_setStatus_flaggedRefusedWhenMeasuredImageDiffers() public {
        _publish("trapped-demo", "1.0.0");
        vm.prank(verifier);
        vm.expectRevert(bytes("SkillRegistry: measured fingerprints differ from the published ones"));
        skills.setStatus("trapped-demo", "1.0.0", SkillRegistry.Status.Flagged, report, keccak256("other image"), packageHash);
    }

    function test_I13_setStatus_refusedWhenMeasuredPackageDiffers() public {
        _publish("video-cut", "1.0.0");
        vm.prank(verifier);
        vm.expectRevert(bytes("SkillRegistry: measured fingerprints differ from the published ones"));
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, report, imageId, keccak256("other package"));
    }

    function test_setStatus_flaggedIsAdmittedOnPurpose() public {
        _publish("trapped-demo", "1.0.0");
        vm.prank(verifier);
        skills.setStatus("trapped-demo", "1.0.0", SkillRegistry.Status.Flagged, report, imageId, packageHash);
        assertTrue(skills.isApprovedImage("trapped-demo", imageId));
    }

    function test_setStatus_rejectedKeepsTheMeasuredFingerprints() public {
        _publish("video-cut", "1.0.0");
        vm.prank(verifier);
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Rejected, report, keccak256("other image"), packageHash);
        SkillRegistry.Skill memory s = skills.get("video-cut", "1.0.0");
        assertEq(uint8(s.status), uint8(SkillRegistry.Status.Rejected));
        assertEq(s.measuredImageId, keccak256("other image"));
        assertFalse(skills.isApprovedImage("video-cut", imageId));
    }

    function test_setStatus_refusesOtherCallers() public {
        _publish("video-cut", "1.0.0");
        vm.prank(creator);
        vm.expectRevert(bytes("SkillRegistry: only the verifier"));
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, report, imageId, packageHash);
        vm.prank(platform);
        vm.expectRevert(bytes("SkillRegistry: only the verifier"));
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, report, imageId, packageHash);
        vm.prank(verifier);
        vm.expectRevert(bytes("SkillRegistry: only the platform revokes"));
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Revoked, report, imageId, packageHash);
    }

    function test_setStatus_refusesPendingAndUnknownVersion() public {
        _publish("video-cut", "1.0.0");
        vm.startPrank(verifier);
        vm.expectRevert(bytes("SkillRegistry: bad status"));
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Pending, report, imageId, packageHash);
        vm.expectRevert(bytes("SkillRegistry: unknown version"));
        skills.setStatus("video-cut", "9.9.9", SkillRegistry.Status.Verified, report, imageId, packageHash);
        vm.stopPrank();
    }

    function test_revoke_byPlatformIsFinal() public {
        _publish("video-cut", "1.0.0");
        vm.prank(verifier);
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, report, imageId, packageHash);
        vm.prank(platform);
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Revoked, keccak256("why"), bytes32(0), bytes32(0));
        assertFalse(skills.isApprovedImage("video-cut", imageId));
        assertEq(uint8(skills.get("video-cut", "1.0.0").status), uint8(SkillRegistry.Status.Revoked));
        vm.prank(verifier);
        vm.expectRevert(bytes("SkillRegistry: version revoked"));
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, report, imageId, packageHash);
    }

    function test_isApprovedImage_countsVersionsSharingAnImage() public {
        _publish("video-cut", "1.0.0");
        _publish("video-cut", "1.0.1");
        vm.startPrank(verifier);
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, report, imageId, packageHash);
        skills.setStatus("video-cut", "1.0.1", SkillRegistry.Status.Flagged, report, imageId, packageHash);
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Rejected, report, imageId, packageHash);
        vm.stopPrank();
        assertTrue(skills.isApprovedImage("video-cut", imageId), "1.0.1 still approves it");
        vm.prank(platform);
        skills.setStatus("video-cut", "1.0.1", SkillRegistry.Status.Revoked, report, bytes32(0), bytes32(0));
        assertFalse(skills.isApprovedImage("video-cut", imageId));
        assertFalse(skills.isApprovedImage("other-skill", imageId));
    }

    function test_latest_returnsTheLastPublishedVersion() public {
        (string memory none,) = skills.latest("video-cut");
        assertEq(none, "");
        _publish("video-cut", "1.0.0");
        _publish("video-cut", "1.1.0");
        (string memory version, SkillRegistry.Skill memory s) = skills.latest("video-cut");
        assertEq(version, "1.1.0");
        assertEq(uint8(s.status), uint8(SkillRegistry.Status.Pending));
    }

    function test_setVerifier_onlyPlatform() public {
        vm.prank(creator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, creator));
        skills.setVerifier(creator);
    }

    // ---------------------------------------------------------------- REST-2: a squatted id can be given back

    function test_REST2_thePlatformGivesASquattedIdToItsRealCreator() public {
        address squatter = makeAddr("squatter");
        address realCreator = makeAddr("real video-cut creator");
        SkillRegistry.Publication memory p = SkillRegistry.Publication(
            "video-cut", "1.0.0", keccak256("m"), keccak256("p"), keccak256("image"), 50_000, 8500, 1000, 500
        );
        vm.prank(squatter);
        skills.publish(p);
        p.version = "1.0.1";
        vm.prank(realCreator);
        vm.expectRevert(bytes("SkillRegistry: id belongs to another creator"));
        skills.publish(p);

        vm.prank(squatter);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, squatter));
        skills.setCreator("video-cut", squatter);
        vm.expectEmit(address(skills));
        emit SkillRegistry.CreatorSet(keccak256("video-cut"), "video-cut", squatter, realCreator);
        vm.prank(platform);
        skills.setCreator("video-cut", realCreator);

        vm.prank(realCreator);
        skills.publish(p);
        assertEq(skills.creatorOf(keccak256("video-cut")), realCreator);
        assertEq(skills.get("video-cut", "1.0.1").creator, realCreator);
        vm.prank(squatter);
        p.version = "1.0.2";
        vm.expectRevert(bytes("SkillRegistry: id belongs to another creator"));
        skills.publish(p);
    }
}
