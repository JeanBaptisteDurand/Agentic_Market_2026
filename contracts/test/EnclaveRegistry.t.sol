// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {EnclaveRegistry} from "../src/EnclaveRegistry.sol";
import {IEnclaveRegistry} from "../src/interfaces/IEnclaveRegistry.sol";
import {SkillRegistry} from "../src/SkillRegistry.sol";
import {TdxOutputBuilder} from "./utils/TdxOutputBuilder.sol";
import {RegistryFixture} from "./utils/RegistryFixture.sol";

contract EnclaveRegistryTest is RegistryFixture {
    address internal gateway = makeAddr("gateway machine key");
    string internal constant INFERENCE = "inference";

    // ---------------------------------------------------------------- platform settings

    function test_allowOs_onlyPlatform() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        registry.allowOs(devMrTd, devRtMr1, devRtMr2);
        assertTrue(registry.osAllowed(osId));
    }

    function test_allowOs_refusesWrongMeasurementLength() public {
        vm.prank(platform);
        vm.expectRevert(bytes("EnclaveRegistry: measurements are 48 bytes"));
        registry.allowOs(new bytes(32), rtMr1, rtMr2);
    }

    function test_allowImage_onlyPlatform() public {
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        registry.allowImage(INFERENCE, mrTd, rtMr0, rtMr1, rtMr2, composeHash);
    }

    function test_allowImage_emitsAndRecordsSystemImage() public {
        bytes32 expected = registry.computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composeHash);
        vm.expectEmit(address(registry));
        emit EnclaveRegistry.ImageAllowed(keccak256(bytes(INFERENCE)), expected, INFERENCE, osId, composeHash);
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        assertEq(imageId, expected);
        assertTrue(registry.imageAllowed(keccak256(bytes(INFERENCE)), imageId));
        assertEq(registry.osOfImage(imageId), osId);
    }

    /// I14: the system measurements of a "dev" image are not in osAllowed, so allowImage refuses them.
    function test_I14_allowImage_refusesDevSystemImage() public {
        vm.prank(platform);
        vm.expectRevert(bytes("EnclaveRegistry: system image not allowed"));
        registry.allowImage(INFERENCE, devMrTd, rtMr0, devRtMr1, devRtMr2, composeHash);
    }

    /// I14: a machine booted on a "dev" system image is refused by admit, even with an allowed compose.
    function test_I14_admit_refusesDevSystemImage() public {
        allowRole(INFERENCE, composeHash);
        TdxOutputBuilder.Fields memory f = tdFields(gateway, INFERENCE, composeHash);
        f.mrTd = devMrTd;
        f.rtMr1 = devRtMr1;
        f.rtMr2 = devRtMr2;
        bytes memory quote = quoteFor(f);
        vm.expectRevert(bytes("EnclaveRegistry: system image not allowed"));
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
    }

    /// I14 on dstack 0.6: a `dev-box` (SSH) changes the compose hash, which is not an allowed image: refused.
    function test_I14_admit_refusesDevBoxCompose() public {
        allowRole(INFERENCE, composeHash);
        bytes memory quote = quoteFor(tdFields(gateway, INFERENCE, devBoxComposeHash));
        vm.expectRevert(bytes("EnclaveRegistry: image not allowed for this role"));
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
    }

    function test_disallowOs_endsAdmissionsOnThatImage() public {
        allowRole(INFERENCE, composeHash);
        admitA(gateway, INFERENCE, composeHash);
        assertTrue(registry.isAdmitted(gateway, INFERENCE));
        vm.prank(platform);
        registry.disallowOs(osId);
        assertFalse(registry.isAdmitted(gateway, INFERENCE));
        assertTrue(registry.wasAdmitted(gateway, INFERENCE));
    }

    function test_disallowImage_endsAdmissionsWithThatImage() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        admitA(gateway, INFERENCE, composeHash);
        vm.prank(platform);
        registry.disallowImage(INFERENCE, imageId);
        assertFalse(registry.isAdmitted(gateway, INFERENCE));
    }

    function test_setAcceptedTcbStatuses_neverRevokedOrUnrecognized() public {
        vm.startPrank(platform);
        vm.expectRevert(bytes("EnclaveRegistry: revoked or unrecognized TCB status"));
        registry.setAcceptedTcbStatuses(uint16(1 << 6));
        vm.expectRevert(bytes("EnclaveRegistry: revoked or unrecognized TCB status"));
        registry.setAcceptedTcbStatuses(uint16((1 << 0) | (1 << 7)));
        registry.setAcceptedTcbStatuses(uint16((1 << 0) | (1 << 3)));
        vm.stopPrank();
        assertEq(registry.acceptedTcbStatuses(), (1 << 0) | (1 << 3));
    }

    function test_setValidity_bounds() public {
        vm.startPrank(platform);
        vm.expectRevert(bytes("EnclaveRegistry: validity out of range"));
        registry.setValidity(10 minutes);
        vm.expectRevert(bytes("EnclaveRegistry: validity out of range"));
        registry.setValidity(31 days);
        registry.setValidity(2 days);
        vm.stopPrank();
        assertEq(registry.validity(), 2 days);
    }

    // ---------------------------------------------------------------- route A

    function test_routeA_admit_admitsForTheRole() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        bytes memory quote = quoteFor(tdFields(gateway, INFERENCE, composeHash));
        uint64 expected = uint64(block.timestamp + 8 days);
        vm.expectEmit(address(registry));
        emit EnclaveRegistry.EnclaveAdmitted(
            gateway, keccak256(bytes(INFERENCE)), imageId, INFERENCE, expected, registry.ROUTE_DCAP(), operator
        );
        vm.prank(operator);
        uint64 expiresAt = registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));

        assertEq(expiresAt, expected);
        assertTrue(registry.isAdmitted(gateway, INFERENCE));
        assertTrue(registry.wasAdmitted(gateway, INFERENCE));
        assertFalse(registry.isAdmitted(gateway, "fleet-host"), "admitted for its role only");
        IEnclaveRegistry.Admission memory a = registry.admissionOf(gateway, INFERENCE);
        assertEq(a.imageId, imageId);
        assertEq(a.hpkeKey, hpkeOf(gateway));
        assertEq(a.quoteHash, registry.quoteKey(quote));
        assertEq(a.route, registry.ROUTE_DCAP());
        assertEq(registry.operatorOf(gateway), address(0), "sending the quote names no operator");
    }

    function test_routeA_admit_acceptsTd15Report() public {
        allowRole(INFERENCE, composeHash);
        TdxOutputBuilder.Fields memory f = tdFields(gateway, INFERENCE, composeHash);
        f.quoteVersion = 5;
        f.bodyType = 3;
        registry.admit(quoteFor(f), INFERENCE, gateway, hpkeOf(gateway));
        assertTrue(registry.isAdmitted(gateway, INFERENCE));
    }

    function test_routeA_admit_refusesReportDataMismatch() public {
        allowRole(INFERENCE, composeHash);
        TdxOutputBuilder.Fields memory f = tdFields(gateway, INFERENCE, composeHash);
        bytes memory quote = quoteFor(f);
        vm.expectRevert(bytes("EnclaveRegistry: REPORTDATA does not bind this key"));
        registry.admit(quote, INFERENCE, makeAddr("someone else"), hpkeOf(gateway));
        vm.expectRevert(bytes("EnclaveRegistry: REPORTDATA does not bind this key"));
        registry.admit(quote, INFERENCE, gateway, keccak256("another hpke key"));
    }

    function test_routeA_admit_refusesAnotherRoleThanTheQuoteBinds() public {
        allowRole(INFERENCE, composeHash);
        allowRole("fleet-host", composeHash);
        bytes memory quote = quoteFor(tdFields(gateway, INFERENCE, composeHash));
        vm.expectRevert(bytes("EnclaveRegistry: REPORTDATA does not bind this key"));
        registry.admit(quote, "fleet-host", gateway, hpkeOf(gateway));
    }

    function test_routeA_admit_refusesImageNotAllowedForRole() public {
        allowRole("fleet-host", composeHash);
        bytes memory quote = quoteFor(tdFields(gateway, INFERENCE, composeHash));
        vm.expectRevert(bytes("EnclaveRegistry: image not allowed for this role"));
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
    }

    function test_routeA_admit_refusesQuoteRejectedByVerifier() public {
        allowRole(INFERENCE, composeHash);
        bytes memory quote = hex"040002008100";
        dcap.setResult(quote, false, bytes("Invalid quote signature"));
        vm.expectRevert(bytes("EnclaveRegistry: quote rejected: Invalid quote signature"));
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
    }

    function test_routeA_admit_refusesTcbStatusNotAccepted() public {
        allowRole(INFERENCE, composeHash);
        TdxOutputBuilder.Fields memory f = tdFields(gateway, INFERENCE, composeHash);
        f.tcbStatus = 4; // out of date
        bytes memory quote = quoteFor(f);
        vm.expectRevert(bytes("EnclaveRegistry: TCB status not accepted"));
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
    }

    function test_routeA_admit_refusesDebugTd() public {
        allowRole(INFERENCE, composeHash);
        TdxOutputBuilder.Fields memory f = tdFields(gateway, INFERENCE, composeHash);
        f.tdAttributes = bytes8(hex"0100001000000000");
        bytes memory quote = quoteFor(f);
        vm.expectRevert(bytes("EnclaveRegistry: TD in debug mode"));
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
    }

    function test_routeA_admit_refusesConfigIdWithoutComposeHash() public {
        allowRole(INFERENCE, composeHash);
        TdxOutputBuilder.Fields memory f = tdFields(gateway, INFERENCE, composeHash);
        f.mrConfigId = new bytes(48);
        bytes memory quote = quoteFor(f);
        vm.expectRevert(bytes("EnclaveRegistry: no compose hash in MRCONFIGID"));
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
    }

    function test_routeA_admit_refusedWhenRouteIsOff() public {
        vm.prank(platform);
        registry.setDcapVerifier(address(0));
        vm.expectRevert(bytes("EnclaveRegistry: route A is off"));
        registry.admit(hex"00", INFERENCE, gateway, hpkeOf(gateway));
    }

    // ---------------------------------------------------------------- route C

    function test_routeC_admitAttested_admitsForTheRole() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, imageId);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.prank(operator);
        uint64 expiresAt = registry.admitAttested(a, sig);
        assertEq(expiresAt, a.expiresAt);
        assertTrue(registry.isAdmitted(gateway, INFERENCE));
        IEnclaveRegistry.Admission memory stored = registry.admissionOf(gateway, INFERENCE);
        assertEq(stored.route, registry.ROUTE_VERIFIER());
        assertEq(stored.hcsTopic, a.hcsTopic);
        assertEq(stored.hcsSequence, a.hcsSequence);
        assertEq(stored.quoteHash, a.quoteHash);
    }

    function test_routeC_admitAttested_refusesBadSignature() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, imageId);
        (, uint256 strangerPk) = makeAddrAndKey("not a verifier");
        bytes memory forged = signAdmission(a, strangerPk);
        vm.expectRevert(bytes("EnclaveRegistry: not signed by an allowed verifier"));
        registry.admitAttested(a, forged);
        vm.expectRevert(bytes("EnclaveRegistry: not signed by an allowed verifier"));
        registry.admitAttested(a, hex"1234");
    }

    function test_routeC_admitAttested_refusesTamperedAdmission() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, imageId);
        bytes memory sig = signAdmission(a, verifierPk);
        a.key = makeAddr("attacker key");
        vm.expectRevert(bytes("EnclaveRegistry: not signed by an allowed verifier"));
        registry.admitAttested(a, sig);
    }

    function test_routeC_admitAttested_refusesRemovedVerifier() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, imageId);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.prank(platform);
        registry.setVerifier(verifierSigner, false);
        vm.expectRevert(bytes("EnclaveRegistry: not signed by an allowed verifier"));
        registry.admitAttested(a, sig);
    }

    function test_routeC_admitAttested_refusesReplay() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, imageId);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.startPrank(operator);
        registry.admitAttested(a, sig);
        vm.expectRevert(bytes("EnclaveRegistry: admission already used"));
        registry.admitAttested(a, sig);
        vm.stopPrank();
    }

    function test_routeC_admitAttested_refusesBadExpiry() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, imageId);
        a.expiresAt = uint64(block.timestamp + 8 days + 1);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.expectRevert(bytes("EnclaveRegistry: bad expiry"));
        registry.admitAttested(a, sig);
        a.expiresAt = uint64(block.timestamp);
        sig = signAdmission(a, verifierPk);
        vm.expectRevert(bytes("EnclaveRegistry: bad expiry"));
        registry.admitAttested(a, sig);
    }

    /// I14 in route C too: an image whose system image was disallowed is refused.
    function test_I14_admitAttested_refusesImageOnDisallowedSystemImage() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        vm.prank(platform);
        registry.disallowOs(osId);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, imageId);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.expectRevert(bytes("EnclaveRegistry: image not allowed for this role"));
        registry.admitAttested(a, sig);
    }

    function test_routeC_admitAttested_refusesUnknownImage() public {
        allowRole(INFERENCE, composeHash);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, keccak256("unknown image"));
        bytes memory sig = signAdmission(a, verifierPk);
        vm.expectRevert(bytes("EnclaveRegistry: image not allowed for this role"));
        registry.admitAttested(a, sig);
    }

    // ---------------------------------------------------------------- expiry, renewal, revocation

    function test_expiry_after8Days() public {
        allowRole(INFERENCE, composeHash);
        uint64 expiresAt = admitA(gateway, INFERENCE, composeHash);
        assertEq(expiresAt, block.timestamp + 8 days);
        vm.warp(expiresAt - 1);
        assertTrue(registry.isAdmitted(gateway, INFERENCE));
        vm.warp(expiresAt);
        assertFalse(registry.isAdmitted(gateway, INFERENCE));
        assertTrue(registry.wasAdmitted(gateway, INFERENCE), "the history stays");
    }

    function test_renew_byTheOperatorExtendsTheAdmission() public {
        allowRole(INFERENCE, composeHash);
        admitA(gateway, INFERENCE, composeHash);
        vm.warp(block.timestamp + 7 days);
        uint64 renewed = admitA(gateway, INFERENCE, composeHash);
        assertEq(renewed, block.timestamp + 8 days);
        vm.warp(block.timestamp + 5 days);
        assertTrue(registry.isAdmitted(gateway, INFERENCE));
    }

    /// A renewal carries its own proof, so anyone can send it; it changes no right over the key.
    function test_renew_anyoneCanSendAFreshProof() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        admitA(gateway, INFERENCE, composeHash);
        vm.prank(platform);
        registry.setOperator(gateway, operator);
        vm.warp(block.timestamp + 1 days);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, imageId);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.prank(makeAddr("someone else"));
        registry.admitAttested(a, sig);
        assertEq(registry.admissionOf(gateway, INFERENCE).expiresAt, a.expiresAt);
        assertEq(registry.operatorOf(gateway), operator, "the operator is unchanged");
    }

    // ---------------------------------------------------------------- REGISTRY-2: renewals need a new proof

    function test_REGISTRY2_aQuoteAdmitsOnlyOnce() public {
        allowRole(INFERENCE, composeHash);
        bytes memory quote = quoteFor(tdFields(gateway, INFERENCE, composeHash));
        vm.prank(operator);
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
        assertTrue(registry.quoteUsed(registry.quoteKey(quote)));
        vm.warp(block.timestamp + 7 days);
        vm.prank(operator);
        vm.expectRevert(bytes("EnclaveRegistry: quote already used"));
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
    }

    /// Automata's verifier ignores bytes after the auth data and accepts (r, n - s): the mock answers those
    /// variants as it would. None of them is a new quote.
    function test_REGISTRY2_aPaddedOrMalleatedQuoteDoesNotReadmit() public {
        TdxOutputBuilder.Fields memory f = tdFields(gateway, INFERENCE, composeHash);
        allowRole(INFERENCE, composeHash);
        bytes memory quote = quoteFor(f);
        vm.prank(operator);
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
        vm.warp(block.timestamp + 9 days);
        assertFalse(registry.isAdmitted(gateway, INFERENCE));

        bytes memory padded = abi.encodePacked(quote, hex"00");
        dcap.setResult(padded, true, TdxOutputBuilder.output(f));
        vm.prank(makeAddr("anyone"));
        vm.expectRevert(bytes("EnclaveRegistry: quote already used"));
        registry.admit(padded, INFERENCE, gateway, hpkeOf(gateway));

        bytes memory flipped = withHighS(quote);
        dcap.setResult(flipped, true, TdxOutputBuilder.output(f));
        vm.prank(makeAddr("anyone"));
        vm.expectRevert(bytes("EnclaveRegistry: quote already used"));
        registry.admit(flipped, INFERENCE, gateway, hpkeOf(gateway));

        // A new quote of the same TD (same report, new signature r) renews.
        vm.prank(operator);
        registry.admit(quoteFor(f), INFERENCE, gateway, hpkeOf(gateway));
        assertTrue(registry.isAdmitted(gateway, INFERENCE));
    }

    function test_REGISTRY2_quoteKeyCoversTheSignedPartAndROnly() public view {
        bytes memory q4 = vectorQuote(4);
        // The vector shared with the sdk's quoteKey test (packages/sdk/test/contracts/quoteKey.test.ts).
        assertEq(registry.quoteKey(q4), VECTOR_V4_DIGEST);
        assertEq(registry.quoteKey(q4), keccak256(abi.encodePacked(slice(q4, 0, 632), slice(q4, 636, 668))));
        bytes memory q5 = vectorQuote(5);
        assertEq(registry.quoteKey(q5), keccak256(abi.encodePacked(slice(q5, 0, 638), slice(q5, 642, 674))));
        assertEq(registry.quoteKey(q5), VECTOR_V5_DIGEST);
        // The auth data size, s and everything after r do not count.
        assertEq(registry.quoteKey(abi.encodePacked(withHighS(q4), hex"deadbeef")), registry.quoteKey(q4));
    }

    function test_REGISTRY2_quoteKeyRefusesAShortOrUnknownQuote() public {
        vm.expectRevert(bytes("TdxQuote: quote too short"));
        registry.quoteKey(slice(rawQuote(4, keccak256("v")), 0, 699));
        bytes memory q3 = rawQuote(4, keccak256("v"));
        q3[0] = 0x03;
        vm.expectRevert(bytes("TdxQuote: unsupported quote version"));
        registry.quoteKey(q3);
    }

    /// @notice The shared vector: 800 bytes, byte i = (7i + 3) mod 256, then the version (LE) in bytes 0..1
    /// and, for v5, body type 3 and body size 584 (LE) in bytes 48..53.
    function vectorQuote(uint16 version) internal pure returns (bytes memory q) {
        q = new bytes(800);
        for (uint256 i; i < 800; ++i) q[i] = bytes1(uint8((7 * i + 3) % 256));
        q[0] = bytes1(uint8(version));
        q[1] = 0x00;
        if (version == 5) {
            q[48] = 0x03;
            q[49] = 0x00;
            q[50] = 0x48;
            q[51] = 0x02;
            q[52] = 0x00;
            q[53] = 0x00;
        }
    }

    bytes32 internal constant VECTOR_V4_DIGEST = 0x0dc8c5effd230604ec5c9b1646ff0894b900ac2434d2e86a5990848f3e757d3b;
    bytes32 internal constant VECTOR_V5_DIGEST = 0x4e6f54568dfa2fc4931d7cb844632b93715ac7248be146cd710f82e9d45f7043;

    /// @notice `quote` with its signature's s replaced by n - s (a v4 quote: s at 668..700).
    function withHighS(bytes memory quote) internal pure returns (bytes memory out) {
        uint256 n = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;
        out = bytes.concat(quote);
        uint256 sValue;
        assembly {
            sValue := mload(add(add(out, 32), 668))
        }
        uint256 flipped = n - (sValue % n);
        assembly {
            mstore(add(add(out, 32), 668), flipped)
        }
    }

    function slice(bytes memory b, uint256 from, uint256 to) internal pure returns (bytes memory out) {
        out = new bytes(to - from);
        for (uint256 i; i < out.length; ++i) out[i] = b[from + i];
    }

    function test_REGISTRY2_aRouteCAdmissionOfAnUsedQuoteIsRefused() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, imageId);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.prank(operator);
        registry.admitAttested(a, sig);
        a.expiresAt -= 1 hours; // another signed admission of the same quote
        sig = signAdmission(a, verifierPk);
        vm.prank(operator);
        vm.expectRevert(bytes("EnclaveRegistry: quote already used"));
        registry.admitAttested(a, sig);
    }

    function test_REGISTRY2_anOlderSignedAdmissionCannotReplaceANewerOne() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        EnclaveRegistry.AttestedAdmission memory older = attested(gateway, INFERENCE, imageId);
        older.expiresAt = uint64(block.timestamp + 1 days);
        older.quoteHash = keccak256("older quote");
        bytes memory olderSig = signAdmission(older, verifierPk);
        EnclaveRegistry.AttestedAdmission memory newer = attested(gateway, INFERENCE, imageId);
        bytes memory newerSig = signAdmission(newer, verifierPk);

        vm.startPrank(operator);
        registry.admitAttested(newer, newerSig);
        vm.expectRevert(bytes("EnclaveRegistry: an older admission cannot replace a newer one"));
        registry.admitAttested(older, olderSig);
        vm.stopPrank();
        assertEq(registry.admissionOf(gateway, INFERENCE).expiresAt, newer.expiresAt);
    }

    // ---------------------------------------------------------------- REGISTRY-4: one registry per admission

    /// The team redeploys the registry and trusts the same verifier key: an admission signed for the old one
    /// (a key since revoked there) does not work on the new one.
    function test_REGISTRY4_aSignedAdmissionDoesNotReplayOnAnotherDeployment() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        EnclaveRegistry.AttestedAdmission memory a = attested(gateway, INFERENCE, imageId);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.prank(operator);
        registry.admitAttested(a, sig);
        vm.prank(platform);
        registry.revoke(gateway);

        EnclaveRegistry fresh = new EnclaveRegistry(platform);
        vm.startPrank(platform);
        fresh.setVerifier(verifierSigner, true);
        fresh.allowOs(mrTd, rtMr1, rtMr2);
        fresh.allowImage(INFERENCE, mrTd, rtMr0, rtMr1, rtMr2, composeHash);
        vm.stopPrank();
        vm.prank(makeAddr("anyone"));
        vm.expectRevert(bytes("EnclaveRegistry: admission signed for another registry"));
        fresh.admitAttested(a, sig);
        assertFalse(fresh.isAdmitted(gateway, INFERENCE));
    }

    // ---------------------------------------------------------------- REGISTRY-5: no silent comeback

    function test_REGISTRY5_reallowingAnImageDoesNotBringBackOldAdmissions() public {
        bytes32 imageId = allowRole(INFERENCE, composeHash);
        admitA(gateway, INFERENCE, composeHash);
        vm.startPrank(platform);
        registry.disallowImage(INFERENCE, imageId);
        registry.allowImage(INFERENCE, mrTd, rtMr0, rtMr1, rtMr2, composeHash);
        vm.stopPrank();
        assertFalse(registry.isAdmitted(gateway, INFERENCE), "cut off machines stay cut off");
        // A new proof admits it again.
        admitA(gateway, INFERENCE, composeHash);
        assertTrue(registry.isAdmitted(gateway, INFERENCE));
    }

    function test_REGISTRY5_reallowingASystemImageDoesNotBringBackOldAdmissions() public {
        allowRole(INFERENCE, composeHash);
        admitA(gateway, INFERENCE, composeHash);
        vm.startPrank(platform);
        registry.disallowOs(osId);
        registry.allowOs(mrTd, rtMr1, rtMr2);
        vm.stopPrank();
        assertFalse(registry.isAdmitted(gateway, INFERENCE));
        assertEq(registry.osEpoch(osId), 1);
        admitA(gateway, INFERENCE, composeHash);
        assertTrue(registry.isAdmitted(gateway, INFERENCE));
    }

    // ---------------------------------------------------------------- REGISTRY-1: no operator slot to squat

    /// The quote is public (the machine serves it on /attestation). An attacker sends it first: the key is
    /// admitted (the attacker did the operator's job), but the attacker gets no right over it and cannot revoke it.
    function test_REGISTRY1_sendingAPublicQuoteFirstGivesNoRightOverTheKey() public {
        allowRole("fleet-host", composeHash);
        bytes memory quote = quoteFor(tdFields(gateway, "fleet-host", composeHash));
        address attacker = makeAddr("attacker");
        vm.prank(attacker);
        registry.admit(quote, "fleet-host", gateway, hpkeOf(gateway));
        assertTrue(registry.isAdmitted(gateway, "fleet-host"));
        assertEq(registry.operatorOf(gateway), address(0));

        vm.prank(attacker);
        vm.expectRevert(bytes("EnclaveRegistry: only the platform, the operator or the key can revoke"));
        registry.revoke(gateway);
        vm.prank(attacker);
        vm.expectRevert(bytes("EnclaveRegistry: only the platform or the key names its operator"));
        registry.setOperator(gateway, attacker);

        // The real operator, named by the platform, renews with a fresh quote and can revoke.
        vm.prank(platform);
        registry.setOperator(gateway, operator);
        vm.warp(block.timestamp + 1 days);
        admitA(gateway, "fleet-host", composeHash);
        assertTrue(registry.isAdmitted(gateway, "fleet-host"));
        assertFalse(registry.isRevoked(gateway));
    }

    function test_REGISTRY1_theKeyCanNameItsOperator() public {
        allowRole(INFERENCE, composeHash);
        admitA(gateway, INFERENCE, composeHash);
        vm.expectEmit(address(registry));
        emit EnclaveRegistry.OperatorSet(gateway, operator, gateway);
        vm.prank(gateway);
        registry.setOperator(gateway, operator);
        assertEq(registry.operatorOf(gateway), operator);
    }

    function test_revoke_byPlatformEndsAdmissionForGood() public {
        allowRole(INFERENCE, composeHash);
        admitA(gateway, INFERENCE, composeHash);
        vm.expectEmit(address(registry));
        emit EnclaveRegistry.EnclaveRevoked(gateway, platform);
        vm.prank(platform);
        registry.revoke(gateway);
        assertFalse(registry.isAdmitted(gateway, INFERENCE));
        assertTrue(registry.isRevoked(gateway));

        bytes memory quote = quoteFor(tdFields(gateway, INFERENCE, composeHash));
        vm.prank(operator);
        vm.expectRevert(bytes("EnclaveRegistry: key revoked"));
        registry.admit(quote, INFERENCE, gateway, hpkeOf(gateway));
    }

    function test_revoke_byOperatorAndByTheKey() public {
        allowRole(INFERENCE, composeHash);
        admitA(gateway, INFERENCE, composeHash);
        vm.prank(platform);
        registry.setOperator(gateway, operator);
        vm.prank(operator);
        registry.revoke(gateway);
        assertTrue(registry.isRevoked(gateway));

        address other = makeAddr("other machine");
        admitA(other, INFERENCE, composeHash);
        vm.prank(other);
        registry.revoke(other);
        assertFalse(registry.isAdmitted(other, INFERENCE));
    }

    function test_revoke_refusedForAStranger() public {
        allowRole(INFERENCE, composeHash);
        admitA(gateway, INFERENCE, composeHash);
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(bytes("EnclaveRegistry: only the platform, the operator or the key can revoke"));
        registry.revoke(gateway);
    }

    function test_oneKeyCanHoldTwoRoles() public {
        allowRole(INFERENCE, composeHash);
        allowRole("fleet-host", composeHash);
        admitA(gateway, INFERENCE, composeHash);
        admitA(gateway, "fleet-host", composeHash);
        assertTrue(registry.isAdmitted(gateway, INFERENCE));
        assertTrue(registry.isAdmitted(gateway, "fleet-host"));
    }

    // ---------------------------------------------------------------- I13 at the gate: skill images

    /// I13: the platform can only allow, for `skill:<id>`, the image the verifier built and approved.
    function test_I13_allowImage_skillRoleNeedsTheVerifierBuiltImage() public {
        SkillRegistry skills = new SkillRegistry(platform);
        address skillVerifier = makeAddr("skill verifier");
        vm.startPrank(platform);
        skills.setVerifier(skillVerifier);
        registry.setSkillRegistry(address(skills));
        vm.stopPrank();

        bytes32 imageId = registry.computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composeHash);
        address creator = makeAddr("creator");
        vm.prank(creator);
        skills.publish(
            SkillRegistry.Publication("video-cut", "1.0.0", keccak256("manifest"), keccak256("package"), imageId, 50_000, 8500, 1000, 500)
        );

        vm.prank(platform);
        vm.expectRevert(bytes("EnclaveRegistry: skill image not built and approved by the verifier"));
        registry.allowImage("skill:video-cut", mrTd, rtMr0, rtMr1, rtMr2, composeHash);

        vm.prank(skillVerifier);
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, keccak256("report"), imageId, keccak256("package"));
        assertEq(allowRole("skill:video-cut", composeHash), imageId);

        vm.prank(platform);
        vm.expectRevert(bytes("EnclaveRegistry: skill image not built and approved by the verifier"));
        registry.allowImage("skill:video-cut", mrTd, rtMr0, rtMr1, rtMr2, devBoxComposeHash);
    }

    function test_I13_allowImage_skillRoleRefusedWithoutSkillRegistry() public {
        vm.prank(platform);
        vm.expectRevert(bytes("EnclaveRegistry: skill image not built and approved by the verifier"));
        registry.allowImage("skill:video-cut", mrTd, rtMr0, rtMr1, rtMr2, composeHash);
    }

    // ---------------------------------------------------------------- helpers exposed for the other lanes

    function test_reportDataFor_isSha256OfKeyHpkeRole() public view {
        bytes32 hpke = hpkeOf(gateway);
        assertEq(registry.reportDataFor(gateway, hpke, INFERENCE), sha256(abi.encodePacked(gateway, hpke, INFERENCE)));
    }

    function test_roleIdOf_isKeccakOfTheRoleString() public view {
        assertEq(registry.roleIdOf("fleet-host"), keccak256("fleet-host"));
    }
}
