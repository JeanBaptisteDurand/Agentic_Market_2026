// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {EnclaveRegistry} from "../../src/EnclaveRegistry.sol";
import {MockDcapVerifier} from "../mocks/MockDcapVerifier.sol";
import {TdxOutputBuilder} from "./TdxOutputBuilder.sol";

/// @notice Deploys an EnclaveRegistry with a production system image allowed, a route C verifier key and a
/// mock DCAP verifier, and offers helpers to allow images and admit keys by route A or route C.
abstract contract RegistryFixture is Test {
    EnclaveRegistry internal registry;
    MockDcapVerifier internal dcap;
    address internal platform = makeAddr("platform");
    address internal operator = makeAddr("operator");
    address internal verifierSigner;
    uint256 internal verifierPk;

    // System image measurements (stand-ins for dstack 0.6.6 production, measured at test S3).
    bytes internal mrTd;
    bytes internal rtMr0;
    bytes internal rtMr1;
    bytes internal rtMr2;
    bytes32 internal osId;
    // An old "dev" image: never in osAllowed (I14).
    bytes internal devMrTd;
    bytes internal devRtMr1;
    bytes internal devRtMr2;

    bytes32 internal composeHash = sha256("app-compose.json of our gateway");
    bytes32 internal devBoxComposeHash = sha256("same compose plus a dev-box service");

    function setUp() public virtual {
        mrTd = m48("mrtd dstack-0.6.6");
        rtMr0 = m48("rtmr0 tdx.small");
        rtMr1 = m48("rtmr1 dstack-0.6.6 kernel");
        rtMr2 = m48("rtmr2 dstack-0.6.6 cmdline and initrd");
        devMrTd = m48("mrtd dstack-dev-0.5.12");
        devRtMr1 = m48("rtmr1 dstack-dev-0.5.12");
        devRtMr2 = m48("rtmr2 dstack-dev-0.5.12");

        (verifierSigner, verifierPk) = makeAddrAndKey("route C verifier");
        registry = new EnclaveRegistry(platform);
        dcap = new MockDcapVerifier();
        vm.startPrank(platform);
        registry.setDcapVerifier(address(dcap));
        registry.setVerifier(verifierSigner, true);
        osId = registry.allowOs(mrTd, rtMr1, rtMr2);
        vm.stopPrank();
        vm.warp(1_796_320_800); // Thursday 2026-12-03, 18:00 UTC
    }

    /// @notice A 48-byte measurement derived from a label.
    function m48(string memory label) internal pure returns (bytes memory) {
        return abi.encodePacked(keccak256(bytes(label)), bytes16(keccak256(abi.encodePacked(label, "#"))));
    }

    function hpkeOf(address key) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("hpke public key of", key));
    }

    function allowRole(string memory role, bytes32 compose) internal returns (bytes32 imageId) {
        vm.prank(platform);
        imageId = registry.allowImage(role, mrTd, rtMr0, rtMr1, rtMr2, compose);
    }

    // ---------------------------------------------------------------- route A

    function tdFields(address key, string memory role, bytes32 compose)
        internal
        view
        returns (TdxOutputBuilder.Fields memory f)
    {
        f.quoteVersion = 4;
        f.bodyType = 2;
        f.tcbStatus = 0;
        f.fmspc = bytes6(hex"90c06f000000");
        f.tdAttributes = bytes8(hex"0000001000000000");
        f.mrTd = mrTd;
        f.mrConfigId = TdxOutputBuilder.configIdV1(compose);
        f.rtMr0 = rtMr0;
        f.rtMr1 = rtMr1;
        f.rtMr2 = rtMr2;
        f.rtMr3 = m48("rtmr3 runtime events");
        f.reportDataHead = registry.reportDataFor(key, hpkeOf(key), role);
    }

    uint256 private _quoteCount;

    /// @notice Registers `f` as the verified output of a new quote and returns that quote. Each call gives other
    /// bytes, like a real quote (its signature is randomized).
    /// @notice A quote with the layout of an Intel TDX quote (v4 or v5, as `f.quoteVersion`): header, TD report,
    /// auth data size, signature r ‖ s, then auth data. Each call gets a new signature `r` (a new quote).
    function quoteFor(TdxOutputBuilder.Fields memory f) internal returns (bytes memory quote) {
        bytes32 seed = keccak256(abi.encode(f.reportDataHead, f.mrConfigId, f.tcbStatus, f.mrTd, ++_quoteCount));
        quote = rawQuote(f.quoteVersion, seed);
        dcap.setResult(quote, true, TdxOutputBuilder.output(f));
    }

    /// @notice The bytes of a TDX quote of `version` whose content is drawn from `seed`.
    function rawQuote(uint16 version, bytes32 seed) internal pure returns (bytes memory) {
        bytes memory header = abi.encodePacked(
            bytes2(uint16(version) << 8), hex"0200", hex"81000000", hex"00000000", keccak256(abi.encode(seed, "qe")), bytes4(0)
        );
        bytes memory body = new bytes(584);
        for (uint256 i; i < 584; i += 32) {
            bytes32 word = keccak256(abi.encode(seed, "body", i));
            for (uint256 j; j < 32 && i + j < 584; ++j) body[i + j] = word[j];
        }
        bytes memory descriptor = version == 5 ? bytes(hex"0300" hex"48020000") : bytes("");
        bytes memory signature = abi.encodePacked(keccak256(abi.encode(seed, "r")), keccak256(abi.encode(seed, "s")));
        bytes memory authData = abi.encodePacked(keccak256(abi.encode(seed, "attestation key")), keccak256(abi.encode(seed, "qe report")));
        return abi.encodePacked(header, descriptor, body, uint32ToLe(uint32(64 + authData.length)), signature, authData);
    }

    function uint32ToLe(uint32 v) internal pure returns (bytes4) {
        return bytes4(uint32((v & 0xff) << 24 | ((v >> 8) & 0xff) << 16 | ((v >> 16) & 0xff) << 8 | (v >> 24)));
    }

    function admitA(address key, string memory role, bytes32 compose) internal returns (uint64 expiresAt) {
        bytes memory quote = quoteFor(tdFields(key, role, compose));
        vm.prank(operator);
        expiresAt = registry.admit(quote, role, key, hpkeOf(key));
    }

    // ---------------------------------------------------------------- route C

    function attested(address key, string memory role, bytes32 imageId)
        internal
        view
        returns (EnclaveRegistry.AttestedAdmission memory a)
    {
        a.key = key;
        a.role = role;
        a.hpkeKey = hpkeOf(key);
        a.imageId = imageId;
        a.quoteHash = keccak256(abi.encodePacked("raw quote on HCS of", key, role, block.timestamp));
        a.hcsTopic = 7_001_001;
        a.hcsSequence = 42;
        a.expiresAt = uint64(block.timestamp + 8 days);
        a.registry = address(registry);
    }

    function signAdmission(EnclaveRegistry.AttestedAdmission memory a, uint256 pk) internal view returns (bytes memory) {
        bytes32 digest =
            keccak256(abi.encodePacked("\x19\x01", registry.domainSeparator(), registry.admissionStructHash(a)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function admitC(address key, string memory role, bytes32 imageId) internal returns (uint64) {
        EnclaveRegistry.AttestedAdmission memory a = attested(key, role, imageId);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.prank(operator);
        return registry.admitAttested(a, sig);
    }
}
