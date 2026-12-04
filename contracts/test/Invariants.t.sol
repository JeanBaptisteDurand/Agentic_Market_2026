// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AgentVault} from "../src/AgentVault.sol";
import {ReceiptVotes} from "../src/ReceiptVotes.sol";
import {SkillRegistry} from "../src/SkillRegistry.sol";
import {RegistryFixture} from "./utils/RegistryFixture.sol";
import {VaultFixture} from "./utils/VaultFixture.sol";

/// @notice Invariant audit (docs/invariants.md): I17 on every state-changing function of AgentVault, not only the
/// six the vault tests name. The list below is the vault's full set of non-view functions: a TypeScript tripwire
/// (packages/cli/test/invariantsAbi.test.ts) fails when contracts/abi/AgentVault.json gains one that is not here.
contract GuardianOnlyPausesTest is VaultFixture {
    uint120 internal constant USDC_SOFT = 100_000;

    function setUp() public override {
        super.setUp();
        // Soft limits on, so that requestLarge and approve have something to act on.
        AgentVault.Config memory cfg = defaultConfig();
        cfg.tokens[0].softLimit = USDC_SOFT;
        vm.prank(owner);
        vault = AgentVault(factory.createVault(cfg));
        vm.startPrank(owner);
        usdc.approve(address(vault), 50e6);
        saucerUsdc.approve(address(vault), 50e6);
        vm.stopPrank();
        registerAgent();
    }

    /// I17: the guardian calls each of the 21 other non-view functions → refused; `pause` → accepted.
    function test_I17_theGuardianCanCallNothingButPause() public {
        // A pending request, so that `approve` would have something to approve.
        vm.prank(agent);
        uint256 id = vault.requestLarge(AgentVault.Action.Pay, address(usdc), gateway, 150_000);
        AgentVault.BirthCertificate memory cert = certificate(sentinel);
        bytes memory sig = signCertificate(cert, hostPk);
        AgentVault.SwapRoute memory route =
            AgentVault.SwapRoute(AgentVault.Venue.V2, pathV2(address(saucerUsdc), address(whbar)), 1);
        bytes memory path = pathV2(address(saucerUsdc), address(whbar));
        bytes memory onlyOwner = bytes("AgentVault: only the owner");
        bytes memory onlyAgent = bytes("AgentVault: only the registered agent");

        vm.startPrank(sentinel);
        // the owner's functions
        vm.expectRevert(onlyOwner);
        vault.approve(id);
        vm.expectRevert(onlyOwner);
        vault.setSoftLimit(address(usdc), 1, keccak256("r"));
        vm.expectRevert(onlyOwner);
        vault.registerAgent(cert, sig);
        vm.expectRevert(onlyOwner);
        vault.removeAgent();
        vm.expectRevert(onlyOwner);
        vault.unpause();
        vm.expectRevert(onlyOwner);
        vault.kill();
        vm.expectRevert(onlyOwner);
        vault.setGuardian(sentinel, keccak256("r"));
        vm.expectRevert(onlyOwner);
        vault.setTokenLimit(address(usdc), 0, 0, keccak256("r"));
        vm.expectRevert(onlyOwner);
        vault.setTopUp(address(usdc), 0, keccak256("r"));
        vm.expectRevert(onlyOwner);
        vault.setRecipient(gateway, false, keccak256("r"));
        vm.expectRevert(onlyOwner);
        vault.setRouters(address(0), address(0), keccak256("r"));
        vm.expectRevert(onlyOwner);
        vault.setSwapRoute(route, false, keccak256("r"));
        vm.expectRevert(onlyOwner);
        vault.setEndsAt(uint64(block.timestamp + 1), keccak256("r"));
        vm.expectRevert(onlyOwner);
        vault.associateTokens();
        vm.expectRevert(onlyOwner);
        vault.associate(address(usdc));
        // the agent's functions
        vm.expectRevert(onlyAgent);
        vault.pay(address(usdc), gateway, 1, bytes32(0));
        vm.expectRevert(onlyAgent);
        vault.topUp(1);
        vm.expectRevert(onlyAgent);
        vault.swap(1, 1, path, AgentVault.Venue.V2);
        vm.expectRevert(onlyAgent);
        vault.requestLarge(AgentVault.Action.Pay, address(usdc), gateway, 150_000);
        vm.expectRevert(onlyAgent);
        vault.requestLargeSwap(400_000, 1, path, AgentVault.Venue.V2);
        // the factory's one-time call
        vm.expectRevert(bytes("AgentVault: already initialized"));
        vault.initialize(defaultConfig());
        // and the one thing it may do
        vault.pause();
        vm.stopPrank();

        assertTrue(vault.paused());
        assertFalse(vault.killed());
        assertEq(vault.agent(), agent);
        assertEq(vault.guardian(), sentinel);
        assertEq(vault.rulesHash(), rulesHash);
        assertEq(vault.requestOf(id).approvedUntil, 0);
    }

    /// I17 with a twist: a guardian that is also the vault's own agent key still cannot resume after its pause.
    function test_I17_aGuardianThatIsTheAgentCannotResume() public {
        vm.prank(owner);
        vault.setGuardian(agent, keccak256("rules with the agent as guardian"));
        vm.startPrank(agent);
        vault.pause();
        vm.expectRevert(bytes("AgentVault: only the owner"));
        vault.unpause();
        vm.expectRevert(bytes("AgentVault: vault paused"));
        vault.pay(address(usdc), gateway, 1, bytes32(0));
        vm.stopPrank();
    }

    /// I8 from the other side: whatever the guardian or the agent did, the owner can still kill, and nothing runs after.
    function test_I8_theOwnerKillsAfterTheGuardianPaused() public {
        vm.prank(sentinel);
        vault.pause();
        vm.prank(owner);
        vault.kill();
        vm.prank(owner);
        vm.expectRevert(bytes("AgentVault: vault killed"));
        vault.unpause();
        assertTrue(vault.isStopped());
    }
}

/// @notice I10 cannot be bypassed by a second encoding of the same signature: a receipt is marked used by its
/// EIP-712 digest, and the contract only accepts low-s 65-byte signatures.
contract ReceiptOnceTest is RegistryFixture {
    ReceiptVotes internal votes;
    address internal skillMachine;
    uint256 internal skillMachinePk;
    address internal payer = makeAddr("payer");
    string internal constant ROLE = "skill:video-cut";
    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    function setUp() public override {
        super.setUp();
        (skillMachine, skillMachinePk) = makeAddrAndKey("video-cut machine key");
        votes = new ReceiptVotes(registry, ReceiptVotes(address(0)));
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
        admitC(skillMachine, ROLE, imageId);
    }

    function _receipt() internal view returns (ReceiptVotes.Receipt memory r) {
        r.version = 1;
        r.role = ROLE;
        r.skillVersion = "1.0.0";
        r.payer = payer;
        r.amount = 50_000;
        r.payment = "0.0.5005-1796320800-123456789";
        r.requestHash = keccak256("request");
        r.responseHash = keccak256("response");
        r.timestamp = uint64(block.timestamp);
        r.nonce = keccak256("n1");
    }

    function test_I10_aMalleatedSignatureOfAUsedReceiptDoesNotVoteAgain() public {
        ReceiptVotes.Receipt memory r = _receipt();
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(skillMachinePk, votes.receiptDigest(r));
        vm.prank(payer);
        votes.vote(r, abi.encodePacked(rr, s, v), 5);

        // (r, n - s, v ^ 1) recovers the same key with the plain ecrecover; it must not count twice.
        bytes32 highS = bytes32(SECP256K1_N - uint256(s));
        uint8 flipped = v == 27 ? 28 : 27;
        assertEq(
            ecrecover(votes.receiptDigest(r), flipped, rr, highS),
            skillMachine,
            "the malleated form is valid for ecrecover"
        );
        vm.prank(payer);
        vm.expectRevert();
        votes.vote(r, abi.encodePacked(rr, highS, flipped), 5);

        // The compact EIP-2098 form (64 bytes) of the same signature: refused too.
        bytes32 vs = bytes32(uint256(s) | (uint256(v - 27) << 255));
        vm.prank(payer);
        vm.expectRevert();
        votes.vote(r, abi.encodePacked(rr, vs), 5);

        assertEq(votes.tallyOf("video-cut").votes, 1);
    }

    function test_I10_aMalleatedSignatureAloneIsRefused() public {
        ReceiptVotes.Receipt memory r = _receipt();
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(skillMachinePk, votes.receiptDigest(r));
        bytes32 highS = bytes32(SECP256K1_N - uint256(s));
        vm.prank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt not signed by an admitted machine"));
        votes.vote(r, abi.encodePacked(rr, highS, v == 27 ? uint8(28) : uint8(27)), 5);
        assertEq(votes.tallyOf("video-cut").votes, 0);
    }

    /// I10: every receipt field is in the signed digest: a payer who raises the amount (the vote's weight) is refused.
    function test_I10_aReceiptWithARaisedAmountIsRefused() public {
        ReceiptVotes.Receipt memory r = _receipt();
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(skillMachinePk, votes.receiptDigest(r));
        r.amount = 50_000_000;
        vm.prank(payer);
        vm.expectRevert(bytes("ReceiptVotes: receipt not signed by an admitted machine"));
        votes.vote(r, abi.encodePacked(rr, s, v), 5);
    }
}
