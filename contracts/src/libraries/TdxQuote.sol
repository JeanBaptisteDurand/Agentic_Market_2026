// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title TdxQuote
/// @notice The key of a raw Intel TDX quote that no third party can vary: `quoteUsed` is keyed on it, so a
/// quote admits once (REGISTRY-2) even though the verifier accepts other byte strings for the same quote.
///
/// Automata's verifier ignores every byte after the auth data, and its P-256 check does not require a low `s`,
/// so `quote ‖ anything` and the signature `(r, n − s)` verify too. The key keeps only what the attestation
/// key signed and the `r` of that signature:
///   key = keccak256(quote[0 : signed] ‖ quote[signed + 4 : signed + 36])
/// where `signed` is the length of the signed part (Intel DCAP quote format):
///   v4: header (48) ‖ TD report (584)                               → 632
///   v5: header (48) ‖ body type (2) ‖ body size (4, LE) ‖ TD report → 54 + size
/// then the auth data size (4 bytes, little-endian), then the ECDSA signature r ‖ s (32 + 32 bytes).
/// A genuine new quote has a new `r` (a new ECDSA nonce), even for the same TD and REPORTDATA.
/// @dev The off-chain twin is `quoteKey` in `@am/sdk`; both are tested on the same vector.
library TdxQuote {
    uint256 internal constant HEADER_LENGTH = 48;
    uint256 internal constant V4_SIGNED_LENGTH = 632;
    uint256 internal constant V5_DESCRIPTOR_LENGTH = 6;

    function key(bytes calldata quote) internal pure returns (bytes32) {
        uint256 signed = signedLength(quote);
        require(quote.length >= signed + 4 + 64, "TdxQuote: quote too short");
        return keccak256(abi.encodePacked(quote[0:signed], quote[signed + 4:signed + 36]));
    }

    /// @notice The length of the part of `quote` its attestation key signed (header and body).
    function signedLength(bytes calldata quote) internal pure returns (uint256) {
        require(quote.length >= HEADER_LENGTH + V5_DESCRIPTOR_LENGTH, "TdxQuote: quote too short");
        uint256 version = uint256(uint8(quote[0])) | (uint256(uint8(quote[1])) << 8);
        if (version == 4) return V4_SIGNED_LENGTH;
        require(version == 5, "TdxQuote: unsupported quote version");
        uint256 size = uint256(uint8(quote[50])) | (uint256(uint8(quote[51])) << 8) | (uint256(uint8(quote[52])) << 16)
            | (uint256(uint8(quote[53])) << 24);
        return HEADER_LENGTH + V5_DESCRIPTOR_LENGTH + size;
    }
}
