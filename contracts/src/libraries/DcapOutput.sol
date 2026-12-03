// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title DcapOutput
/// @notice Reads the output of Automata's DCAP verifier (`verifyAndAttestOnChain`) for an Intel TDX quote.
///
/// Layout of a successful output (automata-dcap-attestation v1.2.0, `QuoteVerifierBase.serializeOutput`,
/// read on 2026-12-03 from the public repository):
///   [0:2]   quoteVersion   uint16, big-endian
///   [2:4]   quoteBodyType  uint16, big-endian: 1 = SGX enclave report, 2 = TD 1.0 report, 3 = TD 1.5 report
///   [4]     tcbStatus      uint8 (0 OK, 1 SW hardening needed, 2 configuration and SW hardening needed,
///                          3 configuration needed, 4 out of date, 5 out of date and configuration needed,
///                          6 revoked, 7 unrecognized, 8 TD relaunch advised, 9 TD relaunch advised and
///                          configuration needed)
///   [5:11]  fmspc          bytes6
///   [11:]   quoteBody      the raw TD report: 584 bytes (TD 1.0) or 648 bytes (TD 1.5)
///   then    abi.encode(string[] advisoryIDs), only when there are advisories
///
/// Offsets inside a TD report (Intel TDX DCAP quote library, same as Automata's `TDReportParser`):
///   tdAttributes 120 (8 bytes, little-endian; bit 0 = DEBUG), mrTd 136, mrConfigId 184, rtMr0 328,
///   rtMr1 376, rtMr2 424, rtMr3 472 (48 bytes each), reportData 520 (64 bytes).
/// The first 584 bytes of a TD 1.5 report have the same layout.
///
/// @dev If Automata changes this layout, only this library changes. It is tested on the TD report of the
/// public sample quote from Automata's own test suite (`test/DcapOutput.t.sol`).
library DcapOutput {
    uint256 internal constant HEADER_LENGTH = 11;
    uint16 internal constant BODY_SGX = 1;
    uint16 internal constant BODY_TD10 = 2;
    uint16 internal constant BODY_TD15 = 3;
    uint256 internal constant TD10_LENGTH = 584;
    uint256 internal constant TD15_LENGTH = 648;
    uint256 internal constant MEASUREMENT_LENGTH = 48;

    uint256 internal constant OFFSET_TD_ATTRIBUTES = 120;
    uint256 internal constant OFFSET_MRTD = 136;
    uint256 internal constant OFFSET_MRCONFIGID = 184;
    uint256 internal constant OFFSET_RTMR0 = 328;
    uint256 internal constant OFFSET_RTMR1 = 376;
    uint256 internal constant OFFSET_RTMR2 = 424;
    uint256 internal constant OFFSET_RTMR3 = 472;
    uint256 internal constant OFFSET_REPORTDATA = 520;

    struct TdReport {
        uint16 quoteVersion;
        uint16 bodyType;
        uint8 tcbStatus;
        bytes6 fmspc;
        bool debug;
        bytes mrTd;
        bytes mrConfigId;
        bytes rtMr0;
        bytes rtMr1;
        bytes rtMr2;
        bytes rtMr3;
        /// @dev REPORTDATA[0:32]; our kit puts `sha256(address ‖ hpkeKey ‖ role)` there
        bytes32 reportDataHead;
    }

    /// @notice Parses a successful TDX output. Reverts when the output is not a TD report.
    function parse(bytes memory output) internal pure returns (TdReport memory r) {
        require(output.length >= HEADER_LENGTH, "DcapOutput: output too short");
        r.quoteVersion = uint16(bytes2(_word(output, 0)));
        r.bodyType = uint16(bytes2(_word(output, 2)));
        r.tcbStatus = uint8(output[4]);
        r.fmspc = bytes6(_word(output, 5));

        uint256 bodyLength;
        if (r.bodyType == BODY_TD10) bodyLength = TD10_LENGTH;
        else if (r.bodyType == BODY_TD15) bodyLength = TD15_LENGTH;
        else revert("DcapOutput: not a TDX report");
        require(output.length >= HEADER_LENGTH + bodyLength, "DcapOutput: report too short");

        uint256 body = HEADER_LENGTH;
        r.debug = uint8(output[body + OFFSET_TD_ATTRIBUTES]) & 0x01 != 0;
        r.mrTd = _slice(output, body + OFFSET_MRTD, MEASUREMENT_LENGTH);
        r.mrConfigId = _slice(output, body + OFFSET_MRCONFIGID, MEASUREMENT_LENGTH);
        r.rtMr0 = _slice(output, body + OFFSET_RTMR0, MEASUREMENT_LENGTH);
        r.rtMr1 = _slice(output, body + OFFSET_RTMR1, MEASUREMENT_LENGTH);
        r.rtMr2 = _slice(output, body + OFFSET_RTMR2, MEASUREMENT_LENGTH);
        r.rtMr3 = _slice(output, body + OFFSET_RTMR3, MEASUREMENT_LENGTH);
        r.reportDataHead = _word(output, body + OFFSET_REPORTDATA);
    }

    /// @notice Reads the compose hash that dstack binds in MRCONFIGID.
    /// @dev dstack 0.6.6 (`dstack-types/src/mr_config.rs`, `MrConfig::V1`) sets
    /// `MRCONFIGID = 0x01 ‖ sha256(app-compose.json) ‖ 15 zero bytes` when its VMM runs with `use_mrconfigid`,
    /// and the guest refuses to boot when its compose does not match (`config_id_verifier.rs`).
    /// An all-zero MRCONFIGID (VMM option off) or another version (0x02, 0x03: key provider or document
    /// digests) does not carry the compose hash itself: route A then refuses, and route C is used.
    /// [À VÉRIFIER au test S3] what Phala Cloud puts in MRCONFIGID for our VMs.
    function composeHashFromConfigId(bytes memory mrConfigId) internal pure returns (bool bound, bytes32 composeHash) {
        if (mrConfigId.length != MEASUREMENT_LENGTH || uint8(mrConfigId[0]) != 0x01) return (false, bytes32(0));
        for (uint256 i = 33; i < MEASUREMENT_LENGTH; ++i) {
            if (mrConfigId[i] != 0) return (false, bytes32(0));
        }
        composeHash = _word(mrConfigId, 1);
        bound = true;
    }

    /// @dev Reads 32 bytes at `offset`. The caller checks `offset + 32 <= data.length` or accepts padding
    /// from the next field (only used for fields fully inside the checked length).
    function _word(bytes memory data, uint256 offset) private pure returns (bytes32 w) {
        assembly ("memory-safe") {
            w := mload(add(add(data, 32), offset))
        }
    }

    function _slice(bytes memory data, uint256 start, uint256 length) private pure returns (bytes memory out) {
        out = new bytes(length);
        for (uint256 i; i < length; ++i) {
            out[i] = data[start + i];
        }
    }
}
