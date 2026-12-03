// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Builds synthetic outputs of Automata's DCAP verifier for TDX quotes, with the layout documented in
/// `src/libraries/DcapOutput.sol`. The parser is also checked on the real TD report of Automata's public sample
/// quote (`DcapOutput.t.sol`), so this builder does not only test the parser against itself.
library TdxOutputBuilder {
    struct Fields {
        uint16 quoteVersion;
        uint16 bodyType;
        uint8 tcbStatus;
        bytes6 fmspc;
        bytes8 tdAttributes;
        bytes mrTd;
        bytes mrConfigId;
        bytes rtMr0;
        bytes rtMr1;
        bytes rtMr2;
        bytes rtMr3;
        bytes32 reportDataHead;
        string[] advisoryIds;
    }

    function body(Fields memory f) internal pure returns (bytes memory b) {
        b = new bytes(f.bodyType == 3 ? 648 : 584);
        _put(b, 120, abi.encodePacked(f.tdAttributes));
        _put(b, 136, f.mrTd);
        _put(b, 184, f.mrConfigId);
        _put(b, 328, f.rtMr0);
        _put(b, 376, f.rtMr1);
        _put(b, 424, f.rtMr2);
        _put(b, 472, f.rtMr3);
        _put(b, 520, abi.encodePacked(f.reportDataHead));
    }

    function output(Fields memory f) internal pure returns (bytes memory) {
        bytes memory advisories = f.advisoryIds.length > 0 ? abi.encode(f.advisoryIds) : bytes("");
        return abi.encodePacked(f.quoteVersion, f.bodyType, f.tcbStatus, f.fmspc, body(f), advisories);
    }

    /// @notice MRCONFIGID as dstack 0.6.6 writes it (MrConfig V1): 0x01 ‖ composeHash ‖ 15 zero bytes.
    function configIdV1(bytes32 composeHash) internal pure returns (bytes memory) {
        return abi.encodePacked(bytes1(0x01), composeHash, bytes15(0));
    }

    function _put(bytes memory b, uint256 offset, bytes memory value) private pure {
        for (uint256 i; i < value.length; ++i) {
            b[offset + i] = value[i];
        }
    }
}
