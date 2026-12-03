// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title IEnclaveRegistry
/// @notice The reads other contracts (and the off-chain bridge, I16) make on `EnclaveRegistry`.
interface IEnclaveRegistry {
    /// @notice One admission of one key for one role.
    struct Admission {
        bytes32 imageId;
        bytes32 hpkeKey;
        bytes32 quoteHash;
        uint64 admittedAt;
        uint64 expiresAt;
        uint64 hcsTopic;
        uint64 hcsSequence;
        uint8 route;
    }

    /// @return true when `key` is admitted for `role` now: admitted, not expired, not revoked, and its image
    /// and system image are still allowed
    function isAdmitted(address key, string calldata role) external view returns (bool);

    function isAdmittedRoleId(address key, bytes32 roleId) external view returns (bool);

    /// @return true when `key` was admitted for the role, is not revoked, and its image and system image are
    /// still allowed, even if the admission ran out (what an agent vault asks about its fleet host)
    function isAdmittedIgnoringExpiry(address key, bytes32 roleId) external view returns (bool);

    /// @return true when `key` was admitted for `role` at least once (even if it has expired since)
    function wasAdmitted(address key, string calldata role) external view returns (bool);

    function wasAdmittedRoleId(address key, bytes32 roleId) external view returns (bool);

    /// @return true when `key` was revoked (a revoked key is never admitted again)
    function isRevoked(address key) external view returns (bool);

    function admissionOf(address key, string calldata role) external view returns (Admission memory);
}
