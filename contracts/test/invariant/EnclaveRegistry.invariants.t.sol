// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {EnclaveRegistry} from "../../src/EnclaveRegistry.sol";
import {ReachDriver} from "./ReachDriver.sol";
import {RegistryHandler} from "./RegistryHandler.sol";

/// @notice The checks of the registry invariants, shared by the fuzzing suite and the reach test.
abstract contract RegistryInvariantChecks is Test {
    RegistryHandler internal handler;
    EnclaveRegistry internal registry;

    function _deployHandler() internal {
        handler = new RegistryHandler();
        handler.setUp();
        registry = EnclaveRegistry(handler.registryAddress());
    }

    function _selectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](14);
        s[0] = RegistryHandler.admitAttested.selector;
        s[1] = RegistryHandler.replayAttested.selector;
        s[2] = RegistryHandler.admitQuote.selector;
        s[3] = RegistryHandler.revoke.selector;
        s[4] = RegistryHandler.setOperator.selector;
        s[5] = RegistryHandler.platformImage.selector;
        s[6] = RegistryHandler.platformOs.selector;
        s[7] = RegistryHandler.platformVerifier.selector;
        s[8] = RegistryHandler.platformValidity.selector;
        s[9] = RegistryHandler.intruderSettings.selector;
        s[10] = RegistryHandler.warp.selector;
        // Admissions are drawn three times as often: they are what the invariants are about.
        s[11] = RegistryHandler.admitAttested.selector;
        s[12] = RegistryHandler.admitQuote.selector;
        s[13] = RegistryHandler.admitAttested.selector;
    }

    function _noViolation(uint256 kind) internal view {
        assertEq(handler.violations(kind), 0, handler.firstViolation());
    }

    /// A quote (route A: its `quoteKey`; route C: the `quoteHash` the verifier signed) admits at most once, and a
    /// signed admission is used once.
    function _check_aQuoteAdmitsAtMostOnce() internal view {
        _noViolation(0);
        bytes32[] memory hashes = handler.quoteHashes();
        for (uint256 i; i < hashes.length; ++i) {
            assertEq(handler.admissionsOfQuote(hashes[i]), 1, "a quote admitted more than once");
            assertTrue(registry.quoteUsed(hashes[i]), "an admitting quote is not marked used");
        }
    }

    /// `isAdmitted` and `isAdmittedIgnoringExpiry` answer exactly what the model says, for every key and role:
    /// false after a revocation (for good) or a disallowed image or system image (until a fresh admission),
    /// false after expiry (only `isAdmitted`), true otherwise. Both directions: nothing admitted that should
    /// not be, nothing refused that should be admitted.
    function _check_isAdmittedFollowsRevocationsAndDisallows() internal view {
        _noViolation(4);
        for (uint256 k; k < handler.KEYS(); ++k) {
            address key = handler.keyAt(k);
            assertEq(registry.isRevoked(key), handler.ghostRevoked(k), "revoked");
            for (uint256 r; r < handler.ROLES(); ++r) {
                string memory role = handler.roleAt(r);
                (bool now_, bool ignoringExpiry,) = handler.expected(k, r);
                assertEq(registry.isAdmitted(key, role), now_, "isAdmitted differs from the model");
                assertEq(
                    registry.isAdmittedIgnoringExpiry(key, keccak256(bytes(role))),
                    ignoringExpiry,
                    "isAdmittedIgnoringExpiry"
                );
                if (handler.ghostRevoked(k)) {
                    assertFalse(registry.isAdmitted(key, role), "a revoked key is admitted");
                    assertFalse(
                        registry.isAdmittedIgnoringExpiry(key, keccak256(bytes(role))), "a revoked key still counts"
                    );
                }
            }
        }
    }

    /// An admission never replaces one that ends later: the recorded expiry only grows.
    function _check_anAdmissionNeverReplacesALaterOne() internal view {
        _noViolation(1);
        for (uint256 k; k < handler.KEYS(); ++k) {
            for (uint256 r; r < handler.ROLES(); ++r) {
                (,, uint64 expiresAt) = handler.expected(k, r);
                if (expiresAt == 0) continue;
                assertEq(registry.admissionOf(handler.keyAt(k), handler.roleAt(r)).expiresAt, expiresAt, "expiry");
            }
        }
    }

    /// Only the platform, the key or its named operator revoke; only the platform or the key name the operator;
    /// only the platform changes a platform setting.
    function _check_onlyThePlatformTheKeyOrItsOperatorRevoke() internal view {
        _noViolation(2);
        _noViolation(3);
        _noViolation(5);
        for (uint256 k; k < handler.KEYS(); ++k) {
            assertEq(registry.operatorOf(handler.keyAt(k)), handler.ghostOperator(k), "operator");
        }
    }

    function _checkAll() internal view {
        _check_aQuoteAdmitsAtMostOnce();
        _check_isAdmittedFollowsRevocationsAndDisallows();
        _check_anAdmissionNeverReplacesALaterOne();
        _check_onlyThePlatformTheKeyOrItsOperatorRevoke();
    }
}

/// @notice Stateful invariants of `EnclaveRegistry`, checked after every call of a random sequence of
/// `RegistryHandler` actions (routes A and C, renewals, revocations, image and system image changes).
contract EnclaveRegistryInvariantTest is RegistryInvariantChecks {
    function setUp() public {
        _deployHandler();
        targetSelector(FuzzSelector(address(handler), _selectors()));
        targetContract(address(handler));
    }

    function invariant_aQuoteAdmitsAtMostOnce() public view {
        _check_aQuoteAdmitsAtMostOnce();
    }

    function invariant_isAdmittedFollowsRevocationsAndDisallows() public view {
        _check_isAdmittedFollowsRevocationsAndDisallows();
    }

    function invariant_anAdmissionNeverReplacesALaterOne() public view {
        _check_anAdmissionNeverReplacesALaterOne();
    }

    function invariant_onlyThePlatformTheKeyOrItsOperatorRevoke() public view {
        _check_onlyThePlatformTheKeyOrItsOperatorRevoke();
    }
}

/// @notice The registry handler under a fixed pseudo-random sequence (20 runs of 60 calls, every invariant
/// checked after every call): it must reach admissions by both routes, renewals, revocations and disallows.
contract EnclaveRegistryHandlerReachTest is RegistryInvariantChecks, ReachDriver {
    function setUp() public {
        _deployHandler();
    }

    function checkAllNow() external view override {
        _checkAll();
    }

    function _boolArgs(bytes4 selector) internal pure override returns (uint256) {
        if (selector == RegistryHandler.platformImage.selector) return 1 << 2;
        if (selector == RegistryHandler.platformOs.selector) return 1 << 1;
        if (selector == RegistryHandler.platformVerifier.selector) return 1;
        return 0;
    }

    function _reachedThisRun() internal view override returns (uint256[] memory r) {
        r = new uint256[](5);
        r[0] = handler.reachedAdmitC();
        r[1] = handler.reachedAdmitA();
        r[2] = handler.reachedRenewals();
        r[3] = handler.reachedRevocations();
        r[4] = handler.reachedDisallows();
    }

    function test_theHandlerReachesAdmissionsRenewalsRevocationsAndDisallows() public {
        bytes4[] memory selectors = _selectors();
        Outcome memory out = _drive(address(handler), selectors, 20, 60, "registry reach");
        string[] memory names = new string[](11);
        names[0] = "admitAttested";
        names[1] = "replayAttested";
        names[2] = "admitQuote";
        names[3] = "revoke";
        names[4] = "setOperator";
        names[5] = "platformImage";
        names[6] = "platformOs";
        names[7] = "platformVerifier";
        names[8] = "platformValidity";
        names[9] = "intruderSettings";
        names[10] = "warp";
        _print(selectors, names, out);
        uint256[] memory r = out.reached;
        console.log("reached: route C, route A, renewals", r[0], r[1], r[2]);
        console.log("reached: revocations, disallows", r[3], r[4]);
        // Measured on 4/12: 62 route C, 81 route A, 29 renewals, 12 revocations, 21 disallows (half kept as margin).
        assertGe(r[0], 30, "route C admissions");
        assertGe(r[1], 40, "route A admissions");
        assertGe(r[2], 15, "renewals");
        assertGe(r[3], 6, "revocations");
        assertGe(r[4], 10, "image or system image disallows");
        assertEq(out.ok[1], 0, "a replayed admission was accepted");
        assertGt(out.refused[1], 40, "replays tried");
    }
}
