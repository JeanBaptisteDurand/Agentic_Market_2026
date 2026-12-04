// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title ISkillImageApprovals
/// @notice What `EnclaveRegistry.allowImage` asks `SkillRegistry` before allowing an image for `skill:<id>`:
/// is this image one that the verifier built from source, for a version now `verified` or `flagged` (I13)?
/// `EnclaveRegistry` asks again at every admission and every `isAdmitted` read, so a version that becomes
/// `rejected` or `revoked` stops its machines at once.
interface ISkillImageApprovals {
    function isApprovedImage(string calldata skillId, bytes32 imageId) external view returns (bool);

    /// @return how many versions of the skill (`idKey` = keccak256 of its id) with this image are now `verified`
    /// or `flagged`; zero once each of them is `rejected` or `revoked`
    function approvedImageCount(bytes32 idKey, bytes32 imageId) external view returns (uint256);
}
