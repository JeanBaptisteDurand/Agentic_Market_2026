// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {IAutomataDcapAttestation} from "./interfaces/IAutomataDcapAttestation.sol";
import {IERC8004Identity, IERC8004Validation} from "./interfaces/IERC8004.sol";
import {IEnclaveRegistry} from "./interfaces/IEnclaveRegistry.sol";
import {ISkillImageApprovals} from "./interfaces/ISkillImageApprovals.sol";
import {DcapOutput} from "./libraries/DcapOutput.sol";
import {TdxQuote} from "./libraries/TdxQuote.sol";
import {Eip712} from "./libraries/Eip712.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title EnclaveRegistry
/// @notice Says on Hedera: "this key belongs to a real Intel TDX machine that runs this exact software, on a
/// production system image, for this role, until this date" (spec S1 § 1).
///
/// - The platform (owner) allows system images (`allowOs`: MRTD, RTMR1, RTMR2 of dstack 0.6.6 production only)
///   and, per role, software images (`allowImage`: `imageId` = hash of MRTD, RTMR0, RTMR1, RTMR2 and the compose
///   hash). A "dev" system image is never allowed, and a compose with a `dev-box` has another hash (I14).
/// - A key is admitted for a role for 8 days, by one of two routes behind the same `isAdmitted(key, role)`:
///   route A (`admit`) verifies the Intel quote on chain with Automata's DCAP verifier; route C (`admitAttested`)
///   accepts an admission signed by an allowed verifier key, which checked the quote off chain and published it
///   on the HCS `machines` topic.
/// - Renewing is admitting again with a new quote (route A) or a new signed admission of a new quote (route C): a
///   quote is used once, and an admission never replaces one that ends later. Anyone can
///   send an admission or a renewal: the proof, not the sender, is what counts. Sending one gives no right.
/// - A key's operator (who may revoke it, with the platform and the key itself) is named by the platform or by
///   the key, never by being the first to send the key's quote (a public quote could be sent by anyone).
/// - (P1) `answerValidation` writes the ERC-8004 verdict of an admitted machine, as the validator.
contract EnclaveRegistry is IEnclaveRegistry, Ownable2Step {
    /// @notice Route A: the quote was verified on chain by Automata's DCAP verifier.
    uint8 public constant ROUTE_DCAP = 1;
    /// @notice Route C: the quote was verified off chain by an allowed verifier key.
    uint8 public constant ROUTE_VERIFIER = 3;

    uint64 public constant DEFAULT_VALIDITY = 8 days;
    uint64 public constant MIN_VALIDITY = 1 hours;
    uint64 public constant MAX_VALIDITY = 30 days;

    /// @notice TCB statuses that can never be accepted: 6 = revoked, 7 = unrecognized.
    uint16 public constant FORBIDDEN_TCB_STATUSES = (1 << 6) | (1 << 7);
    /// @notice Default accepted TCB statuses: 0 = OK, 1 = SW hardening needed, 2 = configuration and SW
    /// hardening needed. To confirm with the status of our own VM at tests S2 and S3.
    uint16 public constant DEFAULT_TCB_STATUSES = (1 << 0) | (1 << 1) | (1 << 2);

    /// @notice ERC-8004 tag of a verdict for a machine admitted by route A (spec S1 § 1).
    string public constant TAG_DCAP = "tdx-dcap";
    /// @notice ERC-8004 tag of a verdict for a machine admitted by route C: the proof was checked by our verifier.
    string public constant TAG_VERIFIER = "tdx-dcap-verifier";

    struct Verdict {
        address key;
        bytes32 roleId;
    }

    /// @notice EIP-712 type of a route C admission, signed by an allowed verifier key.
    bytes32 public constant ADMISSION_TYPEHASH = keccak256(
        "Admission(address key,string role,bytes32 hpkeKey,bytes32 imageId,bytes32 quoteHash,uint64 hcsTopic,uint64 hcsSequence,uint64 expiresAt,address registry)"
    );

    /// @notice A route C admission, as signed by the verifier (EIP-712, domain in `Eip712`).
    /// @param quoteHash `quoteKey` of the raw quote, which is on the HCS `machines` topic
    /// @param hcsTopic entity number of the `machines` topic (the `x` of `0.0.x`)
    /// @param hcsSequence sequence number of the first message of the raw quote on that topic
    /// @param registry the EnclaveRegistry it is for: a signed admission never works on another deployment
    struct AttestedAdmission {
        address key;
        string role;
        bytes32 hpkeKey;
        bytes32 imageId;
        bytes32 quoteHash;
        uint64 hcsTopic;
        uint64 hcsSequence;
        uint64 expiresAt;
        address registry;
    }

    mapping(bytes32 osId => bool) public osAllowed;
    mapping(bytes32 roleId => mapping(bytes32 imageId => bool)) public imageAllowed;
    mapping(bytes32 imageId => bytes32 osId) public osOfImage;
    /// @notice For a `skill:<id>` role: keccak256 of `<id>` (I13 is checked live in `SkillRegistry`); zero otherwise.
    mapping(bytes32 roleId => bytes32 skillIdKey) public skillKeyOfRole;
    mapping(address verifier => bool) public isVerifier;
    /// @notice The operator of a key, named by the platform or the key (`setOperator`); it may revoke the key.
    mapping(address key => address) public operatorOf;
    mapping(address key => bool) public isRevoked;
    mapping(bytes32 digest => bool) public attestationUsed;
    /// @notice Quotes (their `quoteKey`) already used for an admission, by either route: a renewal needs a new
    /// quote, so an old one cannot keep a dead machine admitted, even with bytes appended or `s` flipped.
    mapping(bytes32 quoteHash => bool) public quoteUsed;
    /// @notice How many times an image (per role) or a system image was disallowed. An admission keeps the two
    /// numbers it was made with, and counts only while they are unchanged.
    mapping(bytes32 roleId => mapping(bytes32 imageId => uint64)) public imageEpoch;
    mapping(bytes32 osId => uint64) public osEpoch;
    mapping(address key => mapping(bytes32 roleId => uint128)) private _epochsAt;
    mapping(address key => mapping(bytes32 roleId => Admission)) private _admissions;
    /// @notice The key and role an ERC-8004 request was first answered for: later answers must be for the same,
    /// and `withdrawValidation` reads them.
    mapping(bytes32 requestHash => Verdict) public verdictOf;

    IAutomataDcapAttestation public dcapVerifier;
    ISkillImageApprovals public skillRegistry;
    IERC8004Identity public identityRegistry;
    IERC8004Validation public validationRegistry;
    uint64 public validity = DEFAULT_VALIDITY;
    uint16 public acceptedTcbStatuses = DEFAULT_TCB_STATUSES;
    string public validationResponseBaseURI;

    event OsAllowed(bytes32 indexed osId, bytes mrTd, bytes rtMr1, bytes rtMr2);
    event OsDisallowed(bytes32 indexed osId);
    event ImageAllowed(bytes32 indexed roleId, bytes32 indexed imageId, string role, bytes32 osId, bytes32 composeHash);
    event ImageDisallowed(bytes32 indexed roleId, bytes32 indexed imageId, string role);
    /// @param sender the account that sent the admission (it gets no right over the key)
    event EnclaveAdmitted(
        address indexed key, bytes32 indexed roleId, bytes32 indexed imageId, string role, uint64 expiresAt, uint8 route, address sender
    );
    event EnclaveRevoked(address indexed key, address indexed by);
    event OperatorSet(address indexed key, address indexed operator, address indexed by);
    event ValidationWithdrawn(bytes32 indexed requestHash, address indexed key, string tag);
    event ValidationAnswered(bytes32 indexed requestHash, address indexed key, uint256 indexed agentId, string role, string tag);
    event VerifierSet(address indexed verifier, bool allowed);
    event DcapVerifierSet(address indexed dcapVerifier);
    event SkillRegistrySet(address indexed skillRegistry);
    event Erc8004RegistriesSet(address indexed identityRegistry, address indexed validationRegistry);
    event AcceptedTcbStatusesSet(uint16 mask);
    event ValiditySet(uint64 validity);
    event ValidationResponseBaseURISet(string baseURI);

    constructor(address platform) Ownable(platform) {}

    // ------------------------------------------------------------------ platform settings

    /// @notice Allows a production system image: its MRTD, RTMR1 and RTMR2 (48 bytes each), measured at test S3.
    /// Only dstack 0.6.6 production measurements belong here, never a "dev" image (I14).
    function allowOs(bytes memory mrTd, bytes memory rtMr1, bytes memory rtMr2) external onlyOwner returns (bytes32 osId) {
        osId = computeOsId(mrTd, rtMr1, rtMr2);
        osAllowed[osId] = true;
        emit OsAllowed(osId, mrTd, rtMr1, rtMr2);
    }

    /// @notice Stops admitting machines on this system image, and makes the ones already admitted not admitted,
    /// for good: allowing it again later does not bring them back (they must be admitted again).
    function disallowOs(bytes32 osId) external onlyOwner {
        osAllowed[osId] = false;
        ++osEpoch[osId];
        emit OsDisallowed(osId);
    }

    /// @notice Allows a software image for a role. Refused when its system image is not allowed (I14).
    /// For `skill:<id>`, only an image that the verifier built from source and approved (I13).
    /// @dev The platform never allows the image of a compose that contains a `dev-box`, or that lacks
    /// `public_logs: false` and `public_sysinfo: false` (spec S2 § 3): that check runs on the compose,
    /// before this call. Here the compose is only its hash.
    function allowImage(
        string memory role,
        bytes memory mrTd,
        bytes memory rtMr0,
        bytes memory rtMr1,
        bytes memory rtMr2,
        bytes32 composeHash
    ) external onlyOwner returns (bytes32 imageId) {
        require(bytes(role).length != 0, "EnclaveRegistry: empty role");
        bytes32 osId = computeOsId(mrTd, rtMr1, rtMr2);
        require(osAllowed[osId], "EnclaveRegistry: system image not allowed");
        imageId = computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composeHash);
        bytes32 roleId = Roles.id(role);
        if (Roles.isSkillRole(role)) {
            ISkillImageApprovals skills = skillRegistry;
            require(
                address(skills) != address(0) && skills.isApprovedImage(Roles.skillIdOf(role), imageId),
                "EnclaveRegistry: skill image not built and approved by the verifier"
            );
            skillKeyOfRole[roleId] = keccak256(bytes(Roles.skillIdOf(role)));
        }
        imageAllowed[roleId][imageId] = true;
        osOfImage[imageId] = osId;
        emit ImageAllowed(roleId, imageId, role, osId, composeHash);
    }

    /// @notice Stops admitting this image for this role, and makes the keys admitted with it not admitted, for
    /// good: allowing it again later does not bring them back (they must be admitted again).
    function disallowImage(string calldata role, bytes32 imageId) external onlyOwner {
        bytes32 roleId = Roles.id(role);
        imageAllowed[roleId][imageId] = false;
        ++imageEpoch[roleId][imageId];
        emit ImageDisallowed(roleId, imageId, role);
    }

    /// @notice Allows or removes a verifier key for route C.
    function setVerifier(address verifier, bool allowed) external onlyOwner {
        require(verifier != address(0), "EnclaveRegistry: zero verifier");
        isVerifier[verifier] = allowed;
        emit VerifierSet(verifier, allowed);
    }

    /// @notice Sets Automata's DCAP verifier for route A (zero turns route A off).
    function setDcapVerifier(address verifier) external onlyOwner {
        dcapVerifier = IAutomataDcapAttestation(verifier);
        emit DcapVerifierSet(verifier);
    }

    /// @notice Sets the skill registry asked by `allowImage` for `skill:<id>` roles (I13).
    function setSkillRegistry(address registry) external onlyOwner {
        skillRegistry = ISkillImageApprovals(registry);
        emit SkillRegistrySet(registry);
    }

    /// @notice Sets the ERC-8004 identity and validation registries (zero turns the verdict off).
    function setErc8004Registries(address identity, address validation) external onlyOwner {
        identityRegistry = IERC8004Identity(identity);
        validationRegistry = IERC8004Validation(validation);
        emit Erc8004RegistriesSet(identity, validation);
    }

    /// @notice Sets the accepted TCB statuses (bit n = status n). Revoked and unrecognized are never accepted.
    function setAcceptedTcbStatuses(uint16 mask) external onlyOwner {
        require(mask & FORBIDDEN_TCB_STATUSES == 0, "EnclaveRegistry: revoked or unrecognized TCB status");
        require(mask != 0 && mask < (1 << 10), "EnclaveRegistry: bad TCB status mask");
        acceptedTcbStatuses = mask;
        emit AcceptedTcbStatusesSet(mask);
    }

    /// @notice Sets how long an admission lasts (8 days by default).
    function setValidity(uint64 seconds_) external onlyOwner {
        require(seconds_ >= MIN_VALIDITY && seconds_ <= MAX_VALIDITY, "EnclaveRegistry: validity out of range");
        validity = seconds_;
        emit ValiditySet(seconds_);
    }

    /// @notice Sets the start of the `responseURI` of ERC-8004 verdicts (the machine address is appended).
    function setValidationResponseBaseURI(string calldata baseURI) external onlyOwner {
        validationResponseBaseURI = baseURI;
        emit ValidationResponseBaseURISet(baseURI);
    }

    // ------------------------------------------------------------------ admission

    /// @notice Route A: admits `key` for `role` after verifying the Intel TDX quote on chain.
    /// Checks: the quote verifies; it is a TD report; its TCB status is accepted; the TD is not in debug mode;
    /// its system image is allowed; MRCONFIGID binds a compose hash; the image is allowed for the role;
    /// REPORTDATA[0:32] = sha256(key ‖ hpkeKey ‖ role).
    /// @dev Anyone can send it (in practice, the operator's script). The quote is several KB: a "jumbo"
    /// transaction on Hedera, ≈ 7 M gas with Automata's verifier (to measure at test S2).
    function admit(bytes calldata quote, string calldata role, address key, bytes32 hpkeKey)
        external
        returns (uint64 expiresAt)
    {
        IAutomataDcapAttestation verifier = dcapVerifier;
        require(address(verifier) != address(0), "EnclaveRegistry: route A is off");
        (bool verified, bytes memory output) = verifier.verifyAndAttestOnChain(quote);
        if (!verified) revert(string.concat("EnclaveRegistry: quote rejected: ", string(output)));

        DcapOutput.TdReport memory report = DcapOutput.parse(output);
        require((acceptedTcbStatuses >> report.tcbStatus) & 1 == 1, "EnclaveRegistry: TCB status not accepted");
        require(!report.debug, "EnclaveRegistry: TD in debug mode");
        require(osAllowed[computeOsId(report.mrTd, report.rtMr1, report.rtMr2)], "EnclaveRegistry: system image not allowed");
        (bool bound, bytes32 composeHash) = DcapOutput.composeHashFromConfigId(report.mrConfigId);
        require(bound, "EnclaveRegistry: no compose hash in MRCONFIGID");
        require(report.reportDataHead == reportDataFor(key, hpkeKey, role), "EnclaveRegistry: REPORTDATA does not bind this key");

        expiresAt = uint64(block.timestamp) + validity;
        Admission memory a;
        a.imageId = computeImageId(report.mrTd, report.rtMr0, report.rtMr1, report.rtMr2, composeHash);
        a.hpkeKey = hpkeKey;
        a.quoteHash = TdxQuote.key(quote);
        a.expiresAt = expiresAt;
        a.route = ROUTE_DCAP;
        _record(key, role, a);
    }

    /// @notice Route C: admits a key on an admission signed by an allowed verifier key.
    /// Same rule on the system image and the role's images as route A; the raw quote is on HCS.
    /// @dev Anyone can send it. Each signed admission is used once; its expiry is at most `validity` away.
    function admitAttested(AttestedAdmission calldata attested, bytes calldata signature)
        external
        returns (uint64 expiresAt)
    {
        (address signer, bytes32 digest) = Eip712.recover(admissionStructHash(attested), signature);
        require(signer != address(0) && isVerifier[signer], "EnclaveRegistry: not signed by an allowed verifier");
        require(attested.registry == address(this), "EnclaveRegistry: admission signed for another registry");
        require(!attestationUsed[digest], "EnclaveRegistry: admission already used");
        expiresAt = attested.expiresAt;
        require(
            expiresAt > block.timestamp && expiresAt <= block.timestamp + validity, "EnclaveRegistry: bad expiry"
        );
        attestationUsed[digest] = true;

        Admission memory a;
        a.imageId = attested.imageId;
        a.hpkeKey = attested.hpkeKey;
        a.quoteHash = attested.quoteHash;
        a.expiresAt = expiresAt;
        a.hcsTopic = attested.hcsTopic;
        a.hcsSequence = attested.hcsSequence;
        a.route = ROUTE_VERIFIER;
        _record(attested.key, attested.role, a);
    }

    /// @notice Names the operator of `key` (zero = none): the account that may revoke it, besides the platform
    /// and the key. By the platform or by the key itself.
    function setOperator(address key, address operator) external {
        require(msg.sender == owner() || msg.sender == key, "EnclaveRegistry: only the platform or the key names its operator");
        operatorOf[key] = operator;
        emit OperatorSet(key, operator, msg.sender);
    }

    /// @notice Ends every admission of `key` now, for good. By the platform, the key's operator, or the key.
    function revoke(address key) external {
        require(
            msg.sender == owner() || msg.sender == key || msg.sender == operatorOf[key],
            "EnclaveRegistry: only the platform, the operator or the key can revoke"
        );
        require(!isRevoked[key], "EnclaveRegistry: already revoked");
        isRevoked[key] = true;
        emit EnclaveRevoked(key, msg.sender);
    }

    function _record(address key, string calldata role, Admission memory a) private {
        require(key != address(0), "EnclaveRegistry: zero key");
        require(!isRevoked[key], "EnclaveRegistry: key revoked");
        bytes32 roleId = Roles.id(role);
        require(imageAllowedNow(roleId, a.imageId), "EnclaveRegistry: image not allowed for this role");
        require(!quoteUsed[a.quoteHash], "EnclaveRegistry: quote already used");
        quoteUsed[a.quoteHash] = true;
        require(
            a.expiresAt >= _admissions[key][roleId].expiresAt,
            "EnclaveRegistry: an older admission cannot replace a newer one"
        );
        a.admittedAt = uint64(block.timestamp);
        _admissions[key][roleId] = a;
        _epochsAt[key][roleId] = _epochs(roleId, a.imageId);
        emit EnclaveAdmitted(key, roleId, a.imageId, role, a.expiresAt, a.route, msg.sender);
    }

    // ------------------------------------------------------------------ ERC-8004 verdict (P1)

    /// @notice Answers an ERC-8004 validation request that names this contract as validator: response 100,
    /// tag `tdx-dcap` (route A) or `tdx-dcap-verifier` (route C), only if the agent's key is admitted now for
    /// `role`. The agent's key is the owner of its ERC-8004 identity, and must also be its `agentWallet`.
    /// @dev Anyone can call it. The verdict is written by this contract, not by a person. The first answer fixes
    /// the key and the role of the request; `withdrawValidation` writes 0 once that key is no longer admitted.
    function answerValidation(bytes32 requestHash, string calldata role) external {
        IERC8004Validation validation = validationRegistry;
        IERC8004Identity identity = identityRegistry;
        require(
            address(validation) != address(0) && address(identity) != address(0), "EnclaveRegistry: ERC-8004 registries not set"
        );
        (address validator, uint256 agentId,,,,) = validation.getValidationStatus(requestHash);
        require(validator == address(this), "EnclaveRegistry: request does not name this registry");
        address key = identity.ownerOf(agentId);
        bytes memory wallet = identity.getMetadata(agentId, "agentWallet");
        // The length is checked first: the cast reads exactly the 20 bytes of the address.
        // forge-lint: disable-next-line(unsafe-typecast)
        require(wallet.length == 20 && address(bytes20(wallet)) == key, "EnclaveRegistry: agentWallet is not the agent key");

        bytes32 roleId = Roles.id(role);
        require(isAdmittedRoleId(key, roleId), "EnclaveRegistry: agent key not admitted now");
        Verdict storage v = verdictOf[requestHash];
        if (v.key == address(0)) {
            v.key = key;
            v.roleId = roleId;
        } else {
            require(v.key == key && v.roleId == roleId, "EnclaveRegistry: request answered for another key or role");
        }
        string memory tag = _tagOf(key, roleId);
        validation.validationResponse(requestHash, 100, _responseUri(key), admissionHash(key, roleId), tag);
        emit ValidationAnswered(requestHash, key, agentId, role, tag);
    }

    /// @notice Withdraws a verdict once its key is no longer admitted (revoked, expired, image or system image
    /// disallowed, skill no longer approved): writes response 0 with the same tag. Anyone can call it.
    function withdrawValidation(bytes32 requestHash) external {
        IERC8004Validation validation = validationRegistry;
        require(address(validation) != address(0), "EnclaveRegistry: ERC-8004 registries not set");
        Verdict memory v = verdictOf[requestHash];
        require(v.key != address(0), "EnclaveRegistry: request never answered");
        require(!isAdmittedRoleId(v.key, v.roleId), "EnclaveRegistry: key still admitted");
        string memory tag = _tagOf(v.key, v.roleId);
        validation.validationResponse(requestHash, 0, _responseUri(v.key), admissionHash(v.key, v.roleId), tag);
        emit ValidationWithdrawn(requestHash, v.key, tag);
    }

    function _tagOf(address key, bytes32 roleId) private view returns (string memory) {
        return _admissions[key][roleId].route == ROUTE_DCAP ? TAG_DCAP : TAG_VERIFIER;
    }

    function _responseUri(address key) private view returns (string memory) {
        string memory base = validationResponseBaseURI;
        if (bytes(base).length == 0) return "";
        return string.concat(base, Strings.toHexString(key));
    }

    // ------------------------------------------------------------------ reads

    function isAdmitted(address key, string calldata role) external view returns (bool) {
        return isAdmittedRoleId(key, Roles.id(role));
    }

    function isAdmittedRoleId(address key, bytes32 roleId) public view returns (bool) {
        return _admissions[key][roleId].expiresAt > block.timestamp && isAdmittedIgnoringExpiry(key, roleId);
    }

    /// @notice Like `isAdmittedRoleId`, but an admission that ran out still counts: true when `key` was admitted
    /// for the role, is not revoked, and its image and system image are still allowed. `AgentVault` reads it
    /// for the fleet host that signed an agent's birth certificate.
    function isAdmittedIgnoringExpiry(address key, bytes32 roleId) public view returns (bool) {
        Admission storage a = _admissions[key][roleId];
        return a.admittedAt != 0 && !isRevoked[key] && imageAllowedNow(roleId, a.imageId)
            && _epochsAt[key][roleId] == _epochs(roleId, a.imageId);
    }

    function _epochs(bytes32 roleId, bytes32 imageId) private view returns (uint128) {
        return (uint128(imageEpoch[roleId][imageId]) << 64) | osEpoch[osOfImage[imageId]];
    }

    /// @notice True when `imageId` is allowed for the role now: the image and its system image are allowed, and,
    /// for `skill:<id>`, a version of the skill with this image is still `verified` or `flagged` (I13, live).
    function imageAllowedNow(bytes32 roleId, bytes32 imageId) public view returns (bool) {
        if (!imageAllowed[roleId][imageId] || !osAllowed[osOfImage[imageId]]) return false;
        bytes32 skillKey = skillKeyOfRole[roleId];
        if (skillKey == bytes32(0)) return true;
        ISkillImageApprovals skills = skillRegistry;
        return address(skills) != address(0) && skills.approvedImageCount(skillKey, imageId) != 0;
    }

    function wasAdmitted(address key, string calldata role) external view returns (bool) {
        return wasAdmittedRoleId(key, Roles.id(role));
    }

    function wasAdmittedRoleId(address key, bytes32 roleId) public view returns (bool) {
        return _admissions[key][roleId].admittedAt != 0;
    }

    function admissionOf(address key, string calldata role) external view returns (Admission memory) {
        return _admissions[key][Roles.id(role)];
    }

    /// @notice The hash an ERC-8004 verdict carries as `responseHash`: the admission it is based on.
    function admissionHash(address key, bytes32 roleId) public view returns (bytes32) {
        Admission storage a = _admissions[key][roleId];
        return keccak256(abi.encode(key, roleId, a.imageId, a.hpkeKey, a.quoteHash, a.admittedAt, a.expiresAt, a.route));
    }

    /// @notice The key a quote is used under (`quoteUsed`, `quoteHash`): keccak256 of the signed part (header and
    /// TD report) and the `r` of its signature, so no one can vary it (`TdxQuote`).
    function quoteKey(bytes calldata quote) external pure returns (bytes32) {
        return TdxQuote.key(quote);
    }

    function roleIdOf(string calldata role) external pure returns (bytes32) {
        return Roles.id(role);
    }

    /// @notice keccak256(MRTD ‖ RTMR1 ‖ RTMR2): the identity of a system image (48 bytes each).
    function computeOsId(bytes memory mrTd, bytes memory rtMr1, bytes memory rtMr2) public pure returns (bytes32) {
        require(mrTd.length == 48 && rtMr1.length == 48 && rtMr2.length == 48, "EnclaveRegistry: measurements are 48 bytes");
        return keccak256(abi.encodePacked(mrTd, rtMr1, rtMr2));
    }

    /// @notice keccak256(MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ composeHash): `imageId`, one per VM size (RTMR0 depends on it).
    /// `composeHash` is sha256 of dstack's `app-compose.json`.
    function computeImageId(bytes memory mrTd, bytes memory rtMr0, bytes memory rtMr1, bytes memory rtMr2, bytes32 composeHash)
        public
        pure
        returns (bytes32)
    {
        require(
            mrTd.length == 48 && rtMr0.length == 48 && rtMr1.length == 48 && rtMr2.length == 48,
            "EnclaveRegistry: measurements are 48 bytes"
        );
        return keccak256(abi.encodePacked(mrTd, rtMr0, rtMr1, rtMr2, composeHash));
    }

    /// @notice What the enclave kit puts in REPORTDATA[0:32]: sha256(key ‖ hpkeKey ‖ utf8(role)).
    function reportDataFor(address key, bytes32 hpkeKey, string memory role) public pure returns (bytes32) {
        return sha256(abi.encodePacked(key, hpkeKey, role));
    }

    /// @notice The EIP-712 struct hash of a route C admission (sign `Eip712` digest of it).
    function admissionStructHash(AttestedAdmission calldata a) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                ADMISSION_TYPEHASH,
                a.key,
                keccak256(bytes(a.role)),
                a.hpkeKey,
                a.imageId,
                a.quoteHash,
                a.hcsTopic,
                a.hcsSequence,
                a.expiresAt,
                a.registry
            )
        );
    }

    /// @notice The EIP-712 domain separator used for route C admissions (and all our signatures).
    function domainSeparator() external view returns (bytes32) {
        return Eip712.domainSeparator();
    }
}
