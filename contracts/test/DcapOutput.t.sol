// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {DcapOutput} from "../src/libraries/DcapOutput.sol";
import {TdxOutputBuilder} from "./utils/TdxOutputBuilder.sol";

contract DcapOutputHarness {
    function parse(bytes memory output) external pure returns (DcapOutput.TdReport memory) {
        return DcapOutput.parse(output);
    }

    function composeHashFromConfigId(bytes memory configId) external pure returns (bool, bytes32) {
        return DcapOutput.composeHashFromConfigId(configId);
    }
}

/// @notice The parser of Automata's verified output, checked on real data first.
contract DcapOutputTest is Test {
    /// @dev The 584-byte TD 1.0 report of the public sample TDX v4 quote in Automata's own test suite
    /// (automata-dcap-attestation v1.2.0, evm/forge-test/AutomataDcapOnChainAttestationTest.t.sol,
    /// testTDXQuoteV4OnChainAttestation): quote bytes [48:632].
    bytes internal constant SAMPLE_TD_REPORT =
        hex"04010700000000000000000000000000ffc97a88587660fb04e1f7c851300c96ae0b5a463ac46d035d16c2d9f36d0ed1d23775bcbd27deb219e3a3cc2802389500000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001000000000e700060000000000935be7742dd89c6a4df6dba8353d89041ae0f052beef993b1e7f4524d3bc57650df20e5582158352e1240b3f1fed55d800000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";
    /// @dev The MRTD of that sample, read by hand at quote bytes [48+136 : 48+184].
    bytes internal constant SAMPLE_MRTD =
        hex"935be7742dd89c6a4df6dba8353d89041ae0f052beef993b1e7f4524d3bc57650df20e5582158352e1240b3f1fed55d8";

    DcapOutputHarness internal harness = new DcapOutputHarness();

    function _sampleOutput(string[] memory advisories) internal pure returns (bytes memory) {
        bytes memory tail = advisories.length > 0 ? abi.encode(advisories) : bytes("");
        return abi.encodePacked(uint16(4), uint16(2), uint8(1), bytes6(hex"00806f050000"), SAMPLE_TD_REPORT, tail);
    }

    function test_parse_automataSampleQuote_readsHeaderAndMeasurements() public view {
        DcapOutput.TdReport memory r = harness.parse(_sampleOutput(new string[](0)));
        assertEq(r.quoteVersion, 4);
        assertEq(r.bodyType, 2);
        assertEq(r.tcbStatus, 1);
        assertEq(r.fmspc, bytes6(hex"00806f050000"));
        assertEq(r.mrTd, SAMPLE_MRTD);
        assertFalse(r.debug, "the sample TD is not in debug mode");
        assertEq(r.rtMr0.length, 48);
        assertEq(r.rtMr3.length, 48);
        assertEq(r.reportDataHead, bytes32(0), "the sample has empty REPORTDATA");
    }

    function test_parse_automataSampleQuote_withAdvisoryIds() public view {
        string[] memory advisories = new string[](2);
        advisories[0] = "INTEL-SA-00837";
        advisories[1] = "INTEL-SA-01036";
        DcapOutput.TdReport memory r = harness.parse(_sampleOutput(advisories));
        assertEq(r.mrTd, SAMPLE_MRTD);
    }

    function test_parse_builderMatchesOffsets() public view {
        TdxOutputBuilder.Fields memory f;
        f.quoteVersion = 4;
        f.bodyType = 2;
        f.tcbStatus = 2;
        f.fmspc = bytes6(hex"90c06f000000");
        f.tdAttributes = bytes8(hex"0100000000000000");
        f.mrTd = _m48(1);
        f.mrConfigId = _m48(2);
        f.rtMr0 = _m48(3);
        f.rtMr1 = _m48(4);
        f.rtMr2 = _m48(5);
        f.rtMr3 = _m48(6);
        f.reportDataHead = keccak256("report data");
        DcapOutput.TdReport memory r = harness.parse(TdxOutputBuilder.output(f));
        assertEq(r.tcbStatus, 2);
        assertTrue(r.debug, "bit 0 of TDATTRIBUTES is DEBUG");
        assertEq(r.mrTd, _m48(1));
        assertEq(r.mrConfigId, _m48(2));
        assertEq(r.rtMr0, _m48(3));
        assertEq(r.rtMr1, _m48(4));
        assertEq(r.rtMr2, _m48(5));
        assertEq(r.rtMr3, _m48(6));
        assertEq(r.reportDataHead, keccak256("report data"));
    }

    function test_parse_td15Report() public view {
        TdxOutputBuilder.Fields memory f;
        f.quoteVersion = 5;
        f.bodyType = 3;
        f.mrTd = _m48(7);
        f.mrConfigId = _m48(8);
        f.rtMr0 = _m48(9);
        f.rtMr1 = _m48(10);
        f.rtMr2 = _m48(11);
        f.rtMr3 = _m48(12);
        DcapOutput.TdReport memory r = harness.parse(TdxOutputBuilder.output(f));
        assertEq(r.quoteVersion, 5);
        assertEq(r.mrTd, _m48(7));
        assertEq(r.rtMr2, _m48(11));
    }

    function test_parse_refusesSgxReport() public {
        bytes memory output = abi.encodePacked(uint16(3), uint16(1), uint8(0), bytes6(0), new bytes(384));
        vm.expectRevert(bytes("DcapOutput: not a TDX report"));
        harness.parse(output);
    }

    function test_parse_refusesTruncatedReport() public {
        bytes memory output = abi.encodePacked(uint16(4), uint16(2), uint8(0), bytes6(0), new bytes(583));
        vm.expectRevert(bytes("DcapOutput: report too short"));
        harness.parse(output);
    }

    function test_parse_refusesShortOutput() public {
        vm.expectRevert(bytes("DcapOutput: output too short"));
        harness.parse(hex"0004000200");
    }

    function test_composeHash_v1IsBound() public view {
        bytes32 compose = sha256("app-compose.json");
        (bool bound, bytes32 got) = harness.composeHashFromConfigId(TdxOutputBuilder.configIdV1(compose));
        assertTrue(bound);
        assertEq(got, compose);
    }

    function test_composeHash_zeroConfigIdIsNotBound() public view {
        (bool bound,) = harness.composeHashFromConfigId(new bytes(48));
        assertFalse(bound, "VMM without use_mrconfigid: route A cannot see the compose");
    }

    function test_composeHash_otherVersionsAreNotBound() public view {
        bytes memory v2 = abi.encodePacked(bytes1(0x02), keccak256("compose, app id, key provider"), bytes15(0));
        (bool bound,) = harness.composeHashFromConfigId(v2);
        assertFalse(bound);
        bytes memory v3 = abi.encodePacked(bytes1(0x03), sha256("mr config v3 document"), bytes15(0));
        (bound,) = harness.composeHashFromConfigId(v3);
        assertFalse(bound);
    }

    function test_composeHash_nonZeroTailIsNotBound() public view {
        bytes memory configId = abi.encodePacked(bytes1(0x01), sha256("app-compose.json"), bytes15(uint120(1)));
        (bool bound,) = harness.composeHashFromConfigId(configId);
        assertFalse(bound);
    }

    function _m48(uint256 seed) internal pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encode(seed)), bytes16(keccak256(abi.encode(seed, 1))));
    }
}
