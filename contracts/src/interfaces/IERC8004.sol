// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title ERC-8004 registries (only what our contracts call)
/// @notice Checked on 2026-12-03 against the implementations behind the Hedera testnet proxies:
/// identity `0x8004A818BFB912233c491871b3d84c89A494BD9e` (implementation `0x7274e874…9c02`) and
/// validation `0x8004Cb1BF31DAf7788923b405b754f57acEB4272` (implementation `0xdb31f5d9…7f99`):
/// selectors present in the deployed bytecode, `getValidationStatus` and `getMetadata(…, "agentWallet")`
/// read with `eth_call`. The tag is a `string` in this version of the standard.
interface IERC8004Identity {
    function ownerOf(uint256 agentId) external view returns (address);

    /// @dev `getMetadata(agentId, "agentWallet")` returns the 20 raw bytes of the wallet address.
    function getMetadata(uint256 agentId, string calldata metadataKey) external view returns (bytes memory);
}

interface IERC8004Validation {
    /// @dev "MUST be called by the validatorAddress specified in the original request".
    function validationResponse(
        bytes32 requestHash,
        uint8 response,
        string calldata responseURI,
        bytes32 responseHash,
        string calldata tag
    ) external;

    function getValidationStatus(bytes32 requestHash)
        external
        view
        returns (
            address validatorAddress,
            uint256 agentId,
            uint8 response,
            bytes32 responseHash,
            string memory tag,
            uint256 lastUpdate
        );
}
