// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ReceiptVotes} from "../../src/ReceiptVotes.sol";
import {SkillRegistry} from "../../src/SkillRegistry.sol";
import {RegistryFixture} from "../utils/RegistryFixture.sol";

/// @notice Stateful fuzzing handler of `ReceiptVotes` across up to three deployments, I10. The move is part of
/// the run, as the deploy script does it in two transactions: `deployNext` deploys a deployment that names the
/// open one (it stays closed: "pending"), then `retireToNext` retires the open one to it, which opens it. Votes land
/// on each deployment while it is open, are tried on it while it is pending and after it is retired.
/// Receipts are drawn from small pools (payers, amounts, nonces), so the same receipt comes back often: as a
/// replay, on another deployment, with a malleated signature, from another caller.
///
/// Signers: machine A and machine B (admitted for `skill:video-cut`; B can be revoked), machine C (never
/// admitted), machine D (admitted for `inference` only). Violations are counted, never reverted.
contract VotesHandler is RegistryFixture {
    uint256 internal constant V_ONCE = 0;
    uint256 internal constant V_WEIGHT = 1;
    uint256 internal constant V_SIGNER = 2;
    uint256 internal constant V_CALLER = 3;
    /// @dev A receipt that voted on a newer deployment voted again on an older one (I10 across deployments; found
    /// by this suite, journal 2026-12-04-fuzzsol, fixed by `retire`, journal 2026-12-04-retire).
    uint256 public constant V_BACKWARD = 4;
    /// @dev A retirement that should not have happened: by someone other than the deployer, a second one, or to a
    /// successor that does not name the deployment; or the deployer's own move refused.
    uint256 public constant V_RETIRE = 5;
    /// @dev A vote accepted by a deployment that is not the open one: retired, or pending (deployed, its previous
    /// one not retired to it yet), the window between the two transactions of a move (review of 2026-12-04).
    uint256 public constant V_CLOSED = 6;
    uint256 public constant KINDS = 7;
    uint256 public constant DEPLOYMENTS = 3;
    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    string internal constant ROLE = "skill:video-cut";

    uint256[KINDS] internal _violations;
    string[KINDS] internal _firstViolation;

    ReceiptVotes[DEPLOYMENTS] internal deployments;
    /// @notice How many deployments exist (1 to 3) and the index of the open one (the newest that is not
    /// pending: `deployed - 1`, or `deployed - 2` between `deployNext` and `retireToNext`).
    uint256 public deployed;
    uint256 public open;
    address[4] internal machines;
    uint256[4] internal machinePks;
    address[3] internal payers;
    address internal stranger = makeAddr("stranger");

    // ---------------------------------------------------------------- ghost model
    mapping(address machine => bool) internal gRevoked;
    /// @dev bit d set: the receipt voted on deployment d
    mapping(bytes32 digest => uint256) public votedOn;
    bytes32[] internal _digests;
    uint256[DEPLOYMENTS] public gVotes;
    uint256[DEPLOYMENTS] public gWeight;
    uint256[DEPLOYMENTS] public gWeightedSum;
    /// @notice Votes tried on an older deployment with a receipt that already voted on a newer one, and how many
    /// were accepted (each acceptance breaks I10, flagged `V_BACKWARD`).
    uint256 public backwardTried;
    uint256 public backwardVotes;

    struct Past {
        ReceiptVotes.Receipt receipt;
        bytes signature;
    }

    Past[] internal _past;

    uint256 public reachedVotes;
    uint256 public reachedRevocations;
    /// @notice Retirements tried that the contract must refuse (all of them: see `tryRetire`).
    uint256 public retireTried;
    /// @notice Moves done (the open deployment retired to the next one), and votes tried on a deployment that was
    /// not the open one (retired or pending), whatever the outcome.
    uint256 public moves;
    uint256 public closedTried;
    /// @notice Votes tried on the open deployment with a receipt that voted only on earlier ones (carried over a
    /// move: it must be refused through `isUsed`, which asks `previous`), whatever the outcome.
    uint256 public carriedTried;

    function setUp() public override {
        RegistryFixture.setUp();
        string[4] memory labels =
            ["video-cut machine A", "video-cut machine B", "never admitted C", "inference machine D"];
        for (uint256 i; i < 4; ++i) {
            (machines[i], machinePks[i]) = makeAddrAndKey(labels[i]);
        }
        payers = [makeAddr("payer 1"), makeAddr("payer 2"), makeAddr("payer 3")];

        SkillRegistry skills = new SkillRegistry(platform);
        address skillVerifier = makeAddr("skill verifier");
        vm.startPrank(platform);
        skills.setVerifier(skillVerifier);
        registry.setSkillRegistry(address(skills));
        vm.stopPrank();
        bytes32 imageId = registry.computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composeHash);
        vm.prank(makeAddr("creator"));
        skills.publish(
            SkillRegistry.Publication(
                "video-cut", "1.0.0", keccak256("m"), keccak256("p"), imageId, 50_000, 8500, 1000, 500
            )
        );
        vm.prank(skillVerifier);
        skills.setStatus("video-cut", "1.0.0", SkillRegistry.Status.Verified, keccak256("r"), imageId, keccak256("p"));
        allowRole(ROLE, composeHash);
        admitC(machines[0], ROLE, imageId);
        admitC(machines[1], ROLE, imageId);
        bytes32 inferenceImage = allowRole("inference", composeHash);
        admitC(machines[3], "inference", inferenceImage);

        // The handler is the deployer of every deployment: only it can retire them.
        deployments[0] = new ReceiptVotes(registry, ReceiptVotes(address(0)));
        deployed = 1;
    }

    // ================================================================ actions

    /// @notice A receipt from small pools, signed by one of the four machines, voted on one deployment (the
    /// latest most of the time) by its payer (most of the time) or someone else, with a rating in 0 to 6.
    function vote(uint256 receiptSeed, uint256 signerSeed, uint256 callerSeed, uint256 depSeed, uint256 rating)
        external
    {
        ReceiptVotes.Receipt memory r = _receipt(receiptSeed);
        uint256 m = signerSeed % 10 < 4 ? 0 : (signerSeed % 10 < 7 ? 1 : (signerSeed % 10 < 9 ? 2 : 3));
        bytes memory sig = _sign(r, machinePks[m]);
        address caller =
            callerSeed % 8 == 0 ? (callerSeed % 16 == 0 ? stranger : payers[(callerSeed >> 4) % 3]) : r.payer;
        _vote(r, sig, m, caller, _deployment(depSeed), uint8(rating % 7));
    }

    /// @notice A receipt that already voted, again: same signature, its malleated `(r, n - s, v ^ 1)` form or its
    /// 64-byte EIP-2098 form, on any deployment, by its payer.
    function replay(uint256 idxSeed, uint256 formSeed, uint256 depSeed, uint256 rating) external {
        uint256 n = _past.length;
        if (n == 0) revert("no vote yet");
        Past memory p = _past[idxSeed % n];
        bytes memory sig = p.signature;
        uint256 form = formSeed % 3;
        if (form != 0) {
            (bytes32 rr, bytes32 ss, uint8 v) = _split(sig);
            if (form == 1) {
                sig = abi.encodePacked(rr, bytes32(SECP256K1_N - uint256(ss)), v == 27 ? uint8(28) : uint8(27));
            } else {
                sig = abi.encodePacked(rr, bytes32(uint256(ss) | (uint256(v - 27) << 255)));
            }
        }
        uint256 m = _signerIndex(p.receipt, p.signature);
        _vote(p.receipt, sig, m, p.receipt.payer, _deployment(depSeed), uint8(1 + rating % 5));
    }

    /// @notice A receipt that voted on a newer deployment, voted by its payer on an older one where it has not
    /// voted. I10 says it must be refused (the older one is retired; before `retire` existed it was accepted). Never
    /// reverts once tried, so the attempts are counted whatever the outcome: the reach test asserts the state is
    /// tried, not its result.
    function voteAgainOnAnOlderDeployment(uint256 idxSeed, uint256 depSeed, uint256 rating) external {
        uint256 n = _past.length;
        if (n == 0) revert("no vote yet");
        Past memory p = _past[idxSeed % n];
        uint256 m = _signerIndex(p.receipt, p.signature);
        if (m > 1 || gRevoked[machines[m]]) revert("skipped: a receipt whose signer still counts");
        bytes32 digest = deployments[0].receiptDigest(p.receipt);
        uint256 seen = votedOn[digest];
        uint256 newest = seen >> 2 != 0 ? 2 : (seen >> 1 != 0 ? 1 : 0);
        if (newest == 0) revert("skipped: voted only on the oldest deployment");
        uint256 d = depSeed % newest;
        if (seen & (1 << d) != 0) d = (d + 1) % newest;
        if (seen & (1 << d) != 0) revert("skipped: already voted on every older deployment");
        ++backwardTried;
        ReceiptVotes votes = deployments[d];
        ReceiptVotes.Tally memory before = votes.tallyOf("video-cut");
        uint8 r8 = uint8(1 + rating % 5);
        vm.prank(p.receipt.payer);
        try votes.vote(p.receipt, p.signature, r8) returns (bytes32 h) {
            _afterVote(p.receipt, m, p.receipt.payer, d, r8, h, digest, before);
        } catch {}
    }

    /// @notice The first transaction of a move: the deployer deploys the next deployment, naming the open one. It
    /// stays pending (it refuses votes) until `retireToNext`. Now and then, at most one pending at a time.
    function deployNext(uint256 seed) external {
        if (seed % 2 != 0) revert("skipped: move now and then");
        if (deployed == DEPLOYMENTS || deployed > open + 1) revert("skipped: no room, or one already pending");
        deployments[deployed] = new ReceiptVotes(registry, deployments[open]);
        ++deployed;
    }

    /// @notice The second transaction of a move: the deployer retires the open deployment to the pending one,
    /// which opens it. The deployer's own move must never be refused (that would block the votes).
    function retireToNext() external {
        if (deployed == open + 1) revert("skipped: nothing pending");
        try deployments[open].retire(deployments[open + 1]) {
            ++open;
            ++moves;
        } catch {
            _flag(V_RETIRE, "the deployer could not retire the open deployment to the one that replaces it");
        }
    }

    /// @notice A retirement that must be refused: by a payer, a stranger, the platform or a deployment, of any
    /// deployment, to a successor that names it or not (a squatter a stranger deployed naming the open one
    /// included); or by the deployer itself, of a deployment already retired or pending, or of the open one to a
    /// successor that does not name it. Never reverts once tried.
    function tryRetire(uint256 callerSeed, uint256 depSeed, uint256 targetSeed) external {
        uint256 c = callerSeed % 6;
        address caller = c < 3 ? payers[c] : (c == 3 ? stranger : (c == 4 ? platform : address(this)));
        uint256 n = deployed;
        uint256 d = depSeed % n;
        uint256 t = targetSeed % (n + 1);
        ReceiptVotes target;
        if (t == n) {
            vm.prank(stranger);
            target = new ReceiptVotes(registry, deployments[open]);
        } else {
            target = deployments[t];
        }
        // The deployer retiring the open one to a successor that names it is the move itself (`retireToNext`, or
        // a squatter the deployer would pick on purpose: trusted, journal Decisions 3).
        if (caller == address(this) && d == open && address(target.previous()) == address(deployments[d])) {
            revert("skipped: the deployer's own move");
        }
        ReceiptVotes successorBefore = deployments[d].successor();
        ++retireTried;
        vm.prank(caller);
        try deployments[d].retire(target) {
            _flag(V_RETIRE, "a retirement that should have been refused succeeded");
        } catch {}
        if (deployments[d].successor() != successorBefore) _flag(V_RETIRE, "a deployment's successor changed");
    }

    /// @notice The platform revokes machine B (or, rarely, A): their receipts stop counting.
    function revokeMachine(uint256 seed) external {
        if (seed % 8 != 0) revert("skipped: revoke now and then");
        uint256 m = seed % 64 == 0 ? 0 : 1;
        vm.prank(platform);
        registry.revoke(machines[m]);
        gRevoked[machines[m]] = true;
        ++reachedRevocations;
    }

    function warp(uint256 seed) external {
        vm.warp(block.timestamp + bound(seed, 1 minutes, 3 days));
    }

    // ================================================================ reads for the suite

    function violations(uint256 kind) external view returns (uint256) {
        return _violations[kind];
    }

    function firstViolation(uint256 kind) external view returns (string memory) {
        return _firstViolation[kind];
    }

    function deploymentAt(uint256 d) external view returns (ReceiptVotes) {
        require(d < deployed, "not deployed");
        return deployments[d];
    }

    function digests() external view returns (bytes32[] memory) {
        return _digests;
    }

    // ================================================================ checks and helpers

    function _vote(ReceiptVotes.Receipt memory r, bytes memory sig, uint256 m, address caller, uint256 d, uint8 rating)
        internal
    {
        ReceiptVotes votes = deployments[d];
        ReceiptVotes.Tally memory before = votes.tallyOf("video-cut");
        bytes32 digest = votes.receiptDigest(r);
        uint256 seen = votedOn[digest];
        bool carried = seen != 0 && seen >> d == 0;
        if (d != open || carried) {
            // A closed deployment (retired or pending) must refuse, and so must the open one for a receipt that
            // voted before the move; the attempt is counted whatever the outcome.
            if (d != open) ++closedTried;
            else ++carriedTried;
            vm.prank(caller);
            try votes.vote(r, sig, rating) returns (bytes32 hc) {
                _afterVote(r, m, caller, d, rating, hc, digest, before);
            } catch {}
            return;
        }
        vm.prank(caller);
        bytes32 h = votes.vote(r, sig, rating);
        _afterVote(r, m, caller, d, rating, h, digest, before);
    }

    /// @dev After a vote that the deployment `d` accepted: checks it and updates the model.
    function _afterVote(
        ReceiptVotes.Receipt memory r,
        uint256 m,
        address caller,
        uint256 d,
        uint8 rating,
        bytes32 h,
        bytes32 digest,
        ReceiptVotes.Tally memory before
    ) internal {
        ReceiptVotes.Tally memory afterT = deployments[d].tallyOf("video-cut");

        if (caller != r.payer) _flag(V_CALLER, "someone other than the payer voted");
        if (rating < 1 || rating > 5 || r.amount == 0 || r.version != 1) _flag(V_CALLER, "a malformed vote counted");
        if (m > 1 || gRevoked[machines[m]] || keccak256(bytes(r.role)) != keccak256(bytes(ROLE))) {
            _flag(V_SIGNER, "a receipt counted that no admitted, unrevoked skill machine signed");
        }
        if (h != digest) _flag(V_ONCE, "the vote is not keyed by the receipt's EIP-712 digest");
        uint256 seen = votedOn[digest];
        if (seen & (1 << d) != 0) _flag(V_ONCE, "a receipt voted twice on one deployment");
        if (seen & ((1 << d) - 1) != 0) _flag(V_ONCE, "a receipt voted again on a newer deployment");
        if (d != open) _flag(V_CLOSED, "a deployment that is retired or pending accepted a vote");
        if (seen >> (d + 1) != 0) {
            ++backwardVotes;
            _flag(V_BACKWARD, "a receipt that voted on a newer deployment voted again on an older one");
        }
        if (seen == 0) _digests.push(digest);
        votedOn[digest] = seen | (1 << d);
        if (
            afterT.votes != before.votes + 1 || afterT.totalWeight != before.totalWeight + r.amount
                || afterT.weightedRatingSum != before.weightedRatingSum + r.amount * rating
        ) _flag(V_WEIGHT, "a vote's weight is not the receipt's amount");
        ++gVotes[d];
        gWeight[d] += r.amount;
        gWeightedSum[d] += r.amount * rating;
        _past.push(Past(r, _sign(r, machinePks[m])));
        ++reachedVotes;
    }

    function _receipt(uint256 seed) internal view returns (ReceiptVotes.Receipt memory r) {
        uint256 c = (seed >> 8) % 20;
        r.version = c == 19 ? 2 : 1;
        r.role = c == 18 ? "inference" : (c == 17 ? "skill:other" : ROLE);
        r.skillVersion = "1.0.0";
        r.payer = payers[seed % 3];
        uint256[3] memory amounts = [uint256(50_000), 1_000_000, 7];
        uint256 a = (seed >> 2) % 16;
        r.amount = a == 15 ? 0 : amounts[a % 3];
        r.payment = "0.0.5005-1796320800-123456789";
        r.requestHash = keccak256(abi.encode("request", (seed >> 16) % 6));
        r.responseHash = keccak256("response");
        r.timestamp = 1_796_320_800;
        r.nonce = keccak256(abi.encode("nonce", (seed >> 24) % 6));
    }

    function _sign(ReceiptVotes.Receipt memory r, uint256 pk) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(pk, deployments[0].receiptDigest(r));
        return abi.encodePacked(rr, s, v);
    }

    function _split(bytes memory sig) internal pure returns (bytes32 rr, bytes32 ss, uint8 v) {
        assembly ("memory-safe") {
            rr := mload(add(sig, 32))
            ss := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
    }

    function _signerIndex(ReceiptVotes.Receipt memory r, bytes memory sig) internal view returns (uint256) {
        (bytes32 rr, bytes32 ss, uint8 v) = _split(sig);
        address signer = ecrecover(deployments[0].receiptDigest(r), v, rr, ss);
        for (uint256 i; i < 4; ++i) {
            if (machines[i] == signer) return i;
        }
        return 4;
    }

    /// @dev The open deployment six times in ten, the newest (pending, if one is) two in ten, else any.
    function _deployment(uint256 seed) internal view returns (uint256) {
        uint256 c = seed % 10;
        return c < 6 ? open : (c < 8 ? deployed - 1 : (seed / 10) % deployed);
    }

    function _flag(uint256 kind, string memory why) internal {
        ++_violations[kind];
        if (bytes(_firstViolation[kind]).length == 0) _firstViolation[kind] = why;
    }
}
