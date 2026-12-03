// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IEnclaveRegistry} from "./interfaces/IEnclaveRegistry.sol";
import {Eip712} from "./libraries/Eip712.sol";
import {Roles} from "./libraries/Roles.sol";

/// @title ReceiptVotes
/// @notice A review exists only if it stands on a real payment, proven by a receipt signed by an admitted
/// machine (spec S1 § 3). One vote per receipt, only by its payer (I10). The weight is the amount paid.
/// @dev No money is ever taken on votes. The site shows "cost of a fake review" = amount × (1 − creator share),
/// from `SkillRegistry`.
contract ReceiptVotes {
    /// @notice A machine receipt (ARCHITECTURE § 5.2), signed in EIP-712 by the admitted key of the machine.
    /// @param version receipt format version (1)
    /// @param role `skill:<id>` for a skill (only skill receipts can vote) or `inference`
    /// @param skillVersion version of the skill that served the call ("" for inference)
    /// @param payer the account that paid, which is the only one who can vote with this receipt
    /// @param amount paid, in micro-USDC (Circle USDC, 6 decimals)
    /// @param payment the Hedera transaction id of the payment, or the credit or session id
    /// @param gpuCheckHash hash of the GPU verification (inference gateway); zero for a skill
    struct Receipt {
        uint16 version;
        string role;
        string skillVersion;
        address payer;
        uint256 amount;
        string payment;
        bytes32 requestHash;
        bytes32 responseHash;
        bytes32 gpuCheckHash;
        uint64 timestamp;
        bytes32 nonce;
    }

    struct Tally {
        uint64 votes;
        uint64 distinctPayers;
        uint256 totalWeight;
        uint256 weightedRatingSum;
    }

    bytes32 public constant RECEIPT_TYPEHASH = keccak256(
        "Receipt(uint16 version,string role,string skillVersion,address payer,uint256 amount,string payment,bytes32 requestHash,bytes32 responseHash,bytes32 gpuCheckHash,uint64 timestamp,bytes32 nonce)"
    );
    uint16 public constant RECEIPT_VERSION = 1;
    uint8 public constant MIN_RATING = 1;
    uint8 public constant MAX_RATING = 5;

    IEnclaveRegistry public immutable registry;
    /// @notice The deployment this one replaces (zero for the first): a receipt that voted there, or in any
    /// earlier one, cannot vote again here.
    ReceiptVotes public immutable previous;

    /// @notice Receipts that already voted, by their EIP-712 digest (the receipt hash also written on HCS).
    mapping(bytes32 receiptHash => bool) public used;
    mapping(bytes32 skillIdKey => mapping(address payer => bool)) public hasVoted;
    mapping(bytes32 skillIdKey => Tally) private _tallies;

    event Voted(
        bytes32 indexed skillIdKey,
        address indexed payer,
        bytes32 indexed receiptHash,
        string skillId,
        string skillVersion,
        uint8 rating,
        uint256 weight
    );

    constructor(IEnclaveRegistry registry_, ReceiptVotes previous_) {
        require(address(registry_) != address(0), "ReceiptVotes: zero registry");
        registry = registry_;
        // `previous` cannot change: a wrong address (an account, a ReceiptVotes without `isUsed`) would make
        // every vote revert for good, so it must answer `isUsed` now.
        if (address(previous_) != address(0)) previous_.isUsed(bytes32(0));
        previous = previous_;
    }

    /// @notice True when the receipt already voted here or in an earlier deployment (`previous`, and so on).
    function isUsed(bytes32 receiptHash) public view returns (bool) {
        return used[receiptHash] || (address(previous) != address(0) && previous.isUsed(receiptHash));
    }

    /// @notice Votes `rating` (1 to 5) for the skill that signed `receipt`. The caller must be its payer; the
    /// signer must have been admitted for the receipt's role and not be revoked; a receipt votes once.
    function vote(Receipt calldata receipt, bytes calldata signature, uint8 rating) external returns (bytes32 receiptHash) {
        require(rating >= MIN_RATING && rating <= MAX_RATING, "ReceiptVotes: rating out of range");
        require(receipt.version == RECEIPT_VERSION, "ReceiptVotes: unknown receipt version");
        require(receipt.amount != 0, "ReceiptVotes: nothing paid");
        require(msg.sender == receipt.payer, "ReceiptVotes: only the payer votes");
        require(Roles.isSkillRole(receipt.role), "ReceiptVotes: not a skill receipt");
        receiptHash = _useReceipt(receipt, signature);
        _count(receipt, rating, receiptHash);
    }

    /// @dev Checks the machine's signature and marks the receipt as used.
    function _useReceipt(Receipt calldata receipt, bytes calldata signature) private returns (bytes32 receiptHash) {
        address signer;
        (signer, receiptHash) = Eip712.recover(receiptStructHash(receipt), signature);
        require(
            signer != address(0) && registry.wasAdmitted(signer, receipt.role) && !registry.isRevoked(signer),
            "ReceiptVotes: receipt not signed by an admitted machine"
        );
        require(!isUsed(receiptHash), "ReceiptVotes: receipt already used");
        used[receiptHash] = true;
    }

    function _count(Receipt calldata receipt, uint8 rating, bytes32 receiptHash) private {
        string memory skillId = Roles.skillIdOf(receipt.role);
        bytes32 skillIdKey = keccak256(bytes(skillId));
        Tally storage t = _tallies[skillIdKey];
        t.votes += 1;
        if (!hasVoted[skillIdKey][msg.sender]) {
            hasVoted[skillIdKey][msg.sender] = true;
            t.distinctPayers += 1;
        }
        t.totalWeight += receipt.amount;
        t.weightedRatingSum += receipt.amount * rating;
        emit Voted(skillIdKey, msg.sender, receiptHash, skillId, receipt.skillVersion, rating, receipt.amount);
    }

    // ------------------------------------------------------------------ reads

    function tallyOf(string calldata skillId) external view returns (Tally memory) {
        return _tallies[keccak256(bytes(skillId))];
    }

    /// @return the weighted average rating × 100 (0 when there is no vote)
    function averageRatingX100(string calldata skillId) external view returns (uint256) {
        Tally storage t = _tallies[keccak256(bytes(skillId))];
        return t.totalWeight == 0 ? 0 : (t.weightedRatingSum * 100) / t.totalWeight;
    }

    /// @notice The EIP-712 struct hash of a receipt; its digest (`receiptDigest`) is the receipt hash.
    function receiptStructHash(Receipt calldata r) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                RECEIPT_TYPEHASH,
                r.version,
                keccak256(bytes(r.role)),
                keccak256(bytes(r.skillVersion)),
                r.payer,
                r.amount,
                keccak256(bytes(r.payment)),
                r.requestHash,
                r.responseHash,
                r.gpuCheckHash,
                r.timestamp,
                r.nonce
            )
        );
    }

    /// @notice The receipt hash: the EIP-712 digest the machine signs, also the hash written on HCS.
    function receiptDigest(Receipt calldata r) external view returns (bytes32) {
        return Eip712.hashTypedData(receiptStructHash(r));
    }
}
