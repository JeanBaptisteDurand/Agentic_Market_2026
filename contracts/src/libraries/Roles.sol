// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Roles
/// @notice Machine roles are plain strings (spec S1 § 1): `inference`, `fleet-host`, `verifier`, and
/// `skill:<id>` for a sealed skill. On chain a role is keyed by `keccak256(bytes(role))`.
library Roles {
    bytes32 internal constant FLEET_HOST = keccak256("fleet-host");
    bytes6 internal constant SKILL_PREFIX = "skill:";

    function id(string memory role) internal pure returns (bytes32) {
        return keccak256(bytes(role));
    }

    /// @return true when `role` is `skill:<id>` with a non-empty id
    function isSkillRole(string memory role) internal pure returns (bool) {
        bytes memory r = bytes(role);
        if (r.length <= SKILL_PREFIX.length) return false;
        for (uint256 i; i < SKILL_PREFIX.length; ++i) {
            if (r[i] != SKILL_PREFIX[i]) return false;
        }
        return true;
    }

    /// @return the `<id>` of a `skill:<id>` role (the caller checks `isSkillRole` first)
    function skillIdOf(string memory role) internal pure returns (string memory) {
        bytes memory r = bytes(role);
        bytes memory out = new bytes(r.length - SKILL_PREFIX.length);
        for (uint256 i; i < out.length; ++i) {
            out[i] = r[i + SKILL_PREFIX.length];
        }
        return string(out);
    }

    /// @return the role string of a skill id: `skill:<id>`
    function skillRole(string memory skillId) internal pure returns (string memory) {
        return string.concat("skill:", skillId);
    }
}
