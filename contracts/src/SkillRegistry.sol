// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ISkillImageApprovals} from "./interfaces/ISkillImageApprovals.sol";

/// @title SkillRegistry
/// @notice The public list of skills, with their fingerprints, price, split and status (spec S1 § 2).
///
/// - A creator publishes `(id, version)` as `pending`, with the fingerprints it claims.
/// - The verifier builds the image from source, analyses and test-runs it, then sets the status with the
///   fingerprints it measured. `verified` and `flagged` are refused unless the measured image and package equal
///   the published ones (I13). `flagged` is admitted on purpose: the network-less box makes it harmless, and it
///   installs only after an explicit confirmation (spec S3 § 3).
/// - Only the platform sets `revoked`, which is final.
/// - `EnclaveRegistry.allowImage` asks `isApprovedImage` before allowing an image for `skill:<id>` (I13).
contract SkillRegistry is ISkillImageApprovals, Ownable2Step {
    enum Status {
        None,
        Pending,
        Verified,
        Flagged,
        Rejected,
        Revoked
    }

    /// @notice What a creator publishes.
    /// @param price price per call in micro-USDC (Circle USDC, 6 decimals)
    /// @param creatorBps creator share in basis points; creator + operator + platform = 10 000
    struct Publication {
        string id;
        string version;
        bytes32 manifestHash;
        bytes32 packageHash;
        bytes32 imageId;
        uint64 price;
        uint16 creatorBps;
        uint16 operatorBps;
        uint16 platformBps;
    }

    struct Skill {
        address creator;
        uint64 price;
        Status status;
        uint16 creatorBps;
        uint16 operatorBps;
        uint16 platformBps;
        uint64 publishedAt;
        uint64 updatedAt;
        bytes32 manifestHash;
        bytes32 packageHash;
        bytes32 imageId;
        bytes32 measuredImageId;
        bytes32 measuredPackageHash;
        bytes32 reportHash;
    }

    uint256 public constant MAX_ID_LENGTH = 64;
    uint256 public constant MAX_VERSION_LENGTH = 32;

    /// @notice The verifier key (set by the platform) that sets `verified`, `flagged` and `rejected`.
    address public verifier;
    mapping(bytes32 idKey => address) public creatorOf;
    mapping(bytes32 idKey => mapping(bytes32 imageId => uint256)) public approvedImageCount;
    mapping(bytes32 idKey => mapping(bytes32 versionKey => Skill)) private _skills;
    mapping(bytes32 idKey => string) private _latestVersion;

    /// @dev `publication` carries the id, version, fingerprints, price and split, as published.
    event SkillPublished(bytes32 indexed idKey, address indexed creator, Publication publication);
    event SkillStatusChanged(
        bytes32 indexed idKey, string id, string version, Status status, bytes32 reportHash, bytes32 measuredImageId
    );
    event VerifierSet(address indexed verifier);
    event CreatorSet(bytes32 indexed idKey, string id, address indexed previous, address indexed creator);

    constructor(address platform) Ownable(platform) {}

    function setVerifier(address newVerifier) external onlyOwner {
        verifier = newVerifier;
        emit VerifierSet(newVerifier);
    }

    /// @notice Gives the id `id` to another creator (zero frees it): for an id taken by someone else first, or a
    /// creator who lost its key. Only the platform. Versions already published keep their creator and status
    /// (the platform revokes the squatter's versions).
    function setCreator(string calldata id, address creator) external onlyOwner {
        require(_validId(bytes(id)), "SkillRegistry: bad id");
        bytes32 idKey = keyOf(id);
        address previous = creatorOf[idKey];
        creatorOf[idKey] = creator;
        emit CreatorSet(idKey, id, previous, creator);
    }

    /// @notice Publishes a new version as `pending`. The first publisher of an id owns it: later versions only
    /// come from the same creator (the platform can give the id to someone else, `setCreator`). A version cannot
    /// be published twice.
    function publish(Publication calldata p) external {
        require(_validId(bytes(p.id)), "SkillRegistry: bad id");
        require(_validVersion(bytes(p.version)), "SkillRegistry: bad version");
        require(uint256(p.creatorBps) + p.operatorBps + p.platformBps == 10_000, "SkillRegistry: split must total 10000");
        require(p.imageId != bytes32(0) && p.packageHash != bytes32(0), "SkillRegistry: missing fingerprint");

        bytes32 idKey = keyOf(p.id);
        address creator = creatorOf[idKey];
        if (creator == address(0)) creatorOf[idKey] = msg.sender;
        else require(creator == msg.sender, "SkillRegistry: id belongs to another creator");

        Skill storage s = _skills[idKey][keyOf(p.version)];
        require(s.status == Status.None, "SkillRegistry: version already published");
        s.creator = msg.sender;
        s.price = p.price;
        s.status = Status.Pending;
        s.creatorBps = p.creatorBps;
        s.operatorBps = p.operatorBps;
        s.platformBps = p.platformBps;
        s.publishedAt = uint64(block.timestamp);
        s.updatedAt = uint64(block.timestamp);
        s.manifestHash = p.manifestHash;
        s.packageHash = p.packageHash;
        s.imageId = p.imageId;
        _latestVersion[idKey] = p.version;

        emit SkillPublished(idKey, msg.sender, p);
    }

    /// @notice Sets the status of a version, with the report and the fingerprints the verifier measured.
    /// `verified`, `flagged` and `rejected`: the verifier only, on a version that is not revoked.
    /// `revoked`: the platform only. `verified` and `flagged` need measured = published fingerprints (I13).
    function setStatus(
        string calldata id,
        string calldata version,
        Status status,
        bytes32 reportHash,
        bytes32 measuredImageId,
        bytes32 measuredPackageHash
    ) external {
        bytes32 idKey = keyOf(id);
        Skill storage s = _skills[idKey][keyOf(version)];
        Status previous = s.status;
        require(previous != Status.None, "SkillRegistry: unknown version");
        require(previous != Status.Revoked, "SkillRegistry: version revoked");

        if (status == Status.Revoked) {
            require(msg.sender == owner(), "SkillRegistry: only the platform revokes");
            s.reportHash = reportHash;
        } else {
            require(msg.sender == verifier && msg.sender != address(0), "SkillRegistry: only the verifier");
            require(
                status == Status.Verified || status == Status.Flagged || status == Status.Rejected,
                "SkillRegistry: bad status"
            );
            if (status != Status.Rejected) {
                require(
                    measuredImageId == s.imageId && measuredPackageHash == s.packageHash,
                    "SkillRegistry: measured fingerprints differ from the published ones"
                );
            }
            s.measuredImageId = measuredImageId;
            s.measuredPackageHash = measuredPackageHash;
            s.reportHash = reportHash;
        }

        bool wasApproved = _approved(previous);
        bool isApproved = _approved(status);
        if (!wasApproved && isApproved) ++approvedImageCount[idKey][s.imageId];
        else if (wasApproved && !isApproved) --approvedImageCount[idKey][s.imageId];

        s.status = status;
        s.updatedAt = uint64(block.timestamp);
        emit SkillStatusChanged(idKey, id, version, status, s.reportHash, s.measuredImageId);
    }

    // ------------------------------------------------------------------ reads

    function get(string calldata id, string calldata version) external view returns (Skill memory) {
        return _skills[keyOf(id)][keyOf(version)];
    }

    /// @return version the last published version of `id` ("" if none), and its entry
    function latest(string calldata id) external view returns (string memory version, Skill memory skill) {
        bytes32 idKey = keyOf(id);
        version = _latestVersion[idKey];
        skill = _skills[idKey][keyOf(version)];
    }

    /// @inheritdoc ISkillImageApprovals
    function isApprovedImage(string calldata skillId, bytes32 imageId) external view returns (bool) {
        return approvedImageCount[keyOf(skillId)][imageId] != 0;
    }

    function keyOf(string memory value) public pure returns (bytes32) {
        return keccak256(bytes(value));
    }

    function _approved(Status status) private pure returns (bool) {
        return status == Status.Verified || status == Status.Flagged;
    }

    /// @dev Skill ids are kebab-case: [a-z0-9-], 1 to 64 characters. They become the role `skill:<id>`.
    function _validId(bytes memory id) private pure returns (bool) {
        if (id.length == 0 || id.length > MAX_ID_LENGTH) return false;
        for (uint256 i; i < id.length; ++i) {
            bytes1 c = id[i];
            if (!((c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "-")) return false;
        }
        return true;
    }

    /// @dev Versions: [0-9A-Za-z.+-], 1 to 32 characters (for example 1.0.0).
    function _validVersion(bytes memory version) private pure returns (bool) {
        if (version.length == 0 || version.length > MAX_VERSION_LENGTH) return false;
        for (uint256 i; i < version.length; ++i) {
            bytes1 c = version[i];
            bool ok = (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c == "." || c == "-"
                || c == "+";
            if (!ok) return false;
        }
        return true;
    }
}
