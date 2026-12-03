// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EnclaveRegistry} from "../src/EnclaveRegistry.sol";
import {SkillRegistry} from "../src/SkillRegistry.sol";
import {RegistryFixture} from "./utils/RegistryFixture.sol";

/// @notice I13 is live: a skill machine is admitted only while a version of the skill with its image is
/// `verified` or `flagged` in SkillRegistry. A version that becomes `rejected` or `revoked` stops its machines
/// at once, with no `disallowImage` needed (REST-1).
contract SkillAdmissionTest is RegistryFixture {
    string internal constant ROLE = "skill:video-cut";
    SkillRegistry internal skills;
    address internal skillVerifier = makeAddr("skill verifier");
    address internal creator = makeAddr("creator");
    address internal machine = makeAddr("video-cut machine key");
    bytes32 internal imageId;

    function setUp() public override {
        super.setUp();
        skills = new SkillRegistry(platform);
        vm.startPrank(platform);
        skills.setVerifier(skillVerifier);
        registry.setSkillRegistry(address(skills));
        vm.stopPrank();

        imageId = registry.computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composeHash);
        _publish("1.0.0");
        _setStatus("1.0.0", SkillRegistry.Status.Verified);
        allowRole(ROLE, composeHash);
        admitC(machine, ROLE, imageId);
        assertTrue(registry.isAdmitted(machine, ROLE));
    }

    function _publish(string memory version) internal {
        vm.prank(creator);
        skills.publish(
            SkillRegistry.Publication(
                "video-cut", version, keccak256("manifest"), keccak256("package"), imageId, 50_000, 8500, 1000, 500
            )
        );
    }

    function _setStatus(string memory version, SkillRegistry.Status status) internal {
        vm.prank(status == SkillRegistry.Status.Revoked ? platform : skillVerifier);
        skills.setStatus("video-cut", version, status, keccak256("report"), imageId, keccak256("package"));
    }

    function test_REST1_rejectedVersionStopsItsMachinesAndNewAdmissions() public {
        _setStatus("1.0.0", SkillRegistry.Status.Rejected);
        assertFalse(registry.isAdmitted(machine, ROLE), "a rejected skill is never authorized");
        assertFalse(registry.imageAllowedNow(keccak256(bytes(ROLE)), imageId));

        address second = makeAddr("second machine on the rejected image");
        EnclaveRegistry.AttestedAdmission memory a = attested(second, ROLE, imageId);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.expectRevert(bytes("EnclaveRegistry: image not allowed for this role"));
        registry.admitAttested(a, sig);
    }

    function test_REST1_revokedVersionStopsItsMachines() public {
        _setStatus("1.0.0", SkillRegistry.Status.Revoked);
        assertFalse(registry.isAdmitted(machine, ROLE));
    }

    /// Two versions with the same image run the same bytes: the machines stay while one of them is approved.
    function test_REST1_aSiblingVersionWithTheSameImageKeepsTheMachines() public {
        _publish("1.0.1");
        _setStatus("1.0.1", SkillRegistry.Status.Verified);
        _setStatus("1.0.0", SkillRegistry.Status.Revoked);
        assertTrue(registry.isAdmitted(machine, ROLE));
        _setStatus("1.0.1", SkillRegistry.Status.Rejected);
        assertFalse(registry.isAdmitted(machine, ROLE));
    }

    function test_REST1_aFlaggedVersionStillAdmits() public {
        _setStatus("1.0.0", SkillRegistry.Status.Flagged);
        assertTrue(registry.isAdmitted(machine, ROLE));
    }

    function test_REST1_noSkillRegistryMeansNoSkillMachine() public {
        vm.prank(platform);
        registry.setSkillRegistry(address(0));
        assertFalse(registry.isAdmitted(machine, ROLE));
    }

    function test_REST1_otherRolesDoNotAskTheSkillRegistry() public {
        allowRole("inference", composeHash);
        address gateway = makeAddr("gateway");
        admitC(gateway, "inference", imageId);
        vm.prank(platform);
        registry.setSkillRegistry(address(0));
        assertTrue(registry.isAdmitted(gateway, "inference"));
    }
}
