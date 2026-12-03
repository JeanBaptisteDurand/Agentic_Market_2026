// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title ISkillImageApprovals
/// @notice What `EnclaveRegistry.allowImage` asks `SkillRegistry` before allowing an image for `skill:<id>`:
/// is this image one that the verifier built from source, for a version now `verified` or `flagged` (I13)?
interface ISkillImageApprovals {
    function isApprovedImage(string calldata skillId, bytes32 imageId) external view returns (bool);
}
