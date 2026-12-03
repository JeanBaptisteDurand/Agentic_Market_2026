// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EnclaveRegistry} from "../src/EnclaveRegistry.sol";
import {MockErc8004Identity, MockErc8004Validation} from "./mocks/MockErc8004.sol";
import {RegistryFixture} from "./utils/RegistryFixture.sol";

/// @notice (P1) The ERC-8004 verdict "tee-attestation": EnclaveRegistry answers a validation request that names
/// it, with 100 and the tag `tdx-dcap`, only if the agent's key is admitted at the time of the call.
contract EnclaveRegistryValidationTest is RegistryFixture {
    MockErc8004Identity internal identity;
    MockErc8004Validation internal validation;
    address internal machine = makeAddr("gateway machine key");
    string internal constant INFERENCE = "inference";
    bytes32 internal requestHash = keccak256("proof of the machine on HCS machines");
    uint256 internal agentId;

    function setUp() public override {
        super.setUp();
        identity = new MockErc8004Identity();
        validation = new MockErc8004Validation(identity);
        vm.prank(platform);
        registry.setErc8004Registries(address(identity), address(validation));
        allowRole(INFERENCE, composeHash);

        // The machine key owns its ERC-8004 identity (its agentWallet is its payTo) and asks for a verdict,
        // naming EnclaveRegistry as the validator.
        vm.startPrank(machine);
        agentId = identity.register("https://example.invalid/agent.json");
        validation.validationRequest(address(registry), agentId, "hcs://machines/42", requestHash);
        vm.stopPrank();
    }

    function _status() internal view returns (address validator, uint8 response, bytes32 responseHash, string memory tag) {
        (validator,, response, responseHash, tag,) = validation.getValidationStatus(requestHash);
    }

    function test_P1_answerValidation_admittedKeyGets100TdxDcap() public {
        admitA(machine, INFERENCE, composeHash);
        vm.expectEmit(address(registry));
        emit EnclaveRegistry.ValidationAnswered(requestHash, machine, agentId, INFERENCE, "tdx-dcap");
        vm.prank(makeAddr("anyone"));
        registry.answerValidation(requestHash, INFERENCE);

        (address validator, uint8 response, bytes32 responseHash, string memory tag) = _status();
        assertEq(validator, address(registry), "the verdict is written by the contract");
        assertEq(response, 100);
        assertEq(tag, "tdx-dcap");
        assertEq(responseHash, registry.admissionHash(machine, keccak256(bytes(INFERENCE))));
        assertEq(validation.responseURIOf(requestHash), "");
    }

    function test_P1_answerValidation_routeCVerdictSaysVerifier() public {
        admitC(machine, INFERENCE, registry.computeImageId(mrTd, rtMr0, rtMr1, rtMr2, composeHash));
        registry.answerValidation(requestHash, INFERENCE);
        (, uint8 response,, string memory tag) = _status();
        assertEq(response, 100);
        assertEq(tag, "tdx-dcap-verifier");
    }

    function test_P1_answerValidation_refusesKeyNeverAdmitted() public {
        vm.expectRevert(bytes("EnclaveRegistry: agent key not admitted now"));
        registry.answerValidation(requestHash, INFERENCE);
    }

    function test_P1_answerValidation_refusesExpiredKey() public {
        uint64 expiresAt = admitA(machine, INFERENCE, composeHash);
        vm.warp(expiresAt);
        vm.expectRevert(bytes("EnclaveRegistry: agent key not admitted now"));
        registry.answerValidation(requestHash, INFERENCE);
    }

    function test_P1_answerValidation_refusesRevokedKey() public {
        admitA(machine, INFERENCE, composeHash);
        vm.prank(platform);
        registry.revoke(machine);
        vm.expectRevert(bytes("EnclaveRegistry: agent key not admitted now"));
        registry.answerValidation(requestHash, INFERENCE);
    }

    function test_P1_answerValidation_refusesAnotherRole() public {
        admitA(machine, INFERENCE, composeHash);
        vm.expectRevert(bytes("EnclaveRegistry: agent key not admitted now"));
        registry.answerValidation(requestHash, "fleet-host");
    }

    function test_P1_answerValidation_refusesRequestNamingAnotherValidator() public {
        admitA(machine, INFERENCE, composeHash);
        bytes32 other = keccak256("request to someone else");
        vm.prank(machine);
        validation.validationRequest(makeAddr("other validator"), agentId, "", other);
        vm.expectRevert(bytes("EnclaveRegistry: request does not name this registry"));
        registry.answerValidation(other, INFERENCE);
    }

    function test_P1_answerValidation_refusesWhenAgentWalletIsNotTheKey() public {
        admitA(machine, INFERENCE, composeHash);
        vm.prank(machine);
        identity.setAgentWallet(agentId, makeAddr("somewhere else"));
        vm.expectRevert(bytes("EnclaveRegistry: agentWallet is not the agent key"));
        registry.answerValidation(requestHash, INFERENCE);
    }

    function test_P1_answerValidation_refusesWhenRegistriesAreNotSet() public {
        admitA(machine, INFERENCE, composeHash);
        vm.prank(platform);
        registry.setErc8004Registries(address(0), address(0));
        vm.expectRevert(bytes("EnclaveRegistry: ERC-8004 registries not set"));
        registry.answerValidation(requestHash, INFERENCE);
    }

    function test_P1_answerValidation_responseURIPointsToTheMachinePage() public {
        admitA(machine, INFERENCE, composeHash);
        vm.prank(platform);
        registry.setValidationResponseBaseURI("https://example.invalid/machines/");
        registry.answerValidation(requestHash, INFERENCE);
        assertEq(
            validation.responseURIOf(requestHash),
            string.concat("https://example.invalid/machines/", vm.toLowercase(vm.toString(machine)))
        );
    }

    // ---------------------------------------------------------------- REGISTRY-3: a stale verdict is withdrawn

    function test_REGISTRY3_verdictIsWithdrawnAfterRevocation() public {
        admitA(machine, INFERENCE, composeHash);
        registry.answerValidation(requestHash, INFERENCE);
        vm.prank(makeAddr("anyone"));
        vm.expectRevert(bytes("EnclaveRegistry: key still admitted"));
        registry.withdrawValidation(requestHash);

        vm.prank(platform);
        registry.revoke(machine);
        vm.expectEmit(address(registry));
        emit EnclaveRegistry.ValidationWithdrawn(requestHash, machine, "tdx-dcap");
        vm.prank(makeAddr("anyone"));
        registry.withdrawValidation(requestHash);
        (, uint8 response,, string memory tag) = _status();
        assertEq(response, 0);
        assertEq(tag, "tdx-dcap");
    }

    function test_REGISTRY3_verdictIsWithdrawnAfterExpiry() public {
        uint64 expiresAt = admitA(machine, INFERENCE, composeHash);
        registry.answerValidation(requestHash, INFERENCE);
        vm.warp(expiresAt);
        registry.withdrawValidation(requestHash);
        (, uint8 response,,) = _status();
        assertEq(response, 0);
    }

    function test_REGISTRY3_withdrawNeedsAnAnsweredRequest() public {
        vm.expectRevert(bytes("EnclaveRegistry: request never answered"));
        registry.withdrawValidation(requestHash);
    }

    /// REGISTRY-6 (b): the first answer fixes the role; nobody can switch the recorded verdict to another role.
    function test_REGISTRY6_aVerdictKeepsTheRoleOfItsFirstAnswer() public {
        allowRole("fleet-host", composeHash);
        admitA(machine, INFERENCE, composeHash);
        admitA(machine, "fleet-host", composeHash);
        registry.answerValidation(requestHash, INFERENCE);
        vm.expectRevert(bytes("EnclaveRegistry: request answered for another key or role"));
        registry.answerValidation(requestHash, "fleet-host");
        (address key, bytes32 roleId) = registry.verdictOf(requestHash);
        assertEq(key, machine);
        assertEq(roleId, keccak256(bytes(INFERENCE)));
        registry.answerValidation(requestHash, INFERENCE); // the same answer again is fine
    }
}
