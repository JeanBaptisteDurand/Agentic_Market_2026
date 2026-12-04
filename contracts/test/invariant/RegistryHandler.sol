// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EnclaveRegistry} from "../../src/EnclaveRegistry.sol";
import {RegistryFixture} from "../utils/RegistryFixture.sol";

/// @notice Stateful fuzzing handler of `EnclaveRegistry` (spec S1 § 1, I14): admissions by route C (signed by a
/// verifier: valid, replayed, stale, too long, for another registry, by a verifier not allowed) and by route A
/// (a quote verified by the DCAP mock: fresh or replayed), renewals, revocations by every kind of caller, image
/// and system image allow/disallow, verifier and validity changes, operator naming, time.
///
/// The handler keeps a model of what should be admitted ("ghost"), updated only from successful calls, and
/// counts violations (never reverts on one: a revert is a refusal for the fuzzer). Two roles, six keys, three
/// images on two system images.
contract RegistryHandler is RegistryFixture {
    uint256 internal constant V_QUOTE = 0;
    uint256 internal constant V_REPLACE = 1;
    uint256 internal constant V_REVOKER = 2;
    uint256 internal constant V_OPERATOR = 3;
    uint256 internal constant V_ADMISSION = 4;
    uint256 internal constant V_UNAUTHORIZED = 5;
    uint256 public constant KINDS = 6;

    uint256[KINDS] internal _violations;
    string public firstViolation;

    uint256 public constant KEYS = 6;
    uint256 public constant ROLES = 2;
    uint256 public constant IMAGES = 3;

    address[KEYS] internal keys;
    string[ROLES] internal roles;
    bytes32[IMAGES] internal imageIds;
    bytes32[IMAGES] internal composes;
    uint8[IMAGES] internal osOfImg;
    bytes32[2] internal osIds;
    bytes32 internal unknownImage = keccak256("an image the platform never allowed");

    // the second system image
    bytes internal mrTd2;
    bytes internal rtMr1b;
    bytes internal rtMr2b;

    address internal verifier2;
    uint256 internal verifier2Pk;
    address internal rogueVerifier;
    uint256 internal roguePk;
    address[2] internal operators;
    address internal stranger = makeAddr("stranger");

    // ---------------------------------------------------------------- ghost model
    struct Adm {
        bool admitted;
        uint8 img;
        uint64 expiresAt;
        uint64 imgEpochAt;
        uint64 osEpochAt;
    }

    mapping(uint256 key => mapping(uint256 role => Adm)) internal gAdm;
    mapping(uint256 role => mapping(uint256 img => bool)) internal gImageAllowed;
    mapping(uint256 role => mapping(uint256 img => uint64)) internal gImageEpoch;
    bool[2] internal gOsAllowed;
    uint64[2] internal gOsEpoch;
    mapping(address key => bool) internal gRevoked;
    mapping(address key => address) internal gOperator;
    mapping(address signer => bool) internal gVerifier;
    uint64 internal gValidity;

    mapping(bytes32 quoteHash => uint256) public admissionsOfQuote;
    bytes32[] internal _quoteHashes;
    bytes[] internal _usedQuotes;
    bytes[] internal _usedAdmissions;
    bytes[] internal _usedSignatures;
    uint256 internal _nonce;

    // reach
    uint256 public reachedAdmitC;
    uint256 public reachedAdmitA;
    uint256 public reachedRenewals;
    uint256 public reachedRevocations;
    uint256 public reachedDisallows;

    function setUp() public override {
        RegistryFixture.setUp();
        for (uint256 i; i < KEYS; ++i) {
            keys[i] = makeAddr(string.concat("machine key ", vm.toString(i)));
        }
        roles = ["fleet-host", "inference"];
        (verifier2, verifier2Pk) = makeAddrAndKey("second verifier");
        (rogueVerifier, roguePk) = makeAddrAndKey("verifier never allowed");
        operators = [operator, makeAddr("second operator")];

        mrTd2 = m48("mrtd dstack-0.6.6 second build");
        rtMr1b = m48("rtmr1 second build");
        rtMr2b = m48("rtmr2 second build");
        vm.prank(platform);
        bytes32 os2 = registry.allowOs(mrTd2, rtMr1b, rtMr2b);
        osIds = [osId, os2];

        composes = [composeHash, sha256("app-compose.json of the second service"), sha256("compose on the second OS")];
        osOfImg = [0, 0, 1];
        for (uint256 img; img < IMAGES; ++img) {
            imageIds[img] = _computeImage(img);
        }
        for (uint256 r; r < ROLES; ++r) {
            for (uint256 img; img < IMAGES; ++img) {
                if (r == 1 && img == 2) continue; // the second OS image is for fleet-host only at the start
                _allowImage(r, img);
                gImageAllowed[r][img] = true;
            }
        }
        gOsAllowed = [true, true];
        gVerifier[verifierSigner] = true;
        gValidity = registry.validity();
    }

    // ================================================================ admissions

    /// @notice Route C: a signed admission, valid most of the time, or replayed quote, stale, too long, for
    /// another registry, or signed by a verifier that is not allowed (now or ever).
    function admitAttested(
        uint256 keySeed,
        uint256 roleSeed,
        uint256 imgSeed,
        uint256 expirySeed,
        uint256 signerSeed,
        uint256 senderSeed
    ) external {
        uint256 k = keySeed % KEYS;
        uint256 r = roleSeed % ROLES;
        uint256 img = imgSeed % 8 == 7 ? IMAGES : imgSeed % IMAGES; // IMAGES = an unknown image
        EnclaveRegistry.AttestedAdmission memory a;
        a.key = keys[k];
        a.role = roles[r];
        a.hpkeKey = hpkeOf(keys[k]);
        a.imageId = img == IMAGES ? unknownImage : imageIds[img];
        a.quoteHash = (expirySeed % 5 == 0 && _quoteHashes.length != 0)
            ? _quoteHashes[(expirySeed >> 3) % _quoteHashes.length]
            : keccak256(abi.encode("fresh quote", ++_nonce));
        a.hcsTopic = 7_001_001;
        a.hcsSequence = uint64(_nonce);
        uint256 e = (expirySeed >> 8) % 10;
        if (e == 0) a.expiresAt = uint64(block.timestamp - bound(expirySeed >> 16, 0, 1 days));
        else if (e == 1) a.expiresAt = uint64(block.timestamp + gValidity + bound(expirySeed >> 16, 1, 1 days));
        else if (e < 6) a.expiresAt = uint64(block.timestamp + bound(expirySeed >> 16, gValidity / 2, gValidity));
        else a.expiresAt = uint64(block.timestamp + bound(expirySeed >> 16, 1, gValidity));
        a.registry = signerSeed % 20 == 0 ? address(0xBEEF) : address(registry);
        uint256 s = (signerSeed >> 5) % 10;
        address signer = verifierSigner;
        uint256 pk = verifierPk;
        if (s == 7 || s == 8) (signer, pk) = (verifier2, verifier2Pk);
        if (s == 9) (signer, pk) = (rogueVerifier, roguePk);
        bytes memory sig = signAdmission(a, pk);

        vm.prank(_sender(senderSeed));
        uint64 expiresAt = registry.admitAttested(a, sig);

        if (!gVerifier[signer]) _flag(V_ADMISSION, "admitted on a signature of a verifier that is not allowed");
        if (a.registry != address(registry)) {
            _flag(V_ADMISSION, "admitted on an admission signed for another registry");
        }
        if (expiresAt != a.expiresAt || a.expiresAt <= block.timestamp || a.expiresAt > block.timestamp + gValidity) {
            _flag(V_ADMISSION, "admitted with an expiry in the past or beyond the validity");
        }
        _usedAdmissions.push(abi.encode(a));
        _usedSignatures.push(sig);
        _afterAdmission(k, r, img, a.quoteHash, a.expiresAt);
        ++reachedAdmitC;
    }

    /// @notice Sends again an admission that already admitted a key, as it was (any sender). Never admits twice.
    function replayAttested(uint256 idxSeed, uint256 senderSeed) external {
        uint256 n = _usedAdmissions.length;
        if (n == 0) revert("no admission yet");
        uint256 i = idxSeed % n;
        EnclaveRegistry.AttestedAdmission memory a = abi.decode(_usedAdmissions[i], (EnclaveRegistry.AttestedAdmission));
        bytes memory sig = _usedSignatures[i];
        vm.prank(_sender(senderSeed));
        registry.admitAttested(a, sig);
        _flag(V_QUOTE, "a signed admission admitted twice");
    }

    /// @notice Route A: a quote verified on chain (the DCAP mock), fresh or replayed, for an allowed compose or
    /// not, on the first system image.
    function admitQuote(uint256 keySeed, uint256 roleSeed, uint256 composeSeed, uint256 replaySeed, uint256 senderSeed)
        external
    {
        uint256 k = keySeed % KEYS;
        uint256 r = roleSeed % ROLES;
        uint256 img = composeSeed % 4 == 3 ? IMAGES : composeSeed % 2; // route A here: images 0 and 1, or unknown
        bytes memory quote;
        if (replaySeed % 4 == 0 && _usedQuotes.length != 0) {
            quote = _usedQuotes[(replaySeed >> 2) % _usedQuotes.length];
        } else {
            bytes32 compose = img == IMAGES ? sha256("a compose never allowed") : composes[img];
            quote = quoteFor(tdFields(keys[k], roles[r], compose));
        }
        bytes32 qh = registry.quoteKey(quote);
        vm.prank(_sender(senderSeed));
        uint64 expiresAt = registry.admit(quote, roles[r], keys[k], hpkeOf(keys[k]));
        if (expiresAt != uint64(block.timestamp) + gValidity) {
            _flag(V_ADMISSION, "route A expiry is not now + validity");
        }
        _usedQuotes.push(quote);
        _afterAdmission(k, r, img, qh, expiresAt);
        ++reachedAdmitA;
    }

    // ================================================================ operators and revocations

    /// @notice Revokes a key, as the platform, the key itself, its operator, another operator, a stranger or
    /// another key. Only the first three may.
    function revoke(uint256 keySeed, uint256 callerSeed) external {
        if (keySeed % 2 == 0) revert("skipped: revoke only now and then");
        uint256 k = (keySeed >> 1) % KEYS;
        address key = keys[k];
        address caller = _caller(callerSeed, key);
        vm.prank(caller);
        registry.revoke(key);
        if (caller != platform && caller != key && (caller != gOperator[key] || caller == address(0))) {
            _flag(V_REVOKER, "a key was revoked by someone who is not the platform, the key or its operator");
        }
        if (gRevoked[key]) _flag(V_REVOKER, "a key was revoked twice");
        gRevoked[key] = true;
        ++reachedRevocations;
    }

    /// @notice Names an operator of a key, as the platform, the key, or anyone else (refused).
    function setOperator(uint256 keySeed, uint256 operatorSeed, uint256 callerSeed) external {
        address key = keys[keySeed % KEYS];
        address op =
            operatorSeed % 4 == 3 ? address(0) : (operatorSeed % 4 == 2 ? stranger : operators[operatorSeed % 2]);
        address caller = _caller(callerSeed, key);
        vm.prank(caller);
        registry.setOperator(key, op);
        if (caller != platform && caller != key) {
            _flag(V_OPERATOR, "an operator was named by someone who is not the platform or the key");
        }
        gOperator[key] = op;
    }

    // ================================================================ the platform

    function platformImage(uint256 roleSeed, uint256 imgSeed, bool allow) external {
        uint256 r = roleSeed % ROLES;
        uint256 img = imgSeed % IMAGES;
        if (allow) {
            _allowImage(r, img);
            if (!gOsAllowed[osOfImg[img]]) _flag(V_ADMISSION, "an image was allowed on a system image that is not");
            gImageAllowed[r][img] = true;
        } else {
            if (imgSeed % 3 != 0) revert("skipped: disallow images now and then");
            vm.prank(platform);
            registry.disallowImage(roles[r], imageIds[img]);
            gImageAllowed[r][img] = false;
            ++gImageEpoch[r][img];
            ++reachedDisallows;
        }
    }

    function platformOs(uint256 osSeed, bool allow) external {
        uint256 o = osSeed % 2;
        if (allow) {
            vm.prank(platform);
            if (o == 0) registry.allowOs(mrTd, rtMr1, rtMr2);
            else registry.allowOs(mrTd2, rtMr1b, rtMr2b);
            gOsAllowed[o] = true;
        } else {
            if (osSeed % 8 != 0) revert("skipped: disallow system images rarely");
            vm.prank(platform);
            registry.disallowOs(osIds[o]);
            gOsAllowed[o] = false;
            ++gOsEpoch[o];
            ++reachedDisallows;
        }
    }

    function platformVerifier(bool allowed) external {
        vm.prank(platform);
        registry.setVerifier(verifier2, allowed);
        gVerifier[verifier2] = allowed;
    }

    function platformValidity(uint256 seed) external {
        uint64 v = uint64(bound(seed, 1 hours, 30 days));
        vm.prank(platform);
        registry.setValidity(v);
        gValidity = v;
    }

    /// @notice Anyone but the platform calls a platform setting: always refused.
    function intruderSettings(uint256 callerSeed, uint256 fnSeed) external {
        address caller = _caller(callerSeed, keys[callerSeed % KEYS]);
        if (caller == platform) caller = stranger;
        bytes memory data;
        uint256 fn = fnSeed % 8;
        if (fn == 0) {
            data = abi.encodeCall(EnclaveRegistry.allowOs, (m48("x"), m48("y"), m48("z")));
        } else if (fn == 1) {
            data = abi.encodeCall(EnclaveRegistry.disallowOs, (osIds[0]));
        } else if (fn == 2) {
            data = abi.encodeCall(EnclaveRegistry.allowImage, (roles[0], mrTd, rtMr0, rtMr1, rtMr2, composes[0]));
        } else if (fn == 3) {
            data = abi.encodeCall(EnclaveRegistry.disallowImage, (roles[0], imageIds[0]));
        } else if (fn == 4) {
            data = abi.encodeCall(EnclaveRegistry.setVerifier, (caller, true));
        } else if (fn == 5) {
            data = abi.encodeCall(EnclaveRegistry.setDcapVerifier, (caller));
        } else if (fn == 6) {
            data = abi.encodeCall(EnclaveRegistry.setValidity, (uint64(30 days)));
        } else {
            data = abi.encodeCall(EnclaveRegistry.setAcceptedTcbStatuses, (uint16(1)));
        }
        vm.prank(caller);
        (bool ok,) = address(registry).call(data);
        if (!ok) revert("refused, as expected");
        _flag(V_UNAUTHORIZED, "someone other than the platform changed a platform setting");
    }

    function warp(uint256 seed) external {
        vm.warp(block.timestamp + bound(seed, 1 minutes, 3 days));
    }

    // ================================================================ reads for the suite

    function violations(uint256 kind) external view returns (uint256) {
        return _violations[kind];
    }

    function registryAddress() external view returns (address) {
        return address(registry);
    }

    function keyAt(uint256 k) external view returns (address) {
        return keys[k];
    }

    function roleAt(uint256 r) external view returns (string memory) {
        return roles[r];
    }

    function quoteHashes() external view returns (bytes32[] memory) {
        return _quoteHashes;
    }

    /// @notice What the model says `isAdmitted` and `isAdmittedIgnoringExpiry` must answer now.
    function expected(uint256 k, uint256 r)
        public
        view
        returns (bool admittedNow, bool ignoringExpiry, uint64 expiresAt)
    {
        Adm memory a = gAdm[k][r];
        expiresAt = a.expiresAt;
        if (!a.admitted || gRevoked[keys[k]]) return (false, false, expiresAt);
        uint8 o = osOfImg[a.img];
        ignoringExpiry = gImageAllowed[r][a.img] && gOsAllowed[o] && a.imgEpochAt == gImageEpoch[r][a.img]
            && a.osEpochAt == gOsEpoch[o];
        admittedNow = ignoringExpiry && a.expiresAt > block.timestamp;
    }

    function ghostRevoked(uint256 k) external view returns (bool) {
        return gRevoked[keys[k]];
    }

    function ghostOperator(uint256 k) external view returns (address) {
        return gOperator[keys[k]];
    }

    // ================================================================ checks and helpers

    function _afterAdmission(uint256 k, uint256 r, uint256 img, bytes32 quoteHash, uint64 expiresAt) internal {
        if (admissionsOfQuote[quoteHash]++ != 0) _flag(V_QUOTE, "a quote admitted twice");
        else _quoteHashes.push(quoteHash);
        if (gRevoked[keys[k]]) _flag(V_ADMISSION, "a revoked key was admitted again");
        if (img == IMAGES || !gImageAllowed[r][img] || !gOsAllowed[osOfImg[img]]) {
            _flag(V_ADMISSION, "admitted with an image or system image that is not allowed");
            return;
        }
        Adm storage a = gAdm[k][r];
        if (a.admitted) {
            if (expiresAt < a.expiresAt) _flag(V_REPLACE, "an admission replaced one that ends later");
            ++reachedRenewals;
        }
        a.admitted = true;
        a.img = uint8(img);
        a.expiresAt = expiresAt;
        a.imgEpochAt = gImageEpoch[r][img];
        a.osEpochAt = gOsEpoch[osOfImg[img]];
    }

    function _flag(uint256 kind, string memory why) internal {
        ++_violations[kind];
        if (bytes(firstViolation).length == 0) firstViolation = why;
    }

    function _sender(uint256 seed) internal view returns (address) {
        uint256 c = seed % 4;
        if (c == 0) return operator;
        if (c == 1) return stranger;
        if (c == 2) return keys[(seed >> 2) % KEYS];
        return platform;
    }

    /// @dev The platform, the key, its operator now, another operator, a stranger or another key.
    function _caller(uint256 seed, address key) internal view returns (address) {
        uint256 c = seed % 6;
        if (c == 0) return platform;
        if (c == 1) return key;
        if (c == 2) return gOperator[key] == address(0) ? operators[(seed >> 3) % 2] : gOperator[key];
        if (c == 3) return operators[(seed >> 3) % 2];
        if (c == 4) return stranger;
        address other = keys[(seed >> 3) % KEYS];
        return other == key ? keys[((seed >> 3) + 1) % KEYS] : other;
    }

    function _computeImage(uint256 img) internal view returns (bytes32) {
        return osOfImg[img] == 0
            ? registry.computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composes[img])
            : registry.computeImageId(mrTd2, rtMr0, rtMr1b, rtMr2b, composes[img]);
    }

    function _allowImage(uint256 r, uint256 img) internal {
        vm.prank(platform);
        if (osOfImg[img] == 0) registry.allowImage(roles[r], mrTd, rtMr0, rtMr1, rtMr2, composes[img]);
        else registry.allowImage(roles[r], mrTd2, rtMr0, rtMr1b, rtMr2b, composes[img]);
    }
}
